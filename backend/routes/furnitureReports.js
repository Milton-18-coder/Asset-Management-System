import { Router } from 'express';
import { getPool } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import { generateFurnitureProcurementReportPDF } from '../services/pdfService.js';

const router = Router();

// GET Furniture Admin Dashboard KPIs + 8 dashboard sections
router.get('/dashboard', requireRole('furniture_admin', 'superadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();

    const [[prKpi]] = await pool.query(`
      SELECT
        COUNT(*) AS totalPurchaseRequests,
        SUM(CASE WHEN status IN ('Pending', 'Under Review', 'Quotation Requested', 'Quotation Received', 'Awaiting Approval') THEN 1 ELSE 0 END) AS pendingPurchaseRequests
      FROM purchase_requests
    `);

    const [[qKpi]] = await pool.query(`
      SELECT COUNT(*) AS quotationsAwaitingReview
      FROM dealer_quotations
      WHERE status IN ('Submitted', 'Under Review')
    `);

    const [[poKpi]] = await pool.query(`
      SELECT
        SUM(CASE WHEN status IN ('Approved', 'Sent to Dealer', 'Processing', 'Partially Delivered') THEN 1 ELSE 0 END) AS ordersAwaitingDelivery,
        COALESCE(SUM(CASE WHEN status != 'Cancelled' THEN total_amount ELSE 0 END), 0) AS poTotalSpend
      FROM purchase_orders
    `);

    const [[phKpi]] = await pool.query(`
      SELECT COALESCE(SUM(totalAmount), 0) AS historicalFurnitureSpend
      FROM purchase_history
      WHERE categoryName = 'Furniture'
    `);

    const [[srvKpi]] = await pool.query(`
      SELECT
        SUM(CASE WHEN status IN ('Pending', 'Under Review', 'Dealer Assigned', 'Quotation Awaited', 'Awaiting Approval', 'Approved', 'In Progress') THEN 1 ELSE 0 END) AS activeServicingRequests,
        SUM(CASE WHEN status IN ('Completed', 'Verified') THEN 1 ELSE 0 END) AS completedServicingRequests
      FROM service_requests
    `);

    // 1. Recent Purchase Requests
    const [recentPurchaseRequests] = await pool.query(`
      SELECT id, department, requested_by_name, furniture_name, quantity, priority, status, preferred_delivery_date, created_at
      FROM purchase_requests
      ORDER BY created_at DESC
      LIMIT 6
    `);

    // 2. Recent Servicing Requests
    const [recentServicingRequests] = await pool.query(`
      SELECT id, department, furniture_asset_id, furniture_name, assigned_dealer_name, priority, status, estimated_cost, request_date
      FROM service_requests
      ORDER BY created_at DESC
      LIMIT 6
    `);

    // 3. Pending Dealer Quotations
    const [pendingDealerQuotations] = await pool.query(`
      SELECT dq.id, dq.purchase_request_id, dq.furniture_name, dq.quantity, dq.grand_total,
             dq.estimated_delivery_date, dq.status, v.name AS dealer_name, v.rating AS dealer_rating
      FROM dealer_quotations dq
      JOIN vendors v ON v.id = dq.dealer_id
      WHERE dq.status IN ('Requested', 'Submitted', 'Under Review', 'Recommended')
      ORDER BY dq.created_at DESC
      LIMIT 6
    `);

    // 4. Recent Purchase Orders
    const [recentPurchaseOrders] = await pool.query(`
      SELECT id, po_number, purchase_request_id, dealer_name, department, total_amount, order_date, expected_delivery_date, status, delivery_status
      FROM purchase_orders
      ORDER BY created_at DESC
      LIMIT 6
    `);

    // 5. Upcoming Deliveries
    const [upcomingDeliveries] = await pool.query(`
      SELECT id, po_number, dealer_name, department, expected_delivery_date, status, delivery_status, total_amount
      FROM purchase_orders
      WHERE status NOT IN ('Delivered', 'Cancelled') AND expected_delivery_date IS NOT NULL
      ORDER BY expected_delivery_date ASC
      LIMIT 6
    `);

    // 6. Servicing Status Overview
    const [servicingStatusOverview] = await pool.query(`
      SELECT status, COUNT(*) AS count
      FROM service_requests
      GROUP BY status
    `);

    // 7. Monthly Procurement Expenditure Chart (combines Purchase Orders + Furniture Purchase History)
    const [monthlyPoSpend] = await pool.query(`
      SELECT DATE_FORMAT(order_date, '%Y-%m') AS monthKey,
             DATE_FORMAT(order_date, '%b %Y') AS label,
             COALESCE(SUM(total_amount), 0) AS value,
             COUNT(*) AS ordersCount
      FROM purchase_orders
      WHERE status != 'Cancelled' AND order_date IS NOT NULL
      GROUP BY monthKey, label
      ORDER BY monthKey ASC
    `);

    const [monthlyPhSpend] = await pool.query(`
      SELECT DATE_FORMAT(purchaseDate, '%Y-%m') AS monthKey,
             DATE_FORMAT(purchaseDate, '%b %Y') AS label,
             COALESCE(SUM(totalAmount), 0) AS value
      FROM purchase_history
      WHERE categoryName = 'Furniture' AND purchaseDate IS NOT NULL
      GROUP BY monthKey, label
      ORDER BY monthKey ASC
    `);

    const monthMap = new Map();
    monthlyPhSpend.forEach((m) => {
      monthMap.set(m.monthKey, { monthKey: m.monthKey, label: m.label, value: Number(m.value || 0) });
    });
    monthlyPoSpend.forEach((m) => {
      const existing = monthMap.get(m.monthKey) || { monthKey: m.monthKey, label: m.label, value: 0 };
      existing.value += Number(m.value || 0);
      monthMap.set(m.monthKey, existing);
    });
    const monthlyProcurementExpenditure = Array.from(monthMap.values())
      .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
      .slice(-8);

    // 8. Dealer Performance Overview
    const [dealerPerformanceOverview] = await pool.query(`
      SELECT v.id, v.name, v.rating,
             COUNT(DISTINCT po.id) AS totalOrders,
             COALESCE(SUM(po.total_amount), 0) AS totalSpend,
             COUNT(DISTINCT sr.id) AS serviceJobs
      FROM vendors v
      LEFT JOIN purchase_orders po ON po.dealer_id = v.id
      LEFT JOIN service_requests sr ON sr.assigned_dealer_id = v.id
      GROUP BY v.id, v.name, v.rating
      ORDER BY totalOrders DESC, v.rating DESC
      LIMIT 6
    `);

    const totalProcurementExpenditure =
      Number(poKpi?.poTotalSpend || 0) + Number(phKpi?.historicalFurnitureSpend || 0);

    res.json({
      kpis: {
        totalPurchaseRequests: Number(prKpi?.totalPurchaseRequests || 0),
        pendingPurchaseRequests: Number(prKpi?.pendingPurchaseRequests || 0),
        quotationsAwaitingReview: Number(qKpi?.quotationsAwaitingReview || 0),
        ordersAwaitingDelivery: Number(poKpi?.ordersAwaitingDelivery || 0),
        activeServicingRequests: Number(srvKpi?.activeServicingRequests || 0),
        completedServicingRequests: Number(srvKpi?.completedServicingRequests || 0),
        totalProcurementExpenditure,
      },
      recentPurchaseRequests,
      recentServicingRequests,
      pendingDealerQuotations,
      recentPurchaseOrders,
      upcomingDeliveries,
      servicingStatusOverview,
      monthlyProcurementExpenditure,
      dealerPerformanceOverview,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

async function buildAnalyticsReport(pool, { from, to, department, dealerId }) {
  const prWhere = ['1=1'];
  const prParams = [];
  if (from) { prWhere.push('DATE(created_at) >= ?'); prParams.push(from); }
  if (to) { prWhere.push('DATE(created_at) <= ?'); prParams.push(to); }
  if (department && department !== 'All') { prWhere.push('department = ?'); prParams.push(department); }

  const poWhere = ["status != 'Cancelled'"];
  const poParams = [];
  if (from) { poWhere.push('order_date >= ?'); poParams.push(from); }
  if (to) { poWhere.push('order_date <= ?'); poParams.push(to); }
  if (department && department !== 'All') { poWhere.push('department = ?'); poParams.push(department); }
  if (dealerId && dealerId !== 'All') { poWhere.push('dealer_id = ?'); poParams.push(dealerId); }

  const srWhere = ['1=1'];
  const srParams = [];
  if (from) { srWhere.push('request_date >= ?'); srParams.push(from); }
  if (to) { srWhere.push('request_date <= ?'); srParams.push(to); }
  if (department && department !== 'All') { srWhere.push('department = ?'); srParams.push(department); }
  if (dealerId && dealerId !== 'All') { srWhere.push('assigned_dealer_id = ?'); srParams.push(dealerId); }

  // 1. Department-wise purchase requests
  const [departmentPurchaseRequests] = await pool.query(
    `SELECT department, COUNT(*) AS totalRequests, COALESCE(SUM(quantity), 0) AS totalQuantity,
            SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) AS completedCount
     FROM purchase_requests
     WHERE ${prWhere.join(' AND ')}
     GROUP BY department
     ORDER BY totalRequests DESC`,
    prParams
  );

  // 2. Dealer-wise purchases
  const [dealerPurchases] = await pool.query(
    `SELECT dealer_id, dealer_name, COUNT(*) AS orderCount,
            COALESCE(SUM(total_amount), 0) AS totalSpend,
            SUM(CASE WHEN status = 'Delivered' THEN 1 ELSE 0 END) AS deliveredCount
     FROM purchase_orders
     WHERE ${poWhere.join(' AND ')}
     GROUP BY dealer_id, dealer_name
     ORDER BY totalSpend DESC`,
    poParams
  );

  // 3. Total procurement expenditure
  const [[poSummary]] = await pool.query(
    `SELECT COALESCE(SUM(total_amount), 0) AS poSpend,
            SUM(CASE WHEN status IN ('Draft','Awaiting Approval','Approved','Sent to Dealer','Processing','Partially Delivered') THEN 1 ELSE 0 END) AS pendingPurchaseOrders,
            SUM(CASE WHEN status = 'Delivered' THEN 1 ELSE 0 END) AS completedDeliveries
     FROM purchase_orders
     WHERE ${poWhere.join(' AND ')}`,
    poParams
  );

  // 4. Monthly purchase trends
  const [monthlyTrends] = await pool.query(
    `SELECT DATE_FORMAT(order_date, '%Y-%m') AS monthKey,
            DATE_FORMAT(order_date, '%b %Y') AS monthLabel,
            COUNT(*) AS orderCount,
            COALESCE(SUM(total_amount), 0) AS totalSpend
     FROM purchase_orders
     WHERE ${poWhere.join(' AND ')}
     GROUP BY monthKey, monthLabel
     ORDER BY monthKey ASC`,
    poParams
  );

  // 5. Pending purchase orders list
  const [pendingOrdersList] = await pool.query(
    `SELECT id, po_number, department, dealer_name, order_date, expected_delivery_date, total_amount, status, delivery_status
     FROM purchase_orders
     WHERE ${poWhere.join(' AND ')} AND status != 'Delivered'
     ORDER BY expected_delivery_date ASC`,
    poParams
  );

  // 6. Completed deliveries list
  const [completedDeliveriesList] = await pool.query(
    `SELECT id, po_number, department, dealer_name, order_date, actual_delivery_date, total_amount, verified_by
     FROM purchase_orders
     WHERE ${poWhere.join(' AND ')} AND status = 'Delivered'
     ORDER BY actual_delivery_date DESC`,
    poParams
  );

  // 7. Department-wise servicing requests
  const [departmentServicingRequests] = await pool.query(
    `SELECT department, COUNT(*) AS totalRequests,
            SUM(CASE WHEN status IN ('Completed', 'Verified') THEN 1 ELSE 0 END) AS completedCount,
            COALESCE(SUM(CASE WHEN actual_cost > 0 THEN actual_cost ELSE estimated_cost END), 0) AS totalCost
     FROM service_requests
     WHERE ${srWhere.join(' AND ')}
     GROUP BY department
     ORDER BY totalRequests DESC`,
    srParams
  );

  // 8. Dealer-wise servicing expenditure
  const [dealerServicingExpenditure] = await pool.query(
    `SELECT assigned_dealer_id AS dealer_id, assigned_dealer_name AS dealer_name,
            COUNT(*) AS jobCount,
            SUM(CASE WHEN status IN ('Completed', 'Verified') THEN 1 ELSE 0 END) AS completedJobs,
            COALESCE(SUM(CASE WHEN actual_cost > 0 THEN actual_cost ELSE estimated_cost END), 0) AS totalSpend
     FROM service_requests
     WHERE ${srWhere.join(' AND ')} AND assigned_dealer_id IS NOT NULL
     GROUP BY assigned_dealer_id, assigned_dealer_name
     ORDER BY totalSpend DESC`,
    srParams
  );

  // 9. Average servicing completion time (days)
  const [[srvTime]] = await pool.query(
    `SELECT COALESCE(AVG(DATEDIFF(COALESCE(verified_at, completed_at), request_date)), 0) AS avgDays,
            COALESCE(SUM(CASE WHEN actual_cost > 0 THEN actual_cost ELSE estimated_cost END), 0) AS totalServicingExpenditure
     FROM service_requests
     WHERE ${srWhere.join(' AND ')} AND (verified_at IS NOT NULL OR completed_at IS NOT NULL)`,
    srParams
  );

  // 10. Overall Dealer Performance
  const [dealerPerformance] = await pool.query(`
    SELECT v.id, v.name, v.rating,
           COUNT(DISTINCT po.id) AS totalOrders,
           COALESCE(SUM(po.total_amount), 0) AS totalPurchaseValue,
           COUNT(DISTINCT sr.id) AS totalServiceJobs,
           COALESCE(SUM(CASE WHEN sr.actual_cost > 0 THEN sr.actual_cost ELSE sr.estimated_cost END), 0) AS totalServiceSpend
    FROM vendors v
    LEFT JOIN purchase_orders po ON po.dealer_id = v.id
    LEFT JOIN service_requests sr ON sr.assigned_dealer_id = v.id
    GROUP BY v.id, v.name, v.rating
    ORDER BY totalPurchaseValue DESC, v.rating DESC
  `);

  return {
    summary: {
      totalProcurementExpenditure: Number(poSummary?.poSpend || 0),
      totalServicingExpenditure: Number(srvTime?.totalServicingExpenditure || 0),
      pendingPurchaseOrders: Number(poSummary?.pendingPurchaseOrders || 0),
      completedDeliveries: Number(poSummary?.completedDeliveries || 0),
      avgServicingDays: Number(parseFloat(srvTime?.avgDays || 0).toFixed(1)),
    },
    departmentPurchaseRequests,
    dealerPurchases,
    monthlyTrends,
    pendingOrdersList,
    completedDeliveriesList,
    departmentServicingRequests,
    dealerServicingExpenditure,
    dealerPerformance,
  };
}

// GET Procurement & Servicing Analytics Report
router.get('/analytics', requireRole('furniture_admin', 'superadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const { from, to, department, dealerId } = req.query;
    const data = await buildAnalyticsReport(pool, { from, to, department, dealerId });
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET PDF Export
router.get('/pdf', requireRole('furniture_admin', 'superadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const { from, to, department, dealerId } = req.query;
    const reportData = await buildAnalyticsReport(pool, { from, to, department, dealerId });
    const pdfBuffer = await generateFurnitureProcurementReportPDF({
      reportData,
      filters: { from, to, department: department || 'All' },
    });

    const filename = `AssetMS_Furniture_Report_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET CSV Export
router.get('/csv', requireRole('furniture_admin', 'superadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const { from, to, department, dealerId } = req.query;
    const reportData = await buildAnalyticsReport(pool, { from, to, department, dealerId });

    const lines = [
      'Section,Name/Department,Count/Orders,Quantity/Completed,Amount (INR)',
      ...reportData.departmentPurchaseRequests.map(
        (d) => `"Department Purchase Requests","${d.department}",${d.totalRequests},${d.totalQuantity},0`
      ),
      ...reportData.dealerPurchases.map(
        (d) => `"Dealer Purchases","${d.dealer_name}",${d.orderCount},${d.deliveredCount},${d.totalSpend}`
      ),
      ...reportData.departmentServicingRequests.map(
        (d) => `"Department Servicing Requests","${d.department}",${d.totalRequests},${d.completedCount},${d.totalCost}`
      ),
      ...reportData.dealerServicingExpenditure.map(
        (d) => `"Dealer Servicing Spend","${d.dealer_name}",${d.jobCount},${d.completedJobs},${d.totalSpend}`
      ),
    ];

    const csv = lines.join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="AssetMS_Furniture_Report_${new Date().toISOString().slice(0, 10)}.csv"`
    );
    res.send(csv);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
