import { Router } from 'express';
import { getPool } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import {
  generateSequentialId,
  logFurnitureAudit,
  notifyFurnitureWorkflow,
  recordStatusHistory,
} from '../services/furnitureNotificationService.js';

const router = Router();

function computeQuotationTotals(body, fallbackQty = 1) {
  const quantity = Math.max(1, parseInt(body.quantity ?? fallbackQty, 10) || 1);
  const unitPrice = Math.max(0, parseFloat(body.unit_price) || 0);
  const gstPercent = Math.max(0, parseFloat(body.gst_percent ?? 18) || 0);
  const transportation = Math.max(0, parseFloat(body.transportation_charges) || 0);
  const installation = Math.max(0, parseFloat(body.installation_charges) || 0);

  const totalPrice = parseFloat((quantity * unitPrice).toFixed(2));
  const gstAmount = parseFloat(((totalPrice * gstPercent) / 100).toFixed(2));
  const grandTotal = parseFloat((totalPrice + gstAmount + transportation + installation).toFixed(2));

  let deliveryDurationDays = body.delivery_duration_days ? parseInt(body.delivery_duration_days, 10) : null;
  if (!deliveryDurationDays && body.estimated_delivery_date) {
    const diffMs = new Date(body.estimated_delivery_date).getTime() - Date.now();
    deliveryDurationDays = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  }

  return {
    quantity,
    unitPrice,
    gstPercent,
    gstAmount,
    transportation,
    installation,
    totalPrice,
    grandTotal,
    deliveryDurationDays,
  };
}

