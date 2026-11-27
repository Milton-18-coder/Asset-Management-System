import { Router } from 'express';
import { getPool } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import {
  generateSequentialId,
  logFurnitureAudit,
  makeId,
  notifyFurnitureWorkflow,
  recordStatusHistory,
} from '../services/furnitureNotificationService.js';

const router = Router();

function safeParseJson(val, fallback = []) {
  if (!val) return fallback;
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

// GET all service requests (role-scoped)
router.get('/', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { department, status, priority, search, asset_id } = req.query;

    let sql = `
      SELECT sr.*, v.phone AS dealer_phone, v.email AS dealer_email, v.rating AS dealer_rating
      FROM service_requests sr
      LEFT JOIN vendors v ON v.id = sr.assigned_dealer_id
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'dealer') {
      if (!user.vendor_id) return res.json([]);
      sql += ' AND sr.assigned_dealer_id = ?';
      params.push(user.vendor_id);
    } else if (user.role === 'deptadmin') {
      sql += ' AND sr.department = ?';
      params.push(user.department);
    } else if (department && department !== 'All') {
      sql += ' AND sr.department = ?';
      params.push(department);
    }

    if (status && status !== 'All') {
      sql += ' AND sr.status = ?';
      params.push(status);
    }
    if (priority && priority !== 'All') {
      sql += ' AND sr.priority = ?';
      params.push(priority);
    }
    if (asset_id) {
      sql += ' AND sr.furniture_asset_id = ?';
      params.push(asset_id);
    }
    if (search) {
      sql += ' AND (sr.id LIKE ? OR sr.furniture_name LIKE ? OR sr.furniture_asset_id LIKE ? OR sr.issue_description LIKE ? OR sr.department LIKE ?)';
      const q = `%${search}%`;
      params.push(q, q, q, q, q);
    }

    sql += ' ORDER BY sr.created_at DESC';
    const [rows] = await pool.query(sql, params);
    res.json(
      rows.map((r) => ({
        ...r,
        issue_images: safeParseJson(r.issue_images, []),
        completion_evidence: safeParseJson(r.completion_evidence, []),
      }))
    );
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET single service request details + asset servicing history
router.get('/:id', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;

    const [rows] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Service request not found' });
    const sr = rows[0];

    if (user.role === 'deptadmin' && sr.department !== user.department) {
      return res.status(403).json({ error: 'Forbidden: You can only view servicing requests for your department.' });
    }
    if (user.role === 'dealer' && sr.assigned_dealer_id !== user.vendor_id) {
      return res.status(403).json({ error: 'Forbidden: Dealers can only view their own assigned servicing requests.' });
    }

    const [statusHistory] = await pool.query(
      `SELECT * FROM request_status_history WHERE request_type = 'servicing' AND request_id = ? ORDER BY created_at ASC`,
      [id]
    );
    const [assetRows] = await pool.query('SELECT * FROM assets WHERE id = ?', [sr.furniture_asset_id]);
    const [assetServiceHistory] = await pool.query(
      `SELECT id, status, request_date, assigned_dealer_name, estimated_cost, actual_cost, verified_at
       FROM service_requests WHERE furniture_asset_id = ? ORDER BY request_date DESC`,
      [sr.furniture_asset_id]
    );
    const [maintenanceLogs] = await pool.query(
      `SELECT * FROM maintenance_logs WHERE assetId = ? ORDER BY created_at DESC`,
      [sr.furniture_asset_id]
    );
    const [approvals] = await pool.query(
      `SELECT * FROM approval_history WHERE entity_type = 'service_request' AND entity_id = ? ORDER BY created_at DESC`,
      [id]
    );
    const [communications] =
      user.role === 'deptadmin'
        ? [[]]
        : await pool.query(
            `SELECT dc.*, v.name AS dealer_name FROM dealer_communications dc JOIN vendors v ON v.id = dc.dealer_id WHERE dc.reference_id = ? ORDER BY dc.created_at DESC`,
            [id]
          );

    res.json({
      ...sr,
      issue_images: safeParseJson(sr.issue_images, []),
      completion_evidence: safeParseJson(sr.completion_evidence, []),
      statusHistory,
      asset: assetRows[0] || null,
      assetServiceHistory,
      maintenanceLogs,
      approvals,
      communications,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST create servicing request
router.post('/', requireRole('deptadmin', 'furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const body = req.body || {};

    const department = user.role === 'deptadmin' ? user.department : String(body.department || user.department || '').trim();
    const assetId = String(body.furniture_asset_id || '').trim();
    const issueDescription = String(body.issue_description || '').trim();
    const priority = ['Low', 'Medium', 'High', 'Urgent'].includes(body.priority) ? body.priority : 'Medium';

    if (!department || !assetId || !issueDescription) {
      return res.status(400).json({
        error: 'Department, furniture_asset_id, and issue_description are required.',
      });
    }

    let furnitureName = body.furniture_name || '';
    let furnitureLocation = body.furniture_location || '';
    const [assetRows] = await pool.query('SELECT * FROM assets WHERE id = ? LIMIT 1', [assetId]);
    if (assetRows.length > 0) {
      furnitureName = furnitureName || assetRows[0].name;
      furnitureLocation = furnitureLocation || `${assetRows[0].building || ''} • ${assetRows[0].room || ''}`;
    }

    if (!furnitureName) {
      return res.status(400).json({ error: 'furniture_name is required.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const srvId = await generateSequentialId('service_requests', 'SRV', connection);
    const requestDate = body.request_date || new Date().toISOString().slice(0, 10);
    const issueImages = JSON.stringify(Array.isArray(body.issue_images) ? body.issue_images : []);

    await connection.query(
      `INSERT INTO service_requests (
        id, department, requested_by_id, requested_by_name, furniture_asset_id, furniture_name,
        furniture_location, issue_description, issue_images, priority, request_date, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
      [
        srvId,
        department,
        user.id,
        body.requested_by_name || user.name,
        assetId,
        furnitureName,
        furnitureLocation,
        issueDescription,
        issueImages,
        priority,
        requestDate,
      ]
    );

    await recordStatusHistory({
      requestType: 'servicing',
      requestId: srvId,
      previousStatus: null,
      newStatus: 'Pending',
      user,
      remarks: `Servicing requested for ${furnitureName} (${assetId}).`,
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'CREATE_SERVICE_REQUEST',
      entity: 'service_requests',
      entityId: srvId,
      details: `${department} reported issue on ${furnitureName} (${assetId})`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `New Servicing Request: ${srvId}`,
      message: `${user.name} (${department}) submitted a ${priority} priority servicing request for ${furnitureName} (${assetId}).`,
      type: 'servicing',
      link: `/furniture-admin/servicing/${srvId}`,
      department,
      recipientRoles: ['furniture_admin', 'superadmin'],
      excludeUserId: user.id,
      assetId,
      connection,
    });

    await connection.commit();
    const [created] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [srvId]);
    res.status(201).json({
      ...created[0],
      issue_images: safeParseJson(created[0].issue_images, []),
    });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Assign dealer to service request (and optionally request servicing quote)
router.post('/:id/assign-dealer', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { dealerId, requestQuotation = true, dueDate = null, notes = '' } = req.body || {};

    if (!dealerId) return res.status(400).json({ error: 'dealerId is required.' });

    const [srRows] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    if (srRows.length === 0) return res.status(404).json({ error: 'Service request not found' });
    const sr = srRows[0];

    const [vRows] = await pool.query('SELECT id, name FROM vendors WHERE id = ?', [dealerId]);
    if (vRows.length === 0) return res.status(404).json({ error: 'Dealer not found' });
    const vendor = vRows[0];

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const nextStatus = requestQuotation ? 'Quotation Awaited' : 'Dealer Assigned';
    await connection.query(
      `UPDATE service_requests
       SET assigned_dealer_id = ?, assigned_dealer_name = ?, status = ?
       WHERE id = ?`,
      [vendor.id, vendor.name, nextStatus, id]
    );

    await connection.query(
      `INSERT INTO dealer_assignments (
        id, assignment_type, reference_id, dealer_id, dealer_name, assigned_by_id, assigned_by_name,
        status, due_date, communication_notes
      ) VALUES (?, 'servicing', ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [makeId('ASN'), id, vendor.id, vendor.name, user.id, user.name, dueDate, notes || `Servicing for ${sr.furniture_name} (${sr.furniture_asset_id})`]
    );

    await recordStatusHistory({
      requestType: 'servicing',
      requestId: id,
      previousStatus: sr.status,
      newStatus: nextStatus,
      user,
      remarks: `Assigned to ${vendor.name}. ${notes}`.trim(),
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'ASSIGN_SERVICING_DEALER',
      entity: 'service_requests',
      entityId: id,
      details: `Assigned ${vendor.name} to servicing request ${id}`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Servicing Assigned: ${id}`,
      message: `You have been assigned servicing request ${id} for ${sr.furniture_name} (${sr.department}).`,
      type: 'servicing',
      link: '/dealer/portal',
      department: sr.department,
      recipientVendorIds: [vendor.id],
      assetId: sr.furniture_asset_id,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    res.json(updated[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Submit servicing cost estimate (by assigned Dealer or Furniture Admin)
router.post('/:id/submit-estimate', requireRole('furniture_admin', 'superadmin', 'dealer'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { estimated_cost, technician_name = '', technician_phone = '', notes = '' } = req.body || {};

    const [srRows] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    if (srRows.length === 0) return res.status(404).json({ error: 'Service request not found' });
    const sr = srRows[0];

    if (user.role === 'dealer' && sr.assigned_dealer_id !== user.vendor_id) {
      return res.status(403).json({ error: 'Forbidden: Not assigned to your dealership.' });
    }

    const costNum = parseFloat(estimated_cost);
    if (isNaN(costNum) || costNum < 0) {
      return res.status(400).json({ error: 'Valid non-negative estimated_cost is required.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    await connection.query(
      `UPDATE service_requests
       SET estimated_cost = ?,
           technician_name = COALESCE(NULLIF(?, ''), technician_name),
           technician_phone = COALESCE(NULLIF(?, ''), technician_phone),
           progress_notes = COALESCE(NULLIF(?, ''), progress_notes),
           status = 'Under Review'
       WHERE id = ?`,
      [costNum, technician_name, technician_phone, notes, id]
    );

    if (sr.assigned_dealer_id) {
      await connection.query(
        `UPDATE dealer_assignments SET status = 'Submitted', dealer_response = ? WHERE assignment_type = 'servicing' AND reference_id = ? AND dealer_id = ?`,
        [`Estimated Cost: Rs. ${costNum}. ${notes}`, id, sr.assigned_dealer_id]
      );
    }

    await recordStatusHistory({
      requestType: 'servicing',
      requestId: id,
      previousStatus: sr.status,
      newStatus: 'Under Review',
      user,
      remarks: `Servicing estimate submitted: Rs. ${costNum.toLocaleString('en-IN')}. ${notes}`.trim(),
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Servicing Estimate Received: ${id}`,
      message: `Estimate of Rs. ${costNum.toLocaleString('en-IN')} submitted for ${sr.furniture_name} (${id}).`,
      type: 'servicing',
      link: `/furniture-admin/servicing/${id}`,
      department: sr.department,
      recipientRoles: ['furniture_admin'],
      excludeUserId: user.id,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    res.json(updated[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Forward servicing estimate to Super Admin for approval
router.post('/:id/forward-approval', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { remarks = '' } = req.body || {};

    const [srRows] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    if (srRows.length === 0) return res.status(404).json({ error: 'Service request not found' });
    const sr = srRows[0];

    connection = await pool.getConnection();
    await connection.beginTransaction();

    await connection.query(
      `UPDATE service_requests SET status = 'Awaiting Approval', servicing_remarks = COALESCE(NULLIF(?, ''), servicing_remarks) WHERE id = ?`,
      [remarks, id]
    );

    await connection.query(
      `INSERT INTO approval_history (
        id, entity_type, entity_id, related_request_id, submitted_by_id, submitted_by_name,
        estimated_amount, recommended_dealer_id, recommended_dealer_name, action, approval_remarks
      ) VALUES (?, 'service_request', ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`,
      [
        makeId('APR'),
        id,
        id,
        user.id,
        user.name,
        sr.estimated_cost || 0,
        sr.assigned_dealer_id || null,
        sr.assigned_dealer_name || '',
        remarks || `Servicing estimate for ${sr.furniture_name} (Rs. ${sr.estimated_cost || 0})`,
      ]
    );

    await recordStatusHistory({
      requestType: 'servicing',
      requestId: id,
      previousStatus: sr.status,
      newStatus: 'Awaiting Approval',
      user,
      remarks: `Forwarded servicing estimate (Rs. ${sr.estimated_cost || 0}) to Super Admin. ${remarks}`.trim(),
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Servicing Approval Required: ${id}`,
      message: `${user.name} submitted servicing estimate of Rs. ${Number(sr.estimated_cost || 0).toLocaleString('en-IN')} for ${sr.furniture_name}.`,
      type: 'approval',
      link: '/furniture-admin/approvals',
      department: sr.department,
      recipientRoles: ['superadmin'],
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    res.json(updated[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// PATCH Update servicing progress / mark completed (by assigned Dealer or Furniture Admin)
router.patch('/:id/progress', requireRole('furniture_admin', 'superadmin', 'dealer'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { status, technician_name, technician_phone, progress_notes, completion_evidence, actual_cost } = req.body || {};

    const [srRows] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    if (srRows.length === 0) return res.status(404).json({ error: 'Service request not found' });
    const sr = srRows[0];

    if (user.role === 'dealer' && sr.assigned_dealer_id !== user.vendor_id) {
      return res.status(403).json({ error: 'Forbidden: Dealers can only update their own servicing tasks.' });
    }

    // Cannot jump to In Progress / Completed if currently Awaiting Approval or Rejected
    if (['Awaiting Approval', 'Rejected', 'Cancelled'].includes(sr.status) && ['In Progress', 'Completed'].includes(status)) {
      return res.status(403).json({
        error: `Cannot start or complete servicing while status is '${sr.status}'. Super Admin approval is required.`,
      });
    }
    if (status === 'Verified') {
      return res.status(400).json({ error: 'Use /verify endpoint to verify completed servicing.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const nextStatus = status || sr.status;
    const evidenceJson = completion_evidence ? JSON.stringify(completion_evidence) : null;

    await connection.query(
      `UPDATE service_requests
       SET status = ?,
           technician_name = COALESCE(?, technician_name),
           technician_phone = COALESCE(?, technician_phone),
           progress_notes = COALESCE(?, progress_notes),
           completion_evidence = COALESCE(?, completion_evidence),
           actual_cost = COALESCE(?, actual_cost),
           completed_at = CASE WHEN ? = 'Completed' THEN NOW() ELSE completed_at END
       WHERE id = ?`,
      [
        nextStatus,
        technician_name ?? null,
        technician_phone ?? null,
        progress_notes ?? null,
        evidenceJson,
        actual_cost !== undefined ? parseFloat(actual_cost) : null,
        nextStatus,
        id,
      ]
    );

    if (nextStatus === 'In Progress' && sr.furniture_asset_id) {
      await connection.query(`UPDATE assets SET status = 'Under Maintenance' WHERE id = ?`, [sr.furniture_asset_id]);
      await connection.query(
        `UPDATE dealer_assignments SET status = 'In Progress' WHERE assignment_type = 'servicing' AND reference_id = ?`,
        [id]
      );
    }

    if (nextStatus === 'Completed') {
      await connection.query(
        `UPDATE dealer_assignments SET status = 'Completed' WHERE assignment_type = 'servicing' AND reference_id = ?`,
        [id]
      );
      await notifyFurnitureWorkflow({
        title: `Servicing Completed (Pending Verification): ${id}`,
        message: `Servicing work for ${sr.furniture_name} (${sr.furniture_asset_id}) has been marked completed. Please inspect and verify.`,
        type: 'servicing',
        link: `/furniture-admin/servicing/${id}`,
        department: sr.department,
        recipientRoles: ['furniture_admin', 'deptadmin'],
        excludeUserId: user.id,
        assetId: sr.furniture_asset_id,
        connection,
      });
    }

    await recordStatusHistory({
      requestType: 'servicing',
      requestId: id,
      previousStatus: sr.status,
      newStatus: nextStatus,
      user,
      remarks: progress_notes || `Servicing status updated to ${nextStatus}.`,
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'UPDATE_SERVICING_PROGRESS',
      entity: 'service_requests',
      entityId: id,
      details: `${sr.status} -> ${nextStatus}. ${progress_notes || ''}`,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    res.json({
      ...updated[0],
      issue_images: safeParseJson(updated[0].issue_images, []),
      completion_evidence: safeParseJson(updated[0].completion_evidence, []),
    });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Verify completed servicing -> updates assets & syncs maintenance_logs atomically
router.post('/:id/verify', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const {
      furniture_condition_after = 'Good',
      servicing_remarks = '',
      actual_cost,
      completedDate = new Date().toISOString().slice(0, 10),
    } = req.body || {};

    const [srRows] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    if (srRows.length === 0) return res.status(404).json({ error: 'Service request not found' });
    const sr = srRows[0];

    const finalCost = actual_cost !== undefined && actual_cost !== '' ? parseFloat(actual_cost) : (parseFloat(sr.actual_cost) || parseFloat(sr.estimated_cost) || 0);

    connection = await pool.getConnection();
    await connection.beginTransaction();

    let maintenanceLogId = sr.maintenance_log_id;
    if (maintenanceLogId) {
      await connection.query(
        `UPDATE maintenance_logs
         SET status = 'Completed', completedDate = ?, cost = ?, vendor = ?, technicianNotes = ?
         WHERE id = ?`,
        [
          completedDate,
          finalCost,
          sr.assigned_dealer_name || '',
          `${sr.technician_name ? 'Tech: ' + sr.technician_name + ' | ' : ''}${servicing_remarks || sr.progress_notes || 'Verified by Furniture Admin'}`,
          maintenanceLogId,
        ]
      );
    } else {
      maintenanceLogId = `MNT-SRV-${Date.now().toString().slice(-6)}`;
      await connection.query(
        `INSERT INTO maintenance_logs (
          id, assetId, furniture, issueDescription, scheduledDate, completedDate, cost, status, vendor, technicianNotes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Completed', ?, ?)`,
        [
          maintenanceLogId,
          sr.furniture_asset_id,
          sr.furniture_name,
          sr.issue_description,
          sr.request_date instanceof Date ? sr.request_date.toISOString().slice(0, 10) : String(sr.request_date || completedDate).slice(0, 10),
          completedDate,
          finalCost,
          sr.assigned_dealer_name || '',
          `${sr.technician_name ? 'Tech: ' + sr.technician_name + ' | ' : ''}${servicing_remarks || sr.progress_notes || 'Verified by Furniture Admin'}`,
        ]
      );
    }

    await connection.query(
      `UPDATE service_requests
       SET status = 'Verified',
           actual_cost = ?,
           furniture_condition_after = ?,
           servicing_remarks = ?,
           verified_by = ?,
           verified_at = NOW(),
           completed_at = COALESCE(completed_at, NOW()),
           maintenance_log_id = ?
       WHERE id = ?`,
      [finalCost, furniture_condition_after, servicing_remarks, user.name, maintenanceLogId, id]
    );

    if (sr.furniture_asset_id) {
      await connection.query(
        `UPDATE assets SET status = 'Available', \`condition\` = ? WHERE id = ?`,
        [furniture_condition_after, sr.furniture_asset_id]
      );
    }

    await recordStatusHistory({
      requestType: 'servicing',
      requestId: id,
      previousStatus: sr.status,
      newStatus: 'Verified',
      user,
      remarks: `Servicing verified by ${user.name}. Condition updated to ${furniture_condition_after}. Synced to maintenance log ${maintenanceLogId}.`,
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'VERIFY_SERVICING',
      entity: 'service_requests',
      entityId: id,
      details: `Verified servicing ${id} for ${sr.furniture_asset_id}. Cost: Rs. ${finalCost}. Maintenance log: ${maintenanceLogId}`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Servicing Verified: ${id}`,
      message: `Servicing for ${sr.furniture_name} (${sr.furniture_asset_id}) verified. Asset condition set to ${furniture_condition_after}.`,
      type: 'servicing',
      link: `/furniture-admin/servicing/${id}`,
      department: sr.department,
      recipientRoles: ['deptadmin', 'superadmin'],
      assetId: sr.furniture_asset_id,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM service_requests WHERE id = ?', [id]);
    res.json({ success: true, serviceRequest: updated[0], maintenanceLogId });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

export default router;
