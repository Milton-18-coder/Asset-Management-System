import { Router } from 'express';
import { getPool } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import { logFurnitureAudit, makeId, notifyFurnitureWorkflow } from '../services/furnitureNotificationService.js';

const router = Router();

// GET dealer portal summary (strictly scoped to dealer's own vendor_id)
router.get('/portal/summary', requireRole('dealer', 'furniture_admin', 'superadmin'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const dealerId = user.role === 'dealer' ? user.vendor_id : req.query.dealerId;

    if (!dealerId) {
      return res.json({
        dealer: null,
        quotationRequests: [],
        purchaseOrders: [],
        serviceRequests: [],
        assignments: [],
        communications: [],
      });
    }

    const [dealerRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [dealerId]);
    const [quotationRequests] = await pool.query(
      `SELECT dq.*, pr.department, pr.specifications, pr.reason, pr.preferred_delivery_date, pr.priority, pr.status AS pr_status
       FROM dealer_quotations dq
       LEFT JOIN purchase_requests pr ON pr.id = dq.purchase_request_id
       WHERE dq.dealer_id = ?
       ORDER BY dq.created_at DESC`,
      [dealerId]
    );
    const [purchaseOrders] = await pool.query(
      `SELECT po.* FROM purchase_orders po WHERE po.dealer_id = ? ORDER BY po.created_at DESC`,
      [dealerId]
    );

    if (purchaseOrders.length > 0) {
      const ids = purchaseOrders.map((o) => o.id);
      const placeholders = ids.map(() => '?').join(', ');
      const [items] = await pool.query(
        `SELECT * FROM purchase_order_items WHERE purchase_order_id IN (${placeholders})`,
        ids
      );
      const itemMap = new Map();
      items.forEach((it) => {
        if (!itemMap.has(it.purchase_order_id)) itemMap.set(it.purchase_order_id, []);
        itemMap.get(it.purchase_order_id).push(it);
      });
      purchaseOrders.forEach((o) => {
        o.items = itemMap.get(o.id) || [];
      });
    }

    const [serviceRequests] = await pool.query(
      `SELECT * FROM service_requests WHERE assigned_dealer_id = ? ORDER BY created_at DESC`,
      [dealerId]
    );
    const [assignments] = await pool.query(
      `SELECT * FROM dealer_assignments WHERE dealer_id = ? ORDER BY created_at DESC`,
      [dealerId]
    );
    const [communications] = await pool.query(
      `SELECT * FROM dealer_communications WHERE dealer_id = ? ORDER BY created_at DESC LIMIT 100`,
      [dealerId]
    );

    res.json({
      dealer: dealerRows[0] || null,
      quotationRequests,
      purchaseOrders,
      serviceRequests: serviceRequests.map((s) => ({
        ...s,
        issue_images: (() => {
          try {
            return typeof s.issue_images === 'string' ? JSON.parse(s.issue_images) : s.issue_images || [];
          } catch {
            return [];
          }
        })(),
        completion_evidence: (() => {
          try {
            return typeof s.completion_evidence === 'string' ? JSON.parse(s.completion_evidence) : s.completion_evidence || [];
          } catch {
            return [];
          }
        })(),
      })),
      assignments,
      communications,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET all dealer assignments
router.get('/assignments/list', requireRole('furniture_admin', 'superadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { dealer_id, assignment_type, status } = req.query;

    let sql = `SELECT * FROM dealer_assignments WHERE 1=1`;
    const params = [];

    if (user.role === 'dealer') {
      if (!user.vendor_id) return res.json([]);
      sql += ' AND dealer_id = ?';
      params.push(user.vendor_id);
    } else if (dealer_id && dealer_id !== 'All') {
      sql += ' AND dealer_id = ?';
      params.push(dealer_id);
    }

    if (assignment_type && assignment_type !== 'All') {
      sql += ' AND assignment_type = ?';
      params.push(assignment_type);
    }
    if (status && status !== 'All') {
      sql += ' AND status = ?';
      params.push(status);
    }

    sql += ' ORDER BY created_at DESC';
    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET dealer communications
router.get('/communications/list', requireRole('furniture_admin', 'superadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { dealer_id, reference_id } = req.query;

    let sql = `
      SELECT dc.*, v.name AS dealer_name
      FROM dealer_communications dc
      JOIN vendors v ON v.id = dc.dealer_id
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'dealer') {
      if (!user.vendor_id) return res.json([]);
      sql += ' AND dc.dealer_id = ?';
      params.push(user.vendor_id);
    } else if (dealer_id && dealer_id !== 'All') {
      sql += ' AND dc.dealer_id = ?';
      params.push(dealer_id);
    }

    if (reference_id) {
      sql += ' AND dc.reference_id = ?';
      params.push(reference_id);
    }

    sql += ' ORDER BY dc.created_at DESC LIMIT 200';
    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST log dealer communication
router.post('/communications', requireRole('furniture_admin', 'superadmin', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const body = req.body || {};

    const dealerId = user.role === 'dealer' ? user.vendor_id : body.dealer_id;
    const subject = String(body.subject || '').trim();
    const message = String(body.message || '').trim();

    if (!dealerId || !subject || !message) {
      return res.status(400).json({ error: 'dealer_id, subject, and message are required.' });
    }

    const commId = makeId('COM');
    await pool.query(
      `INSERT INTO dealer_communications (
        id, dealer_id, reference_type, reference_id, channel, subject, message, logged_by_id, logged_by_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        commId,
        dealerId,
        body.reference_type || 'general',
        body.reference_id || null,
        body.channel || 'Portal',
        subject,
        message,
        user.id,
        user.name,
      ]
    );

    if (user.role === 'dealer') {
      await notifyFurnitureWorkflow({
        title: `Dealer Message: ${subject}`,
        message: `${user.name}: ${message}`,
        type: 'dealer_message',
        link: '/furniture-admin/dealers',
        recipientRoles: ['furniture_admin'],
      });
    } else {
      await notifyFurnitureWorkflow({
        title: `Message from Furniture Admin: ${subject}`,
        message,
        type: 'dealer_message',
        link: '/dealer/portal',
        recipientVendorIds: [dealerId],
      });
    }

    const [rows] = await pool.query(
      `SELECT dc.*, v.name AS dealer_name FROM dealer_communications dc JOIN vendors v ON v.id = dc.dealer_id WHERE dc.id = ?`,
      [commId]
    );
    res.status(201).json(rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET all dealers enriched with live performance & procurement stats
router.get('/', requireRole('furniture_admin', 'superadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const [vendors] = await pool.query('SELECT * FROM vendors ORDER BY name ASC');
    const [poStats] = await pool.query(`
      SELECT dealer_id,
             COUNT(*) AS totalOrders,
             SUM(CASE WHEN status = 'Delivered' THEN 1 ELSE 0 END) AS completedOrders,
             COALESCE(SUM(total_amount), 0) AS totalOrderValue,
             SUM(CASE WHEN actual_delivery_date IS NOT NULL AND expected_delivery_date IS NOT NULL AND actual_delivery_date <= expected_delivery_date THEN 1 ELSE 0 END) AS onTimeDeliveries,
             SUM(CASE WHEN actual_delivery_date IS NOT NULL THEN 1 ELSE 0 END) AS deliveredCount
      FROM purchase_orders
      GROUP BY dealer_id
    `);
    const [phStats] = await pool.query(`
      SELECT vendorId, vendorName, COUNT(*) AS historicalTransactions, COALESCE(SUM(totalAmount), 0) AS historicalSpend
      FROM purchase_history
      GROUP BY vendorId, vendorName
    `);
    const [srvStats] = await pool.query(`
      SELECT assigned_dealer_id AS dealer_id,
             COUNT(*) AS totalServiceJobs,
             SUM(CASE WHEN status IN ('Completed', 'Verified') THEN 1 ELSE 0 END) AS completedServiceJobs,
             COALESCE(SUM(CASE WHEN actual_cost > 0 THEN actual_cost ELSE estimated_cost END), 0) AS serviceSpend
      FROM service_requests
      WHERE assigned_dealer_id IS NOT NULL
      GROUP BY assigned_dealer_id
    `);
    const [qStats] = await pool.query(`
      SELECT dealer_id,
             COUNT(*) AS totalQuotes,
             SUM(CASE WHEN status IN ('Submitted', 'Recommended', 'Approved') THEN 1 ELSE 0 END) AS submittedQuotes,
             SUM(CASE WHEN status = 'Approved' THEN 1 ELSE 0 END) AS wonQuotes
      FROM dealer_quotations
      GROUP BY dealer_id
    `);

    const poMap = new Map(poStats.map((r) => [r.dealer_id, r]));
    const srvMap = new Map(srvStats.map((r) => [r.dealer_id, r]));
    const qMap = new Map(qStats.map((r) => [r.dealer_id, r]));

    const enriched = vendors.map((v) => {
      const po = poMap.get(v.id) || {};
      const srv = srvMap.get(v.id) || {};
      const q = qMap.get(v.id) || {};
      const ph = phStats.find((p) => p.vendorId === v.id || (p.vendorName && p.vendorName.toLowerCase() === v.name.toLowerCase())) || {};

      const deliveredCount = Number(po.deliveredCount || 0);
      const onTimeRate = deliveredCount > 0 ? Math.round((Number(po.onTimeDeliveries || 0) / deliveredCount) * 100) : 100;

      return {
        ...v,
        performance: {
          totalOrders: Number(po.totalOrders || 0),
          completedOrders: Number(po.completedOrders || 0),
          totalOrderValue: Number(po.totalOrderValue || 0),
          historicalTransactions: Number(ph.historicalTransactions || 0),
          historicalSpend: Number(ph.historicalSpend || 0),
          totalServiceJobs: Number(srv.totalServiceJobs || 0),
          completedServiceJobs: Number(srv.completedServiceJobs || 0),
          serviceSpend: Number(srv.serviceSpend || 0),
          totalQuotes: Number(q.totalQuotes || 0),
          submittedQuotes: Number(q.submittedQuotes || 0),
          wonQuotes: Number(q.wonQuotes || 0),
          onTimeRate,
        },
      };
    });

    res.json(enriched);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET single dealer detail
router.get('/:id', requireRole('furniture_admin', 'superadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;

    if (user.role === 'dealer' && user.vendor_id !== id) {
      return res.status(403).json({ error: 'Forbidden: Dealers can only view their own profile.' });
    }

    const [vRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [id]);
    if (vRows.length === 0) return res.status(404).json({ error: 'Dealer not found' });
    const dealer = vRows[0];

    const [purchaseOrders] = await pool.query('SELECT * FROM purchase_orders WHERE dealer_id = ? ORDER BY order_date DESC', [id]);
    const [purchaseHistory] = await pool.query(
      'SELECT * FROM purchase_history WHERE vendorId = ? OR vendorName = ? ORDER BY purchaseDate DESC',
      [id, dealer.name]
    );
    const [serviceRequests] = await pool.query('SELECT * FROM service_requests WHERE assigned_dealer_id = ? ORDER BY request_date DESC', [id]);
    const [quotations] = await pool.query('SELECT * FROM dealer_quotations WHERE dealer_id = ? ORDER BY created_at DESC', [id]);
    const [communications] = await pool.query('SELECT * FROM dealer_communications WHERE dealer_id = ? ORDER BY created_at DESC', [id]);

    res.json({
      dealer,
      purchaseOrders,
      purchaseHistory,
      serviceRequests,
      quotations,
      communications,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST add dealer (reuses vendors table)
router.post('/', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { name, contactPerson, email, phone, address, gstin, rating, services, vendor_type, status } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Dealer name is required.' });
    }

    const vendorId = `VND-${Date.now().toString().slice(-5)}`;
    await pool.query(
      `INSERT INTO vendors (id, name, contactPerson, email, phone, address, gstin, rating, services, vendor_type, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        vendorId,
        name.trim(),
        contactPerson || '',
        email || '',
        phone || '',
        address || '',
        gstin || '',
        parseFloat(rating) || 4.5,
        services || 'College Furniture Supply & Servicing',
        vendor_type || 'Furniture Dealer',
        status || 'Active',
      ]
    );

    await logFurnitureAudit({
      user,
      action: 'ADD_DEALER',
      entity: 'vendors',
      entityId: vendorId,
      details: `Added furniture dealer ${name.trim()}`,
    });

    const [rows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [vendorId]);
    res.status(201).json(rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT update dealer
router.put('/:id', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;
    const { name, contactPerson, email, phone, address, gstin, rating, services, vendor_type, status } = req.body || {};

    const [existing] = await pool.query('SELECT * FROM vendors WHERE id = ?', [id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Dealer not found' });
    const prev = existing[0];

    await pool.query(
      `UPDATE vendors
       SET name = ?, contactPerson = ?, email = ?, phone = ?, address = ?, gstin = ?, rating = ?, services = ?, vendor_type = ?, status = ?
       WHERE id = ?`,
      [
        name ?? prev.name,
        contactPerson ?? prev.contactPerson,
        email ?? prev.email,
        phone ?? prev.phone,
        address ?? prev.address,
        gstin ?? prev.gstin,
        rating !== undefined ? parseFloat(rating) : prev.rating,
        services ?? prev.services,
        vendor_type ?? prev.vendor_type,
        status ?? prev.status,
        id,
      ]
    );

    await logFurnitureAudit({
      user,
      action: 'UPDATE_DEALER',
      entity: 'vendors',
      entityId: id,
      details: `Updated dealer ${name ?? prev.name}`,
    });

    const [rows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [id]);
    res.json(rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
