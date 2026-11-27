import { Router } from 'express';
import { getPool } from '../db.js';
import { requireAuth, requireRole, resolveRequestUser } from '../middleware/auth.js';
import {
  generateSequentialId,
  logFurnitureAudit,
  makeId,
  notifyFurnitureWorkflow,
  recordStatusHistory,
} from '../services/furnitureNotificationService.js';

const router = Router();

const ALLOWED_PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const FURNITURE_ADMIN_ALLOWED_STATUSES = [
  'Pending',
  'Under Review',
  'Quotation Requested',
  'Quotation Received',
  'Awaiting Approval',
];

function safeParseJson(val, fallback = []) {
  if (!val) return fallback;
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

// GET all purchase requests
router.get('/', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { department, priority, status, from, to, search } = req.query;

    let sql = `
      SELECT pr.*,
        (SELECT COUNT(*) FROM dealer_quotations dq WHERE dq.purchase_request_id = pr.id AND dq.status != 'Requested') AS quotations_received_count,
        (SELECT COUNT(*) FROM dealer_quotations dq WHERE dq.purchase_request_id = pr.id) AS quotations_total_count,
        (SELECT COUNT(*) FROM purchase_orders po WHERE po.purchase_request_id = pr.id) AS po_count
      FROM purchase_requests pr
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'deptadmin') {
      sql += ' AND pr.department = ?';
      params.push(user.department);
    } else if (department && department !== 'All') {
      sql += ' AND pr.department = ?';
      params.push(department);
    }

    if (priority && priority !== 'All') {
      sql += ' AND pr.priority = ?';
      params.push(priority);
    }
    if (status && status !== 'All') {
      sql += ' AND pr.status = ?';
      params.push(status);
    }
    if (from) {
      sql += ' AND DATE(pr.created_at) >= ?';
      params.push(from);
    }
    if (to) {
      sql += ' AND DATE(pr.created_at) <= ?';
      params.push(to);
    }
    if (search) {
      sql += ' AND (pr.id LIKE ? OR pr.furniture_name LIKE ? OR pr.department LIKE ? OR pr.requested_by_name LIKE ?)';
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }

    sql += ' ORDER BY pr.created_at DESC';
    const [rows] = await pool.query(sql, params);
    res.json(
      rows.map((r) => ({
        ...r,
        supporting_documents: safeParseJson(r.supporting_documents, []),
      }))
    );
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET single purchase request with full history, quotations, assignments, POs
router.get('/:id', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;

    const [rows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Purchase request not found' });
    }
    const pr = rows[0];

    if (user.role === 'deptadmin' && pr.department !== user.department) {
      return res.status(403).json({ error: 'Forbidden: You can only view purchase requests for your own department.' });
    }

    const [statusHistory] = await pool.query(
      `SELECT * FROM request_status_history WHERE request_type = 'purchase' AND request_id = ? ORDER BY created_at ASC`,
      [id]
    );

    const [quotations] =
      user.role === 'deptadmin'
        ? [[]] // Dept Admin cannot manage or view raw dealer negotiations/quotations
        : await pool.query(
            `SELECT dq.*, v.name AS dealer_name, v.rating AS dealer_rating, v.phone AS dealer_phone, v.email AS dealer_email
             FROM dealer_quotations dq
             JOIN vendors v ON v.id = dq.dealer_id
             WHERE dq.purchase_request_id = ?
             ORDER BY dq.grand_total ASC, dq.created_at DESC`,
            [id]
          );

    const [assignments] =
      user.role === 'deptadmin'
        ? [[]]
        : await pool.query(
            `SELECT * FROM dealer_assignments WHERE reference_id = ? ORDER BY created_at DESC`,
            [id]
          );

    const [approvals] = await pool.query(
      `SELECT * FROM approval_history WHERE related_request_id = ? OR entity_id = ? ORDER BY created_at DESC`,
      [id, id]
    );

    const [purchaseOrders] = await pool.query(
      `SELECT * FROM purchase_orders WHERE purchase_request_id = ? ORDER BY created_at DESC`,
      [id]
    );

    const [communications] =
      user.role === 'deptadmin'
        ? [[]]
        : await pool.query(
            `SELECT dc.*, v.name AS dealer_name
             FROM dealer_communications dc
             JOIN vendors v ON v.id = dc.dealer_id
             WHERE dc.reference_id = ?
             ORDER BY dc.created_at DESC`,
            [id]
          );

    res.json({
      ...pr,
      supporting_documents: safeParseJson(pr.supporting_documents, []),
      statusHistory,
      quotations,
      assignments,
      approvals,
      purchaseOrders,
      communications,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST create new purchase request
router.post('/', requireRole('deptadmin', 'furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const body = req.body || {};

    const furnitureName = String(body.furniture_name || '').trim();
    const furnitureCategory = String(body.furniture_category || 'Furniture').trim();
    const subCategory = String(body.sub_category || '').trim();
    const quantity = parseInt(body.quantity, 10);
    const reason = String(body.reason || '').trim();
    const priority = ALLOWED_PRIORITIES.includes(body.priority) ? body.priority : 'Medium';
    const department = user.role === 'deptadmin' ? user.department : String(body.department || user.department || '').trim();

    if (!furnitureName || !department || !reason || isNaN(quantity) || quantity < 1) {
      return res.status(400).json({
        error: 'Department, furniture name, quantity (>= 1), and reason for purchase are required.',
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const requestId = await generateSequentialId('purchase_requests', 'PR', connection);
    const docsJson = JSON.stringify(Array.isArray(body.supporting_documents) ? body.supporting_documents : []);

    await connection.query(
      `INSERT INTO purchase_requests (
        id, department, requested_by_id, requested_by_name, furniture_name, furniture_category,
        sub_category, quantity, specifications, reason, preferred_delivery_date, priority,
        supporting_documents, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
      [
        requestId,
        department,
        user.id,
        body.requested_by_name || user.name,
        furnitureName,
        furnitureCategory,
        subCategory || null,
        quantity,
        body.specifications || '',
        reason,
        body.preferred_delivery_date || null,
        priority,
        docsJson,
      ]
    );

    await recordStatusHistory({
      requestType: 'purchase',
      requestId,
      previousStatus: null,
      newStatus: 'Pending',
      user,
      remarks: `Purchase request submitted for ${quantity}x ${furnitureName}.`,
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'CREATE_PURCHASE_REQUEST',
      entity: 'purchase_requests',
      entityId: requestId,
      details: `${department} requested ${quantity}x ${furnitureName} (Priority: ${priority})`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `New Purchase Request: ${requestId}`,
      message: `${user.name} (${department}) submitted a ${priority} priority purchase request for ${quantity}x ${furnitureName}.`,
      type: 'purchase_request',
      link: `/furniture-admin/purchase-requests/${requestId}`,
      department,
      recipientRoles: ['furniture_admin', 'superadmin'],
      excludeUserId: user.id,
      connection,
    });

    await connection.commit();

    const [rows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [requestId]);
    res.status(201).json({
      ...rows[0],
      supporting_documents: safeParseJson(rows[0].supporting_documents, []),
    });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// PATCH update status / internal remarks / request info
router.patch('/:id/status', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { status, internal_remarks, info_request_note, remarks } = req.body || {};

    const [existingRows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    if (existingRows.length === 0) {
      return res.status(404).json({ error: 'Purchase request not found' });
    }
    const existing = existingRows[0];

    // Prevent Furniture Admin from bypassing Super Admin approval
    if (status && user.role === 'furniture_admin') {
      if (['Approved', 'Rejected', 'Order Placed'].includes(status)) {
        return res.status(403).json({
          error: 'Forbidden: Furniture Admin cannot approve, reject, or place orders directly without Super Admin approval.',
        });
      }
      if (!FURNITURE_ADMIN_ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({ error: `Invalid or restricted status transition: ${status}` });
      }
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const nextStatus = status || existing.status;
    await connection.query(
      `UPDATE purchase_requests
       SET status = ?,
           internal_remarks = COALESCE(?, internal_remarks),
           info_request_note = COALESCE(?, info_request_note),
           assigned_furniture_admin_id = COALESCE(assigned_furniture_admin_id, ?)
       WHERE id = ?`,
      [
        nextStatus,
        internal_remarks !== undefined ? internal_remarks : null,
        info_request_note !== undefined ? info_request_note : null,
        user.role === 'furniture_admin' ? user.id : null,
        id,
      ]
    );

    if (nextStatus !== existing.status || remarks || info_request_note) {
      await recordStatusHistory({
        requestType: 'purchase',
        requestId: id,
        previousStatus: existing.status,
        newStatus: nextStatus,
        user,
        remarks: remarks || info_request_note || internal_remarks || 'Request updated.',
        connection,
      });
    }

    if (info_request_note) {
      await notifyFurnitureWorkflow({
        title: `Information Requested: ${id}`,
        message: `Furniture Admin requested additional details for ${existing.furniture_name}: "${info_request_note}"`,
        type: 'purchase_request',
        link: `/furniture-admin/purchase-requests/${id}`,
        department: existing.department,
        recipientRoles: ['deptadmin'],
        recipientUserIds: existing.requested_by_id ? [existing.requested_by_id] : [],
        connection,
      });
    }

    await logFurnitureAudit({
      user,
      action: 'UPDATE_PURCHASE_REQUEST',
      entity: 'purchase_requests',
      entityId: id,
      details: `Status: ${existing.status} -> ${nextStatus}`,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    res.json({
      ...updated[0],
      supporting_documents: safeParseJson(updated[0].supporting_documents, []),
    });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Department Admin response to info request
router.post('/:id/respond-info', requireRole('deptadmin', 'superadmin', 'furniture_admin'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;
    const { response } = req.body || {};

    if (!response || !String(response).trim()) {
      return res.status(400).json({ error: 'Response text is required.' });
    }

    const [rows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Purchase request not found' });
    const pr = rows[0];

    if (user.role === 'deptadmin' && pr.department !== user.department) {
      return res.status(403).json({ error: 'Forbidden: Different department.' });
    }

    await pool.query('UPDATE purchase_requests SET department_response = ? WHERE id = ?', [response.trim(), id]);
    await recordStatusHistory({
      requestType: 'purchase',
      requestId: id,
      previousStatus: pr.status,
      newStatus: pr.status,
      user,
      remarks: `Department response: ${response.trim()}`,
    });

    await notifyFurnitureWorkflow({
      title: `Department Response Received: ${id}`,
      message: `${user.name} (${pr.department}) responded to your information request on ${id}.`,
      type: 'purchase_request',
      link: `/furniture-admin/purchase-requests/${id}`,
      department: pr.department,
      recipientRoles: ['furniture_admin'],
    });

    const [updated] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    res.json(updated[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST Select multiple dealers & send quotation requests
router.post('/:id/request-quotations', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { dealerIds = [], dueDate = null, notes = '' } = req.body || {};

    if (!Array.isArray(dealerIds) || dealerIds.length === 0) {
      return res.status(400).json({ error: 'Please select at least one dealer.' });
    }

    const [prRows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    if (prRows.length === 0) {
      return res.status(404).json({ error: 'Purchase request not found' });
    }
    const pr = prRows[0];

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const createdQuotations = [];
    for (const dealerId of dealerIds) {
      const [vRows] = await connection.query('SELECT id, name FROM vendors WHERE id = ?', [dealerId]);
      if (vRows.length === 0) continue;
      const vendor = vRows[0];

      // Avoid duplicate active RFQ for same PR + dealer
      const [existingQ] = await connection.query(
        'SELECT id FROM dealer_quotations WHERE purchase_request_id = ? AND dealer_id = ? LIMIT 1',
        [id, dealerId]
      );

      if (existingQ.length === 0) {
        const qId = await generateSequentialId('dealer_quotations', 'QTN', connection);
        await connection.query(
          `INSERT INTO dealer_quotations (
            id, purchase_request_id, quotation_type, dealer_id, furniture_name, quantity,
            unit_price, total_price, gst_percent, gst_amount, transportation_charges, installation_charges,
            grand_total, estimated_delivery_date, additional_remarks, status
          ) VALUES (?, ?, 'purchase', ?, ?, ?, 0, 0, 18.00, 0, 0, 0, 0, ?, ?, 'Requested')`,
          [qId, id, dealerId, pr.furniture_name, pr.quantity, dueDate || pr.preferred_delivery_date || null, notes || '']
        );
        createdQuotations.push(qId);
      }

      const [existingAsn] = await connection.query(
        `SELECT id FROM dealer_assignments WHERE assignment_type = 'quotation_request' AND reference_id = ? AND dealer_id = ? LIMIT 1`,
        [id, dealerId]
      );

      if (existingAsn.length === 0) {
        await connection.query(
          `INSERT INTO dealer_assignments (
            id, assignment_type, reference_id, dealer_id, dealer_name, assigned_by_id, assigned_by_name,
            status, due_date, communication_notes
          ) VALUES (?, 'quotation_request', ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
          [makeId('ASN'), id, dealerId, vendor.name, user.id, user.name, dueDate || pr.preferred_delivery_date || null, notes || `RFQ for ${pr.quantity}x ${pr.furniture_name}`]
        );
      }
    }

    const nextStatus = ['Pending', 'Under Review'].includes(pr.status) ? 'Quotation Requested' : pr.status;
    await connection.query(
      `UPDATE purchase_requests SET status = ?, assigned_furniture_admin_id = COALESCE(assigned_furniture_admin_id, ?) WHERE id = ?`,
      [nextStatus, user.id, id]
    );

    await recordStatusHistory({
      requestType: 'purchase',
      requestId: id,
      previousStatus: pr.status,
      newStatus: nextStatus,
      user,
      remarks: `Quotation requests sent to ${dealerIds.length} dealer(s). ${notes || ''}`.trim(),
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'REQUEST_QUOTATIONS',
      entity: 'purchase_requests',
      entityId: id,
      details: `Requested quotations from dealers: ${dealerIds.join(', ')}`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `New Quotation Request: ${id}`,
      message: `AssetMS Furniture Admin requested a quotation for ${pr.quantity}x ${pr.furniture_name} (${pr.department}).`,
      type: 'quotation',
      link: '/dealer/portal',
      recipientVendorIds: dealerIds,
      connection,
    });

    await connection.commit();
    res.status(201).json({
      success: true,
      purchaseRequestId: id,
      createdQuotations,
      status: nextStatus,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Recommend one quotation and forward to Super Admin for approval
router.post('/:id/recommend', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { quotationId, remarks = '' } = req.body || {};

    if (!quotationId) {
      return res.status(400).json({ error: 'quotationId is required to recommend a dealer offer.' });
    }

    const [prRows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [id]);
    if (prRows.length === 0) return res.status(404).json({ error: 'Purchase request not found' });
    const pr = prRows[0];

    const [qRows] = await pool.query(
      `SELECT dq.*, v.name AS dealer_name
       FROM dealer_quotations dq
       JOIN vendors v ON v.id = dq.dealer_id
       WHERE dq.id = ? AND dq.purchase_request_id = ?`,
      [quotationId, id]
    );
    if (qRows.length === 0) {
      return res.status(404).json({ error: 'Quotation not found for this purchase request.' });
    }
    const quote = qRows[0];
    if (Number(quote.grand_total) <= 0) {
      return res.status(400).json({ error: 'Cannot recommend a quotation with zero price. Please wait for dealer submission or enter quoted prices.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Reset previously recommended quotes on same PR back to Submitted
    await connection.query(
      `UPDATE dealer_quotations SET status = 'Submitted' WHERE purchase_request_id = ? AND status = 'Recommended'`,
      [id]
    );
    await connection.query(
      `UPDATE dealer_quotations SET status = 'Recommended', recommended_by = ?, recommended_at = NOW() WHERE id = ?`,
      [user.name, quotationId]
    );

    await connection.query(
      `UPDATE purchase_requests
       SET status = 'Awaiting Approval',
           recommended_quotation_id = ?,
           internal_remarks = COALESCE(NULLIF(?, ''), internal_remarks)
       WHERE id = ?`,
      [quotationId, remarks, id]
    );

    await connection.query(
      `INSERT INTO approval_history (
        id, entity_type, entity_id, related_request_id, submitted_by_id, submitted_by_name,
        estimated_amount, recommended_dealer_id, recommended_dealer_name, action, approval_remarks
      ) VALUES (?, 'purchase_request', ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`,
      [
        makeId('APR'),
        id,
        id,
        user.id,
        user.name,
        quote.grand_total,
        quote.dealer_id,
        quote.dealer_name,
        remarks || `Recommended ${quote.dealer_name} (${quotationId}) for Rs. ${Number(quote.grand_total).toLocaleString('en-IN')}`,
      ]
    );

    await recordStatusHistory({
      requestType: 'purchase',
      requestId: id,
      previousStatus: pr.status,
      newStatus: 'Awaiting Approval',
      user,
      remarks: `Recommended ${quote.dealer_name} (${quotationId}) to Super Admin. ${remarks}`.trim(),
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'RECOMMEND_QUOTATION',
      entity: 'purchase_requests',
      entityId: id,
      details: `Recommended ${quotationId} (${quote.dealer_name}) for Rs. ${quote.grand_total}`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Approval Required: ${id}`,
      message: `${user.name} recommended ${quote.dealer_name} (Rs. ${Number(quote.grand_total).toLocaleString('en-IN')}) for ${pr.quantity}x ${pr.furniture_name}.`,
      type: 'approval',
      link: '/furniture-admin/approvals',
      department: pr.department,
      recipientRoles: ['superadmin'],
      connection,
    });

    await connection.commit();
    res.json({ success: true, status: 'Awaiting Approval', recommended_quotation_id: quotationId });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

export default router;