// GET all quotations (scoped by role)
router.get('/', requireRole('superadmin', 'furniture_admin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { purchase_request_id, service_request_id, dealer_id, status, type } = req.query;

    let sql = `
      SELECT dq.*, v.name AS dealer_name, v.rating AS dealer_rating, v.email AS dealer_email, v.phone AS dealer_phone,
             pr.department AS pr_department, pr.status AS pr_status, pr.priority AS pr_priority
      FROM dealer_quotations dq
      JOIN vendors v ON v.id = dq.dealer_id
      LEFT JOIN purchase_requests pr ON pr.id = dq.purchase_request_id
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'dealer') {
      if (!user.vendor_id) return res.json([]);
      sql += ' AND dq.dealer_id = ?';
      params.push(user.vendor_id);
    } else if (dealer_id && dealer_id !== 'All') {
      sql += ' AND dq.dealer_id = ?';
      params.push(dealer_id);
    }

    if (purchase_request_id) {
      sql += ' AND dq.purchase_request_id = ?';
      params.push(purchase_request_id);
    }
    if (service_request_id) {
      sql += ' AND dq.service_request_id = ?';
      params.push(service_request_id);
    }
    if (status && status !== 'All') {
      sql += ' AND dq.status = ?';
      params.push(status);
    }
    if (type && type !== 'All') {
      sql += ' AND dq.quotation_type = ?';
      params.push(type);
    }

    sql += ' ORDER BY dq.created_at DESC';
    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET quotation comparison for a purchase request
router.get('/compare/:purchaseRequestId', requireRole('superadmin', 'furniture_admin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const { purchaseRequestId } = req.params;

    const [prRows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [purchaseRequestId]);
    if (prRows.length === 0) {
      return res.status(404).json({ error: 'Purchase request not found' });
    }

    const [quotes] = await pool.query(
      `SELECT dq.*, v.name AS dealer_name, v.rating AS dealer_rating, v.email AS dealer_email,
              v.phone AS dealer_phone, v.gstin AS dealer_gstin,
              (SELECT COUNT(*) FROM purchase_orders po WHERE po.dealer_id = v.id) AS past_orders_count,
              (SELECT COALESCE(SUM(po.total_amount), 0) FROM purchase_orders po WHERE po.dealer_id = v.id) AS past_orders_value
       FROM dealer_quotations dq
       JOIN vendors v ON v.id = dq.dealer_id
       WHERE dq.purchase_request_id = ?
       ORDER BY dq.grand_total ASC`,
      [purchaseRequestId]
    );

    const submitted = quotes.filter((q) => Number(q.grand_total) > 0);
    const minTotal = submitted.length > 0 ? Math.min(...submitted.map((q) => Number(q.grand_total))) : null;
    const minDays = submitted.filter((q) => q.delivery_duration_days).length > 0
      ? Math.min(...submitted.filter((q) => q.delivery_duration_days).map((q) => Number(q.delivery_duration_days)))
      : null;
    const maxRating = submitted.length > 0 ? Math.max(...submitted.map((q) => Number(q.dealer_rating || 0))) : null;

    const enriched = quotes.map((q) => ({
      ...q,
      isLowestCost: minTotal !== null && Number(q.grand_total) === minTotal,
      isFastestDelivery: minDays !== null && Number(q.delivery_duration_days) === minDays,
      isHighestRated: maxRating !== null && Number(q.dealer_rating || 0) === maxRating,
    }));

    res.json({
      purchaseRequest: prRows[0],
      quotations: enriched,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST create/record a quotation
router.post('/', requireRole('furniture_admin', 'superadmin', 'dealer'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const body = req.body || {};

    const dealerId = user.role === 'dealer' ? user.vendor_id : body.dealer_id;
    const purchaseRequestId = body.purchase_request_id || null;
    const serviceRequestId = body.service_request_id || null;
    const quotationType = body.quotation_type === 'servicing' || serviceRequestId ? 'servicing' : 'purchase';

    if (!dealerId) {
      return res.status(400).json({ error: 'dealer_id is required.' });
    }
    if (!purchaseRequestId && !serviceRequestId) {
      return res.status(400).json({ error: 'purchase_request_id or service_request_id is required.' });
    }

    let furnitureName = body.furniture_name || '';
    let defaultQty = 1;
    let pr = null;
    if (purchaseRequestId) {
      const [prRows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [purchaseRequestId]);
      if (prRows.length === 0) return res.status(404).json({ error: 'Purchase request not found.' });
      pr = prRows[0];
      furnitureName = furnitureName || pr.furniture_name;
      defaultQty = pr.quantity;
    }

    const totals = computeQuotationTotals(body, defaultQty);
    if (totals.unitPrice <= 0) {
      return res.status(400).json({ error: 'unit_price must be greater than 0.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const quotationId = await generateSequentialId('dealer_quotations', 'QTN', connection);
    await connection.query(
      `INSERT INTO dealer_quotations (
        id, purchase_request_id, service_request_id, quotation_type, dealer_id, furniture_name,
        quantity, unit_price, total_price, gst_percent, gst_amount, transportation_charges,
        installation_charges, grand_total, warranty_period, estimated_delivery_date,
        delivery_duration_days, quotation_document, quotation_document_data, additional_remarks,
        status, submitted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', NOW())`,
      [
        quotationId,
        purchaseRequestId,
        serviceRequestId,
        quotationType,
        dealerId,
        furnitureName || 'Furniture Item',
        totals.quantity,
        totals.unitPrice,
        totals.totalPrice,
        totals.gstPercent,
        totals.gstAmount,
        totals.transportation,
        totals.installation,
        totals.grandTotal,
        body.warranty_period || '1 Year Standard',
        body.estimated_delivery_date || null,
        totals.deliveryDurationDays,
        body.quotation_document || '',
        body.quotation_document_data || null,
        body.additional_remarks || '',
      ]
    );

    if (purchaseRequestId && pr && ['Pending', 'Under Review', 'Quotation Requested'].includes(pr.status)) {
      await connection.query(`UPDATE purchase_requests SET status = 'Quotation Received' WHERE id = ?`, [purchaseRequestId]);
      await recordStatusHistory({
        requestType: 'purchase',
        requestId: purchaseRequestId,
        previousStatus: pr.status,
        newStatus: 'Quotation Received',
        user,
        remarks: `Quotation ${quotationId} submitted (Total: Rs. ${totals.grandTotal.toLocaleString('en-IN')}).`,
        connection,
      });
    }

    await connection.query(
      `UPDATE dealer_assignments SET status = 'Submitted' WHERE reference_id = ? AND dealer_id = ?`,
      [purchaseRequestId || serviceRequestId, dealerId]
    );

    await logFurnitureAudit({
      user,
      action: 'SUBMIT_QUOTATION',
      entity: 'dealer_quotations',
      entityId: quotationId,
      details: `Submitted quotation ${quotationId} for ${purchaseRequestId || serviceRequestId} (Grand Total: Rs. ${totals.grandTotal})`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Quotation Received: ${quotationId}`,
      message: `Quotation ${quotationId} received for ${furnitureName} (Rs. ${totals.grandTotal.toLocaleString('en-IN')}).`,
      type: 'quotation',
      link: purchaseRequestId ? `/furniture-admin/quotations/compare/${purchaseRequestId}` : '/furniture-admin/quotations',
      recipientRoles: ['furniture_admin'],
      excludeUserId: user.id,
      connection,
    });

    await connection.commit();
    const [created] = await pool.query(
      `SELECT dq.*, v.name AS dealer_name FROM dealer_quotations dq JOIN vendors v ON v.id = dq.dealer_id WHERE dq.id = ?`,
      [quotationId]
    );
    res.status(201).json(created[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// PUT update / submit quotation (Dealer submits RFQ or Furniture Admin updates quote details)
router.put('/:id', requireRole('furniture_admin', 'superadmin', 'dealer'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const body = req.body || {};

    const [rows] = await pool.query('SELECT * FROM dealer_quotations WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Quotation not found' });
    const existing = rows[0];

    if (user.role === 'dealer' && existing.dealer_id !== user.vendor_id) {
      return res.status(403).json({ error: 'Forbidden: Dealers can only submit or update their own quotations.' });
    }
    if (['Approved', 'Rejected'].includes(existing.status)) {
      return res.status(400).json({ error: `Cannot modify a quotation that is already ${existing.status}.` });
    }

    const totals = computeQuotationTotals(
      {
        quantity: body.quantity ?? existing.quantity,
        unit_price: body.unit_price ?? existing.unit_price,
        gst_percent: body.gst_percent ?? existing.gst_percent,
        transportation_charges: body.transportation_charges ?? existing.transportation_charges,
        installation_charges: body.installation_charges ?? existing.installation_charges,
        estimated_delivery_date: body.estimated_delivery_date ?? existing.estimated_delivery_date,
        delivery_duration_days: body.delivery_duration_days ?? existing.delivery_duration_days,
      },
      existing.quantity
    );

    if (totals.unitPrice <= 0) {
      return res.status(400).json({ error: 'unit_price must be greater than 0.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const nextStatus = existing.status === 'Requested' ? 'Submitted' : (body.status && ['Submitted', 'Under Review'].includes(body.status) ? body.status : existing.status);

    await connection.query(
      `UPDATE dealer_quotations
       SET quantity = ?, unit_price = ?, total_price = ?, gst_percent = ?, gst_amount = ?,
           transportation_charges = ?, installation_charges = ?, grand_total = ?,
           warranty_period = ?, estimated_delivery_date = ?, delivery_duration_days = ?,
           quotation_document = ?, quotation_document_data = COALESCE(?, quotation_document_data),
           additional_remarks = ?, status = ?, submitted_at = COALESCE(submitted_at, NOW())
       WHERE id = ?`,
      [
        totals.quantity,
        totals.unitPrice,
        totals.totalPrice,
        totals.gstPercent,
        totals.gstAmount,
        totals.transportation,
        totals.installation,
        totals.grandTotal,
        body.warranty_period ?? existing.warranty_period,
        body.estimated_delivery_date ?? existing.estimated_delivery_date,
        totals.deliveryDurationDays,
        body.quotation_document ?? existing.quotation_document,
        body.quotation_document_data || null,
        body.additional_remarks ?? existing.additional_remarks,
        nextStatus,
        id,
      ]
    );

    if (existing.purchase_request_id) {
      const [prRows] = await connection.query('SELECT * FROM purchase_requests WHERE id = ?', [existing.purchase_request_id]);
      const pr = prRows[0];
      if (pr && ['Pending', 'Under Review', 'Quotation Requested'].includes(pr.status)) {
        await connection.query(`UPDATE purchase_requests SET status = 'Quotation Received' WHERE id = ?`, [pr.id]);
        await recordStatusHistory({
          requestType: 'purchase',
          requestId: pr.id,
          previousStatus: pr.status,
          newStatus: 'Quotation Received',
          user,
          remarks: `Dealer quotation ${id} submitted (Rs. ${totals.grandTotal.toLocaleString('en-IN')}).`,
          connection,
        });
      }
    }

    await connection.query(
      `UPDATE dealer_assignments SET status = 'Submitted' WHERE reference_id = ? AND dealer_id = ?`,
      [existing.purchase_request_id || existing.service_request_id, existing.dealer_id]
    );

    await notifyFurnitureWorkflow({
      title: `Quotation Submitted: ${id}`,
      message: `Quotation ${id} for ${existing.furniture_name} submitted at Rs. ${totals.grandTotal.toLocaleString('en-IN')}.`,
      type: 'quotation',
      link: existing.purchase_request_id
        ? `/furniture-admin/quotations/compare/${existing.purchase_request_id}`
        : '/furniture-admin/quotations',
      recipientRoles: ['furniture_admin'],
      excludeUserId: user.id,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query(
      `SELECT dq.*, v.name AS dealer_name FROM dealer_quotations dq JOIN vendors v ON v.id = dq.dealer_id WHERE dq.id = ?`,
      [id]
    );
    res.json(updated[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

export default router;
