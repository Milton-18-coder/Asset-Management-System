import { Router } from 'express';
import { getPool } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import {
  logFurnitureAudit,
  makeId,
  notifyFurnitureWorkflow,
  recordStatusHistory,
} from '../services/furnitureNotificationService.js';

const router = Router();

// GET pending approvals + approval history
router.get('/', requireRole('superadmin', 'furniture_admin', 'auditor'), async (req, res) => {
  try {
    const pool = getPool();

    const [pendingPurchaseRequests] = await pool.query(
      `SELECT pr.*, dq.id AS quotation_id, dq.grand_total AS recommended_amount,
              dq.unit_price AS recommended_unit_price, dq.warranty_period, dq.estimated_delivery_date,
              v.id AS dealer_id, v.name AS dealer_name, v.rating AS dealer_rating
       FROM purchase_requests pr
       LEFT JOIN dealer_quotations dq ON dq.id = pr.recommended_quotation_id
       LEFT JOIN vendors v ON v.id = dq.dealer_id
       WHERE pr.status = 'Awaiting Approval'
       ORDER BY pr.updated_at DESC`
    );

    const [pendingServiceRequests] = await pool.query(
      `SELECT sr.*, v.name AS dealer_name, v.rating AS dealer_rating
       FROM service_requests sr
       LEFT JOIN vendors v ON v.id = sr.assigned_dealer_id
       WHERE sr.status = 'Awaiting Approval'
       ORDER BY sr.updated_at DESC`
    );

    const [pendingPurchaseOrders] = await pool.query(
      `SELECT po.* FROM purchase_orders po WHERE po.status = 'Awaiting Approval' ORDER BY po.updated_at DESC`
    );

    const [history] = await pool.query(
      `SELECT * FROM approval_history ORDER BY created_at DESC LIMIT 200`
    );

    res.json({
      pendingPurchaseRequests,
      pendingServiceRequests,
      pendingPurchaseOrders,
      history,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST Super Admin Approve or Reject decision (STRICTLY superadmin only)
router.post('/decision', requireRole('superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { entityType, entityId, decision, approvalRemarks = '', rejectionReason = '' } = req.body || {};

    if (!['purchase_request', 'service_request', 'purchase_order'].includes(entityType)) {
      return res.status(400).json({ error: 'Invalid entityType for approval decision.' });
    }
    if (!['Approved', 'Rejected'].includes(decision)) {
      return res.status(400).json({ error: "decision must be 'Approved' or 'Rejected'." });
    }
    if (decision === 'Rejected' && !String(rejectionReason || approvalRemarks).trim()) {
      return res.status(400).json({ error: 'Rejection reason is required when rejecting a recommendation.' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    let amount = 0;
    let dealerId = null;
    let dealerName = '';
    let department = null;
    let link = '/furniture-admin/approvals';
    let title = '';
    let message = '';

    if (entityType === 'purchase_request') {
      const [prRows] = await connection.query('SELECT * FROM purchase_requests WHERE id = ?', [entityId]);
      if (prRows.length === 0) {
        await connection.rollback();
        return res.status(404).json({ error: 'Purchase request not found' });
      }
      const pr = prRows[0];
      department = pr.department;

      let quote = null;
      if (pr.recommended_quotation_id) {
        const [qRows] = await connection.query(
          `SELECT dq.*, v.name AS dealer_name FROM dealer_quotations dq JOIN vendors v ON v.id = dq.dealer_id WHERE dq.id = ?`,
          [pr.recommended_quotation_id]
        );
        quote = qRows[0] || null;
      }

      amount = quote ? Number(quote.grand_total) : 0;
      dealerId = quote?.dealer_id || null;
      dealerName = quote?.dealer_name || '';

      if (decision === 'Approved') {
        await connection.query(
          `UPDATE purchase_requests
           SET status = 'Approved', approved_by_id = ?, approved_by_name = ?, approval_date = NOW(), rejection_reason = NULL
           WHERE id = ?`,
          [user.id, user.name, entityId]
        );
        if (quote) {
          await connection.query(`UPDATE dealer_quotations SET status = 'Approved' WHERE id = ?`, [quote.id]);
          await connection.query(
            `UPDATE dealer_quotations SET status = 'Rejected' WHERE purchase_request_id = ? AND id != ? AND status != 'Requested'`,
            [entityId, quote.id]
          );
        }
      } else {
        await connection.query(
          `UPDATE purchase_requests
           SET status = 'Rejected', approved_by_id = ?, approved_by_name = ?, approval_date = NOW(), rejection_reason = ?
           WHERE id = ?`,
          [user.id, user.name, rejectionReason || approvalRemarks, entityId]
        );
        if (quote) {
          await connection.query(`UPDATE dealer_quotations SET status = 'Rejected' WHERE id = ?`, [quote.id]);
        }
      }

      await recordStatusHistory({
        requestType: 'purchase',
        requestId: entityId,
        previousStatus: pr.status,
        newStatus: decision,
        user,
        remarks: decision === 'Approved' ? approvalRemarks || 'Approved by Super Admin' : rejectionReason || approvalRemarks,
        connection,
      });

      link = `/furniture-admin/purchase-requests/${entityId}`;
      title = `Purchase ${decision}: ${entityId}`;
      message = `Super Admin ${user.name} ${decision.toLowerCase()} purchase request ${entityId} (${pr.furniture_name}). ${decision === 'Rejected' ? 'Reason: ' + (rejectionReason || approvalRemarks) : approvalRemarks}`;
    } else if (entityType === 'service_request') {
      const [srRows] = await connection.query('SELECT * FROM service_requests WHERE id = ?', [entityId]);
      if (srRows.length === 0) {
        await connection.rollback();
        return res.status(404).json({ error: 'Service request not found' });
      }
      const sr = srRows[0];
      department = sr.department;
      amount = Number(sr.estimated_cost || 0);
      dealerId = sr.assigned_dealer_id;
      dealerName = sr.assigned_dealer_name || '';

      await connection.query(
        `UPDATE service_requests
         SET status = ?, approved_by_id = ?, approved_by_name = ?, approval_date = NOW(), rejection_reason = ?
         WHERE id = ?`,
        [decision, user.id, user.name, decision === 'Rejected' ? rejectionReason || approvalRemarks : null, entityId]
      );

      await recordStatusHistory({
        requestType: 'servicing',
        requestId: entityId,
        previousStatus: sr.status,
        newStatus: decision,
        user,
        remarks: decision === 'Approved' ? approvalRemarks || 'Servicing estimate approved' : rejectionReason || approvalRemarks,
        connection,
      });

      link = `/furniture-admin/servicing/${entityId}`;
      title = `Servicing ${decision}: ${entityId}`;
      message = `Super Admin ${user.name} ${decision.toLowerCase()} servicing request ${entityId} for ${sr.furniture_name}.`;
    } else if (entityType === 'purchase_order') {
      const [poRows] = await connection.query('SELECT * FROM purchase_orders WHERE id = ?', [entityId]);
      if (poRows.length === 0) {
        await connection.rollback();
        return res.status(404).json({ error: 'Purchase Order not found' });
      }
      const po = poRows[0];
      department = po.department;
      amount = Number(po.total_amount || 0);
      dealerId = po.dealer_id;
      dealerName = po.dealer_name;

      await connection.query(
        `UPDATE purchase_orders
         SET status = ?, approved_by_id = ?, approved_by_name = ?
         WHERE id = ?`,
        [decision === 'Approved' ? 'Approved' : 'Cancelled', user.id, user.name, entityId]
      );

      await recordStatusHistory({
        requestType: 'purchase_order',
        requestId: entityId,
        previousStatus: po.status,
        newStatus: decision === 'Approved' ? 'Approved' : 'Cancelled',
        user,
        remarks: approvalRemarks || rejectionReason,
        connection,
      });

      link = '/furniture-admin/purchase-orders';
      title = `Purchase Order ${decision}: ${po.po_number}`;
      message = `Super Admin ${user.name} ${decision.toLowerCase()} Purchase Order ${po.po_number}.`;
    }

    await connection.query(
      `INSERT INTO approval_history (
        id, entity_type, entity_id, related_request_id, submitted_by_id, submitted_by_name,
        estimated_amount, recommended_dealer_id, recommended_dealer_name, action,
        approved_by_id, approved_by_name, approval_date, rejection_reason, approval_remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?)`,
      [
        makeId('APR'),
        entityType,
        entityId,
        entityId,
        user.id,
        user.name,
        amount,
        dealerId,
        dealerName,
        decision,
        user.id,
        user.name,
        decision === 'Rejected' ? rejectionReason || approvalRemarks : null,
        approvalRemarks || '',
      ]
    );

    await logFurnitureAudit({
      user,
      action: decision === 'Approved' ? 'APPROVE_PROCUREMENT' : 'REJECT_PROCUREMENT',
      entity: entityType,
      entityId,
      details: `${decision} by ${user.name}. ${approvalRemarks || rejectionReason}`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title,
      message,
      type: 'approval',
      link,
      department,
      recipientRoles: ['furniture_admin', 'deptadmin'],
      recipientVendorIds: decision === 'Approved' && dealerId && entityType === 'service_request' ? [dealerId] : [],
      connection,
    });

    await connection.commit();
    res.json({ success: true, entityType, entityId, decision });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

export default router;
