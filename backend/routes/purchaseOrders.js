import { Router } from 'express';
import { getPool } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import { generatePurchaseOrderPDF } from '../services/pdfService.js';
import {
  generateSequentialId,
  logFurnitureAudit,
  makeId,
  notifyFurnitureWorkflow,
  recordStatusHistory,
} from '../services/furnitureNotificationService.js';

const router = Router();

// GET all purchase orders (role-scoped)
router.get('/', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { status, delivery_status, department, dealer_id, search } = req.query;

    let sql = `
      SELECT po.*, v.contactPerson AS dealer_contact, v.phone AS dealer_phone, v.email AS dealer_email,
             pr.furniture_name AS request_furniture_name, pr.priority AS request_priority
      FROM purchase_orders po
      LEFT JOIN vendors v ON v.id = po.dealer_id
      LEFT JOIN purchase_requests pr ON pr.id = po.purchase_request_id
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'dealer') {
      if (!user.vendor_id) return res.json([]);
      sql += ' AND po.dealer_id = ?';
      params.push(user.vendor_id);
    } else if (user.role === 'deptadmin') {
      sql += ' AND po.department = ?';
      params.push(user.department);
    } else if (department && department !== 'All') {
      sql += ' AND po.department = ?';
      params.push(department);
    }

    if (dealer_id && dealer_id !== 'All' && user.role !== 'dealer') {
      sql += ' AND po.dealer_id = ?';
      params.push(dealer_id);
    }
    if (status && status !== 'All') {
      sql += ' AND po.status = ?';
      params.push(status);
    }
    if (delivery_status && delivery_status !== 'All') {
      sql += ' AND po.delivery_status = ?';
      params.push(delivery_status);
    }
    if (search) {
      sql += ' AND (po.po_number LIKE ? OR po.dealer_name LIKE ? OR po.department LIKE ? OR po.purchase_request_id LIKE ?)';
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }

    sql += ' ORDER BY po.created_at DESC';
    const [orders] = await pool.query(sql, params);

    if (orders.length > 0) {
      const ids = orders.map((o) => o.id);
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
      orders.forEach((o) => {
        o.items = itemMap.get(o.id) || [];
      });
    }

    res.json(orders);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET single PO
router.get('/:id', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;

    const [rows] = await pool.query('SELECT * FROM purchase_orders WHERE id = ? OR po_number = ?', [id, id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Purchase Order not found' });
    const order = rows[0];

    if (user.role === 'dealer' && order.dealer_id !== user.vendor_id) {
      return res.status(403).json({ error: 'Forbidden: Dealers can only view their own Purchase Orders.' });
    }
    if (user.role === 'deptadmin' && order.department !== user.department) {
      return res.status(403).json({ error: 'Forbidden: You can only view orders for your own department.' });
    }

    const [items] = await pool.query('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?', [order.id]);
    const [dealerRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [order.dealer_id]);
    const [history] = await pool.query(
      `SELECT * FROM request_status_history WHERE request_type = 'purchase_order' AND request_id = ? ORDER BY created_at ASC`,
      [order.id]
    );

    res.json({ ...order, items, dealer: dealerRows[0] || null, statusHistory: history });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET Purchase Order PDF download
router.get('/:id/pdf', requireRole('superadmin', 'furniture_admin', 'deptadmin', 'auditor', 'dealer'), async (req, res) => {
  try {
    const pool = getPool();
    const user = req.authUser;
    const { id } = req.params;

    const [rows] = await pool.query('SELECT * FROM purchase_orders WHERE id = ? OR po_number = ?', [id, id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Purchase Order not found' });
    const order = rows[0];

    if (user.role === 'dealer' && order.dealer_id !== user.vendor_id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (user.role === 'deptadmin' && order.department !== user.department) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const [items] = await pool.query('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?', [order.id]);
    const [dealerRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [order.dealer_id]);

    const pdfBuffer = await generatePurchaseOrderPDF({
      order,
      items,
      dealer: dealerRows[0] || { name: order.dealer_name },
    });

    const filename = `${order.po_number || order.id}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST create Purchase Order (requires Super Admin approval of Purchase Request)
router.post('/', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const body = req.body || {};
    const { purchase_request_id, quotation_id, expected_delivery_date, target_building, target_room, status = 'Approved' } = body;

    if (!purchase_request_id) {
      return res.status(400).json({ error: 'purchase_request_id is required.' });
    }

    const [prRows] = await pool.query('SELECT * FROM purchase_requests WHERE id = ?', [purchase_request_id]);
    if (prRows.length === 0) return res.status(404).json({ error: 'Purchase request not found.' });
    const pr = prRows[0];

    // Enforce Super Admin approval
    if (!['Approved', 'Order Placed'].includes(pr.status)) {
      return res.status(403).json({
        error: `Cannot generate Purchase Order: Request ${pr.id} has status '${pr.status}'. Super Admin approval is required first.`,
      });
    }

    const selectedQuoteId = quotation_id || pr.recommended_quotation_id;
    let quote = null;
    if (selectedQuoteId) {
      const [qRows] = await pool.query(
        `SELECT dq.*, v.name AS dealer_name FROM dealer_quotations dq JOIN vendors v ON v.id = dq.dealer_id WHERE dq.id = ?`,
        [selectedQuoteId]
      );
      quote = qRows[0] || null;
    }

    const dealerId = body.dealer_id || quote?.dealer_id;
    if (!dealerId) {
      return res.status(400).json({ error: 'A valid approved quotation or dealer_id is required.' });
    }

    const [vRows] = await pool.query('SELECT id, name FROM vendors WHERE id = ?', [dealerId]);
    if (vRows.length === 0) return res.status(404).json({ error: 'Dealer not found.' });
    const dealer = vRows[0];

    const quantity = parseInt(body.quantity ?? quote?.quantity ?? pr.quantity, 10) || 1;
    const unitPrice = parseFloat(body.unit_price ?? quote?.unit_price ?? 0);
    const gstPercent = parseFloat(body.gst_percent ?? quote?.gst_percent ?? 18);
    const subtotal = parseFloat((quantity * unitPrice).toFixed(2));
    const gstAmount = parseFloat(((subtotal * gstPercent) / 100).toFixed(2));
    const transport = parseFloat(body.transportation_charges ?? quote?.transportation_charges ?? 0);
    const install = parseFloat(body.installation_charges ?? quote?.installation_charges ?? 0);
    const totalAmount = parseFloat((subtotal + gstAmount + transport + install).toFixed(2));

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const poId = await generateSequentialId('purchase_orders', 'PO', connection);
    const allowedInitialStatuses = ['Draft', 'Approved', 'Sent to Dealer'];
    const initialPoStatus = allowedInitialStatuses.includes(status) ? status : 'Approved';
    const orderDate = body.order_date || new Date().toISOString().slice(0, 10);
    const expDate = expected_delivery_date || quote?.estimated_delivery_date || pr.preferred_delivery_date || null;

    await connection.query(
      `INSERT INTO purchase_orders (
        id, po_number, purchase_request_id, quotation_id, dealer_id, dealer_name, department,
        subtotal, gst_amount, transportation_charges, installation_charges, total_amount,
        order_date, expected_delivery_date, payment_status, delivery_status, status,
        delivery_notes, created_by_id, created_by_name, approved_by_id, approved_by_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', 'Pending', ?, ?, ?, ?, ?, ?)`,
      [
        poId,
        poId,
        pr.id,
        quote?.id || null,
        dealer.id,
        dealer.name,
        pr.department,
        subtotal,
        gstAmount,
        transport,
        install,
        totalAmount,
        orderDate,
        expDate,
        initialPoStatus,
        body.delivery_notes || '',
        user.id,
        user.name,
        pr.approved_by_id || null,
        pr.approved_by_name || 'Super Admin',
      ]
    );

    await connection.query(
      `INSERT INTO purchase_order_items (
        id, purchase_order_id, furniture_name, category, sub_category, specifications,
        quantity, delivered_quantity, unit_price, gst_percent, gst_amount, total_price,
        warranty_period, target_building, target_room
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      [
        makeId('POI'),
        poId,
        body.furniture_name || pr.furniture_name,
        pr.furniture_category,
        pr.sub_category || pr.furniture_category,
        pr.specifications || '',
        quantity,
        unitPrice,
        gstPercent,
        gstAmount,
        parseFloat((subtotal + gstAmount).toFixed(2)),
        body.warranty_period || quote?.warranty_period || '2 Years Standard',
        target_building || 'Engineering Block',
        target_room || '',
      ]
    );

    await connection.query(`UPDATE purchase_requests SET status = 'Order Placed' WHERE id = ?`, [pr.id]);

    await connection.query(
      `INSERT INTO dealer_assignments (
        id, assignment_type, reference_id, dealer_id, dealer_name, assigned_by_id, assigned_by_name,
        status, due_date, communication_notes
      ) VALUES (?, 'purchase_order', ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [makeId('ASN'), poId, dealer.id, dealer.name, user.id, user.name, expDate, `Purchase Order ${poId} for ${quantity}x ${pr.furniture_name}`]
    );

    await recordStatusHistory({
      requestType: 'purchase_order',
      requestId: poId,
      previousStatus: null,
      newStatus: initialPoStatus,
      user,
      remarks: `PO ${poId} generated from approved request ${pr.id}.`,
      connection,
    });

    await recordStatusHistory({
      requestType: 'purchase',
      requestId: pr.id,
      previousStatus: pr.status,
      newStatus: 'Order Placed',
      user,
      remarks: `Purchase Order ${poId} created and assigned to ${dealer.name}.`,
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'CREATE_PURCHASE_ORDER',
      entity: 'purchase_orders',
      entityId: poId,
      details: `Created PO ${poId} for ${dealer.name} (Total: Rs. ${totalAmount})`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Purchase Order Created: ${poId}`,
      message: `Purchase Order ${poId} (${quantity}x ${pr.furniture_name}) issued to ${dealer.name}.`,
      type: 'purchase_order',
      link: '/furniture-admin/purchase-orders',
      department: pr.department,
      recipientRoles: ['superadmin', 'deptadmin'],
      recipientVendorIds: [dealer.id],
      connection,
    });

    await connection.commit();
    const [created] = await pool.query('SELECT * FROM purchase_orders WHERE id = ?', [poId]);
    res.status(201).json(created[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// PATCH update PO status / delivery tracking / payment status
router.patch('/:id/status', requireRole('furniture_admin', 'superadmin', 'dealer'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const { status, delivery_status, expected_delivery_date, payment_status, delivery_notes } = req.body || {};

    const [rows] = await pool.query('SELECT * FROM purchase_orders WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Purchase Order not found' });
    const po = rows[0];

    if (user.role === 'dealer') {
      if (po.dealer_id !== user.vendor_id) {
        return res.status(403).json({ error: 'Forbidden: You can only update your own assigned orders.' });
      }
      if (payment_status) {
        return res.status(403).json({ error: 'Forbidden: Dealers cannot modify payment status.' });
      }
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const nextStatus = status || po.status;
    const nextDeliveryStatus = delivery_status || po.delivery_status;

    await connection.query(
      `UPDATE purchase_orders
       SET status = ?,
           delivery_status = ?,
           expected_delivery_date = COALESCE(?, expected_delivery_date),
           payment_status = COALESCE(?, payment_status),
           delivery_notes = COALESCE(?, delivery_notes)
       WHERE id = ?`,
      [
        nextStatus,
        nextDeliveryStatus,
        expected_delivery_date || null,
        user.role === 'dealer' ? null : (payment_status || null),
        delivery_notes !== undefined ? delivery_notes : null,
        id,
      ]
    );

    if (nextStatus === 'Processing' || nextStatus === 'Sent to Dealer') {
      await connection.query(
        `UPDATE dealer_assignments SET status = 'In Progress' WHERE assignment_type = 'purchase_order' AND reference_id = ?`,
        [id]
      );
    }

    await recordStatusHistory({
      requestType: 'purchase_order',
      requestId: id,
      previousStatus: po.status,
      newStatus: nextStatus,
      user,
      remarks: delivery_notes || `Order updated to ${nextStatus} (${nextDeliveryStatus})`,
      connection,
    });

    const prevExpected = po.expected_delivery_date instanceof Date ? po.expected_delivery_date.toISOString().slice(0, 10) : String(po.expected_delivery_date || '').slice(0, 10);
    if (expected_delivery_date && expected_delivery_date !== prevExpected) {
      await notifyFurnitureWorkflow({
        title: `Delivery Scheduled: ${po.po_number}`,
        message: `Expected delivery date for ${po.po_number} updated to ${expected_delivery_date}.`,
        type: 'delivery',
        link: '/furniture-admin/deliveries',
        department: po.department,
        recipientRoles: ['furniture_admin', 'deptadmin'],
        excludeUserId: user.id,
        connection,
      });
    }

    await logFurnitureAudit({
      user,
      action: 'UPDATE_PURCHASE_ORDER',
      entity: 'purchase_orders',
      entityId: id,
      details: `PO ${po.po_number}: ${po.status} -> ${nextStatus}, Delivery: ${nextDeliveryStatus}`,
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM purchase_orders WHERE id = ?', [id]);
    res.json(updated[0]);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

// POST Verify Delivery & Atomic Inventory + Purchase History Update (no duplicate assets!)
router.post('/:id/verify-delivery', requireRole('furniture_admin', 'superadmin'), async (req, res) => {
  const pool = getPool();
  let connection = null;
  try {
    const user = req.authUser;
    const { id } = req.params;
    const {
      actual_delivery_date = new Date().toISOString().slice(0, 10),
      delivery_challan_no = '',
      invoice_number = '',
      received_by = '',
      payment_status = 'Paid',
      delivery_notes = '',
      target_building = 'Engineering Block',
      target_room = '',
      partial = false,
      delivered_quantities = {},
    } = req.body || {};

    const [poRows] = await pool.query('SELECT * FROM purchase_orders WHERE id = ?', [id]);
    if (poRows.length === 0) return res.status(404).json({ error: 'Purchase Order not found' });
    const po = poRows[0];

    const [items] = await pool.query('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?', [id]);

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const nextPoStatus = partial ? 'Partially Delivered' : 'Delivered';
    const nextDeliveryStatus = partial ? 'Partially Delivered' : 'Verified';
    const nextPrStatus = partial ? 'Partially Delivered' : 'Completed';

    await connection.query(
      `UPDATE purchase_orders
       SET status = ?, delivery_status = ?, actual_delivery_date = ?, delivery_challan_no = ?,
           invoice_number = ?, received_by = ?, verified_by = ?, verified_at = NOW(),
           payment_status = ?, delivery_notes = COALESCE(NULLIF(?, ''), delivery_notes)
       WHERE id = ?`,
      [
        nextPoStatus,
        nextDeliveryStatus,
        actual_delivery_date,
        delivery_challan_no,
        invoice_number || po.po_number,
        received_by || user.name,
        user.name,
        payment_status,
        delivery_notes,
        id,
      ]
    );

    await connection.query(`UPDATE purchase_requests SET status = ? WHERE id = ?`, [nextPrStatus, po.purchase_request_id]);

    if (!partial) {
      await connection.query(
        `UPDATE dealer_assignments SET status = 'Completed' WHERE assignment_type = 'purchase_order' AND reference_id = ?`,
        [id]
      );
    }

    const syncedAssets = [];
    // Sync inventory & purchase_history on verified delivery without duplicating assets
    if (!po.inventory_synced) {
      for (const item of items) {
        const qtyDelivered = partial
          ? Math.max(0, Math.min(item.quantity, parseInt(delivered_quantities[item.id] ?? item.quantity, 10) || 0))
          : item.quantity;

        if (qtyDelivered <= 0) continue;

        const bldg = target_building || item.target_building || 'Engineering Block';
        const room = target_room || item.target_room || `${po.department.slice(0, 3).toUpperCase()}-101`;

        let assetId = item.created_asset_id;
        if (assetId) {
          // Update existing linked asset instead of duplicating
          await connection.query(
            `UPDATE assets SET quantity = quantity + ?, cost = ?, supplier = ?, purchaseDate = ?, warranty = ? WHERE id = ?`,
            [qtyDelivered - (item.delivered_quantity || 0), item.unit_price, po.dealer_name, actual_delivery_date, item.warranty_period || '2 Years Standard', assetId]
          );
        } else {
          // Check if an identical asset record was already linked to this PO item or exact same name+dept+room+purchaseDate
          const [existingMatch] = await connection.query(
            `SELECT id FROM assets WHERE name = ? AND department = ? AND room = ? AND supplier = ? AND purchaseDate = ? LIMIT 1`,
            [item.furniture_name, po.department, room, po.dealer_name, actual_delivery_date]
          );

          if (existingMatch.length > 0) {
            assetId = existingMatch[0].id;
            await connection.query(
              `UPDATE assets SET quantity = quantity + ? WHERE id = ?`,
              [qtyDelivered, assetId]
            );
          } else {
            assetId = await generateSequentialId('assets', 'AST-FUR', connection);
            await connection.query(
              `INSERT INTO assets (
                id, name, mainCategory, category, itemType, building, department, room,
                assignedTo, assignedRole, assignedEmail, \`condition\`, status,
                purchaseDate, cost, supplier, warranty, quantity, description
              ) VALUES (?, ?, 'Furniture', ?, ?, ?, ?, ?, ?, 'Department Custodian', '', 'Good', 'Available', ?, ?, ?, ?, ?, ?)`,
              [
                assetId,
                item.furniture_name,
                item.category || 'Furniture',
                item.sub_category || item.category || 'General',
                bldg,
                po.department,
                room,
                received_by || po.department,
                actual_delivery_date,
                item.unit_price,
                po.dealer_name,
                item.warranty_period || '2 Years Standard',
                qtyDelivered,
                item.specifications || `Procured via ${po.po_number}`,
              ]
            );
          }
          await connection.query(
            `UPDATE purchase_order_items SET created_asset_id = ?, delivered_quantity = ? WHERE id = ?`,
            [assetId, qtyDelivered, item.id]
          );
        }

        // Prevent duplicate purchase_history rows for the same PO + item
        const invNum = invoice_number || po.po_number;
        const [existingPh] = await connection.query(
          `SELECT id FROM purchase_history WHERE invoiceNumber = ? AND assetId = ? LIMIT 1`,
          [invNum, assetId]
        );
        if (existingPh.length === 0) {
          await connection.query(
            `INSERT INTO purchase_history (
              id, assetId, assetName, vendorId, vendorName, categoryName, subcategoryName, itemType,
              purchaseDate, purchasePrice, quantity, totalAmount, invoiceNumber, invoiceDate,
              warrantyExpiry, notes, import_source, created_by
            ) VALUES (?, ?, ?, ?, ?, 'Furniture', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'api', ?)`,
            [
              makeId('PUR'),
              assetId,
              item.furniture_name,
              po.dealer_id,
              po.dealer_name,
              item.category || 'General',
              item.sub_category || item.category || 'General',
              actual_delivery_date,
              item.unit_price,
              qtyDelivered,
              parseFloat((qtyDelivered * Number(item.unit_price)).toFixed(2)),
              invNum,
              actual_delivery_date,
              item.warranty_period || '2 Years Standard',
              `Auto-synced from verified PO ${po.po_number}`,
              user.name,
            ]
          );
        }

        syncedAssets.push(assetId);
      }

      if (!partial) {
        await connection.query(`UPDATE purchase_orders SET inventory_synced = 1 WHERE id = ?`, [id]);
      }
    }

    await recordStatusHistory({
      requestType: 'purchase_order',
      requestId: id,
      previousStatus: po.status,
      newStatus: nextPoStatus,
      user,
      remarks: `Delivery verified (${nextDeliveryStatus}). Inventory synced: ${syncedAssets.join(', ') || 'already synced'}.`,
      connection,
    });

    await recordStatusHistory({
      requestType: 'purchase',
      requestId: po.purchase_request_id,
      previousStatus: 'Order Placed',
      newStatus: nextPrStatus,
      user,
      remarks: `Furniture delivered and verified under ${po.po_number}.`,
      connection,
    });

    await logFurnitureAudit({
      user,
      action: 'VERIFY_DELIVERY',
      entity: 'purchase_orders',
      entityId: id,
      details: `Verified delivery for ${po.po_number}. Synced assets: ${syncedAssets.join(', ')}`,
      connection,
    });

    await notifyFurnitureWorkflow({
      title: `Furniture Delivered & Verified: ${po.po_number}`,
      message: `${po.po_number} delivery verified by ${user.name}. Furniture inventory and purchase history updated for ${po.department}.`,
      type: 'delivery',
      link: '/furniture-admin/deliveries',
      department: po.department,
      recipientRoles: ['superadmin', 'deptadmin'],
      connection,
    });

    await connection.commit();
    const [updated] = await pool.query('SELECT * FROM purchase_orders WHERE id = ?', [id]);
    res.json({ success: true, order: updated[0], syncedAssets });
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    if (connection) connection.release();
  }
});

export default router;
