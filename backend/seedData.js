import { getPool } from './db.js';
import {
  initialPurchaseRequests,
  initialDealerQuotations,
  initialPurchaseOrders,
  initialPurchaseOrderItems,
  initialServiceRequests,
  initialDealerAssignments,
  initialApprovalHistory,
  initialRequestStatusHistory,
  initialDealerCommunications,
} from './initialFurnitureData.js';

export async function seedInitialDataIfEmpty(
  initialAssets,
  initialUsers,
  initialTransfers,
  initialInspections,
  initialNotifications,
  initialDepartments,
  initialBuildings,
  initialRooms,
  initialMaintenanceLogs,
  initialDisposals,
  initialVendors,
  initialAuditLogs,
  initialCategories,
  initialPurchaseHistory
) {
  const pool = getPool();

  try {
    // 0. Normalize legacy department names in existing database tables to the 9 strict departments
    const legacyMappings = [
      { target: 'Computer Science', olds: ['CSE', 'Computer Science & Engineering', 'CS', 'Computer Science Department'] },
      { target: 'Mechanical', olds: ['ME', 'Mechanical Engineering', 'Mech', 'Mechanical Department'] },
      { target: 'Civil', olds: ['Civil Engineering', 'CE', 'Civil Department'] },
      { target: 'IT', olds: ['Information Technology', 'IT Department'] },
      { target: 'AIDS', olds: ['AI & DS', 'AI-DS', 'Artificial Intelligence & Data Science', 'AI/DS', 'AIDS Department'] },
      { target: 'ECE', olds: ['Electronics & Communication', 'Electronics & Communication Engineering', 'ECE Department'] },
      { target: 'EEE', olds: ['Electrical & Electronics Engineering', 'Electrical & Electronics', 'EEE Department'] },
      { target: 'Science & Humanities', olds: ['Physics', 'Chemistry', 'Mathematics', 'Humanities', 'Science', 'S&H', 'Science and Humanities'] },
      { target: 'Admin Block', olds: ['Administration', 'Admin', 'Admin Department', 'Library', 'Principal Office', 'Estate Office'] },
    ];

    for (const m of legacyMappings) {
      const placeholders = m.olds.map(() => '?').join(', ');
      await pool.query(`UPDATE assets SET department = ? WHERE department IN (${placeholders})`, [m.target, ...m.olds]);
      await pool.query(`UPDATE users SET department = ? WHERE department IN (${placeholders})`, [m.target, ...m.olds]);
      await pool.query(`UPDATE transfers SET department = ? WHERE department IN (${placeholders})`, [m.target, ...m.olds]);
      await pool.query(`UPDATE rooms SET department = ? WHERE department IN (${placeholders})`, [m.target, ...m.olds]);
      await pool.query(`UPDATE notifications SET department = ? WHERE department IN (${placeholders})`, [m.target, ...m.olds]);
    }

    // 1. Assets
    try {
      if (initialAssets && initialAssets.length > 0) {
        console.log(`[Seed] Syncing ${initialAssets.length} assets into MySQL...`);
        for (const a of initialAssets) {
          await pool.query(
            `INSERT INTO assets (id, name, mainCategory, category, itemType, building, department, room, assignedTo, assignedRole, assignedEmail, \`condition\`, status, purchaseDate, cost, supplier, warranty, quantity, description)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               name=VALUES(name),
               mainCategory=VALUES(mainCategory),
               category=VALUES(category),
               itemType=VALUES(itemType),
               building=VALUES(building),
               department=VALUES(department),
               room=VALUES(room),
               assignedTo=VALUES(assignedTo),
               assignedRole=VALUES(assignedRole),
               assignedEmail=VALUES(assignedEmail),
               \`condition\`=VALUES(\`condition\`),
               status=VALUES(status),
               purchaseDate=VALUES(purchaseDate),
               cost=VALUES(cost),
               supplier=VALUES(supplier),
               warranty=VALUES(warranty),
               quantity=VALUES(quantity),
               description=VALUES(description)`,
            [
              a.id,
              a.name,
              a.mainCategory || 'Furniture',
              a.category || 'General',
              a.itemType || 'General',
              a.building || 'Engineering Block',
              a.department || 'Admin Block',
              a.room || 'ADM-101',
              a.assignedTo || 'Unassigned',
              a.assignedRole || 'Staff',
              a.assignedEmail || 'admin@nec.edu.in',
              a.condition || 'Good',
              a.status || 'Available',
              a.purchaseDate || '2026-01-01',
              a.cost || 0,
              a.supplier || 'Campus Procurement',
              a.warranty || '1 Year Standard',
              a.quantity || 1,
              a.description || 'General Institutional Asset',
            ]
          );
        }
        console.log('[Seed] Assets synced.');
      }
    } catch (e) {
      console.warn('[Seed] Assets sync error:', e.message);
    }

    // 2. Users
    try {
      if (initialUsers && initialUsers.length > 0) {
        console.log(`[Seed] Syncing ${initialUsers.length} users into MySQL...`);
        for (const u of initialUsers) {
          await pool.query(
            `INSERT INTO users (id, username, password, name, role, department, email, phone, vendor_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               username=VALUES(username),
               password=VALUES(password),
               name=VALUES(name),
               role=VALUES(role),
               department=VALUES(department),
               email=VALUES(email),
               phone=VALUES(phone),
               vendor_id=VALUES(vendor_id)`,
            [u.id, u.username, u.password, u.name, u.role, u.department || null, u.email || '', u.phone || null, u.vendor_id || null]
          );
        }
        console.log('[Seed] Users synced.');
      }
    } catch (e) {
      console.warn('[Seed] Users sync error:', e.message);
    }

    // 3. Transfers
    try {
      if (initialTransfers && initialTransfers.length > 0) {
        console.log(`[Seed] Syncing ${initialTransfers.length} transfers into MySQL...`);
        for (const t of initialTransfers) {
          await pool.query(
            `INSERT INTO transfers (id, assetId, furniture, source, destination, requestedBy, role, department, date, status, reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               assetId=VALUES(assetId),
               furniture=VALUES(furniture),
               source=VALUES(source),
               destination=VALUES(destination),
               requestedBy=VALUES(requestedBy),
               role=VALUES(role),
               department=VALUES(department),
               date=VALUES(date),
               status=VALUES(status),
               reason=VALUES(reason)`,
            [t.id, t.assetId, t.furniture, t.source, t.destination, t.requestedBy, t.role, t.department, t.date || null, t.status || 'Pending', t.reason || '']
          );
        }
        console.log('[Seed] Transfers synced.');
      }
    } catch (e) {
      console.warn('[Seed] Transfers sync error:', e.message);
    }

    // 4. Inspections
    try {
      if (initialInspections && initialInspections.length > 0) {
        console.log(`[Seed] Syncing ${initialInspections.length} inspections into MySQL...`);
        for (const i of initialInspections) {
          await pool.query(
            `INSERT INTO inspections (id, assetId, furniture, location, \`condition\`, inspector, date, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               assetId=VALUES(assetId),
               furniture=VALUES(furniture),
               location=VALUES(location),
               \`condition\`=VALUES(\`condition\`),
               inspector=VALUES(inspector),
               date=VALUES(date),
               notes=VALUES(notes)`,
            [i.id, i.assetId, i.furniture, i.location, i.condition, i.inspector, i.date || null, i.notes || '']
          );
        }
        console.log('[Seed] Inspections synced.');
      }
    } catch (e) {
      console.warn('[Seed] Inspections sync error:', e.message);
    }

    // 5. Notifications
    try {
      if (initialNotifications && initialNotifications.length > 0) {
        console.log(`[Seed] Syncing ${initialNotifications.length} notifications into MySQL...`);
        for (const n of initialNotifications) {
          await pool.query(
            `INSERT INTO notifications (id, title, message, time, \`read\`, department, type, link)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               title=VALUES(title),
               message=VALUES(message),
               time=VALUES(time),
               \`read\`=VALUES(\`read\`),
               department=VALUES(department),
               type=VALUES(type),
               link=VALUES(link)`,
            [n.id, n.title, n.message, n.time, n.read ? 1 : 0, n.department || null, n.type || 'info', n.link || '']
          );
        }
        console.log('[Seed] Notifications synced.');
      }
    } catch (e) {
      console.warn('[Seed] Notifications sync error:', e.message);
    }

    // 6. Departments
    try {
      if (initialDepartments && initialDepartments.length > 0) {
        console.log(`[Seed] Syncing ${initialDepartments.length} departments into MySQL...`);
        const allowedNames = initialDepartments.map(d => d.name);
        const placeholders = allowedNames.map(() => '?').join(', ');
        await pool.query(`DELETE FROM departments WHERE name NOT IN (${placeholders})`, allowedNames);
        for (const d of initialDepartments) {
          await pool.query(
            `INSERT INTO departments (id, name, code, building, hod, admin)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               name=VALUES(name),
               code=VALUES(code),
               building=VALUES(building),
               hod=VALUES(hod),
               admin=VALUES(admin)`,
            [d.id, d.name, d.code, d.building || '', d.hod || '', d.admin || '']
          );
        }
        console.log('[Seed] Departments synced.');
      }
    } catch (e) {
      console.warn('[Seed] Departments sync error:', e.message);
    }

    // 7. Buildings
    try {
      if (initialBuildings && initialBuildings.length > 0) {
        console.log(`[Seed] Syncing ${initialBuildings.length} buildings into MySQL...`);
        for (const b of initialBuildings) {
          // Delete any existing building with this code to prevent unique constraint conflict
          await pool.query('DELETE FROM buildings WHERE code = ? AND id != ?', [b.code, b.id]);
          await pool.query(
            `INSERT INTO buildings (id, name, code, floors)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               name=VALUES(name),
               code=VALUES(code),
               floors=VALUES(floors)`,
            [b.id, b.name, b.code, b.floors || 1]
          );
        }
        console.log('[Seed] Buildings synced.');
      }
    } catch (e) {
      console.warn('[Seed] Buildings sync error:', e.message);
    }

    // 8. Rooms
    try {
      if (initialRooms && initialRooms.length > 0) {
        console.log(`[Seed] Syncing ${initialRooms.length} rooms into MySQL...`);
        for (const r of initialRooms) {
          await pool.query(
            `INSERT INTO rooms (id, number, building, department, floor, type, capacity)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               number=VALUES(number),
               building=VALUES(building),
               department=VALUES(department),
               floor=VALUES(floor),
               type=VALUES(type),
               capacity=VALUES(capacity)`,
            [r.id, r.number, r.building || '', r.department || '', r.floor || 1, r.type || 'Classroom', r.capacity || 30]
          );
        }
        console.log('[Seed] Rooms synced.');
      }
    } catch (e) {
      console.warn('[Seed] Rooms sync error:', e.message);
    }

    // 9. Maintenance Logs
    try {
      if (initialMaintenanceLogs && initialMaintenanceLogs.length > 0) {
        console.log(`[Seed] Syncing ${initialMaintenanceLogs.length} maintenance logs into MySQL...`);
        for (const m of initialMaintenanceLogs) {
          await pool.query(
            `INSERT INTO maintenance_logs (id, assetId, furniture, issueDescription, scheduledDate, completedDate, cost, status, vendor, technicianNotes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               assetId=VALUES(assetId),
               furniture=VALUES(furniture),
               issueDescription=VALUES(issueDescription),
               scheduledDate=VALUES(scheduledDate),
               completedDate=VALUES(completedDate),
               cost=VALUES(cost),
               status=VALUES(status),
               vendor=VALUES(vendor),
               technicianNotes=VALUES(technicianNotes)`,
            [m.id, m.assetId, m.furniture, m.issueDescription, m.scheduledDate || null, m.completedDate || null, m.cost || 0, m.status || 'Scheduled', m.vendor || '', m.technicianNotes || '']
          );
        }
        console.log('[Seed] Maintenance logs synced.');
      }
    } catch (e) {
      console.warn('[Seed] Maintenance logs sync error:', e.message);
    }

    // 10. Disposals
    try {
      if (initialDisposals && initialDisposals.length > 0) {
        console.log(`[Seed] Syncing ${initialDisposals.length} disposals into MySQL...`);
        for (const dp of initialDisposals) {
          await pool.query(
            `INSERT INTO disposals (id, assetId, furniture, disposalDate, reason, resaleValue, approvedBy, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               assetId=VALUES(assetId),
               furniture=VALUES(furniture),
               disposalDate=VALUES(disposalDate),
               reason=VALUES(reason),
               resaleValue=VALUES(resaleValue),
               approvedBy=VALUES(approvedBy),
               notes=VALUES(notes)`,
            [dp.id, dp.assetId, dp.furniture, dp.disposalDate, dp.reason, dp.resaleValue || 0, dp.approvedBy || '', dp.notes || '']
          );
        }
        console.log('[Seed] Disposals synced.');
      }
    } catch (e) {
      console.warn('[Seed] Disposals sync error:', e.message);
    }

    // 11. Vendors
    try {
      if (initialVendors && initialVendors.length > 0) {
        console.log(`[Seed] Syncing ${initialVendors.length} vendors into MySQL...`);
        for (const v of initialVendors) {
          await pool.query(
            `INSERT INTO vendors (id, name, contactPerson, email, phone, address, gstin, rating, services)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               name=VALUES(name),
               contactPerson=VALUES(contactPerson),
               email=VALUES(email),
               phone=VALUES(phone),
               address=VALUES(address),
               gstin=VALUES(gstin),
               rating=VALUES(rating),
               services=VALUES(services)`,
            [v.id, v.name, v.contactPerson || '', v.email || '', v.phone || '', v.address || '', v.gstin || '', v.rating || 4.5, v.services || '']
          );
        }
        console.log('[Seed] Vendors synced.');
      }
    } catch (e) {
      console.warn('[Seed] Vendors sync error:', e.message);
    }

    // 12. Audit Logs
    try {
      if (initialAuditLogs && initialAuditLogs.length > 0) {
        console.log(`[Seed] Syncing ${initialAuditLogs.length} audit logs into MySQL...`);
        for (const au of initialAuditLogs) {
          await pool.query(
            `INSERT INTO audit_logs (id, userId, userName, userRole, action, entity, entityId, details, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               userId=VALUES(userId),
               userName=VALUES(userName),
               userRole=VALUES(userRole),
               action=VALUES(action),
               entity=VALUES(entity),
               entityId=VALUES(entityId),
               details=VALUES(details)`,
            [
              au.id,
              au.userId || null,
              au.userName || '',
              au.userRole || '',
              au.action,
              au.entity,
              au.entityId || '',
              au.details || '',
              au.created_at ? new Date(au.created_at) : new Date()
            ]
          );
        }
        console.log('[Seed] Audit logs synced.');
      }
    } catch (e) {
      console.warn('[Seed] Audit logs sync error:', e.message);
    }

    // 13. Categories
    try {
      if (initialCategories && initialCategories.length > 0) {
        console.log(`[Seed] Syncing ${initialCategories.length} categories into MySQL...`);
        for (const c of initialCategories) {
          await pool.query('DELETE FROM categories WHERE code = ? AND id != ?', [c.code, c.id]);
          await pool.query(
            `INSERT INTO categories (id, name, mainCategory, code, icon, depreciationRate, usefulLifeYears, description)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               name=VALUES(name),
               mainCategory=VALUES(mainCategory),
               code=VALUES(code),
               icon=VALUES(icon),
               depreciationRate=VALUES(depreciationRate),
               usefulLifeYears=VALUES(usefulLifeYears),
               description=VALUES(description)`,
            [c.id, c.name, c.mainCategory, c.code, c.icon || 'Box', c.depreciationRate || 10.0, c.usefulLifeYears || 5, c.description || '']
          );
        }
        console.log('[Seed] Categories synced.');
      }
    } catch (e) {
      console.warn('[Seed] Categories sync error:', e.message);
    }

    // 14. Purchase History
    try {
      if (initialPurchaseHistory && initialPurchaseHistory.length > 0) {
        console.log(`[Seed] Syncing ${initialPurchaseHistory.length} purchase history records into MySQL...`);
        for (const ph of initialPurchaseHistory) {
          await pool.query(
            `INSERT INTO purchase_history (
              id, assetId, assetName, vendorId, vendorName, categoryId, categoryName,
              subcategoryId, subcategoryName, itemType, purchaseDate, purchasePrice,
              quantity, totalAmount, invoiceNumber, invoiceDate, warrantyExpiry, notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
              assetId=VALUES(assetId),
              assetName=VALUES(assetName),
              vendorId=VALUES(vendorId),
              vendorName=VALUES(vendorName),
              categoryId=VALUES(categoryId),
              categoryName=VALUES(categoryName),
              subcategoryId=VALUES(subcategoryId),
              subcategoryName=VALUES(subcategoryName),
              itemType=VALUES(itemType),
              purchaseDate=VALUES(purchaseDate),
              purchasePrice=VALUES(purchasePrice),
              quantity=VALUES(quantity),
              totalAmount=VALUES(totalAmount),
              invoiceNumber=VALUES(invoiceNumber),
              invoiceDate=VALUES(invoiceDate),
              warrantyExpiry=VALUES(warrantyExpiry),
              notes=VALUES(notes)`,
            [
              ph.id,
              ph.assetId,
              ph.assetName,
              ph.vendorId || null,
              ph.vendorName,
              ph.categoryId || null,
              ph.categoryName,
              ph.subcategoryId || null,
              ph.subcategoryName,
              ph.itemType || ph.subcategoryName,
              ph.purchaseDate,
              ph.purchasePrice,
              ph.quantity || 1,
              ph.totalAmount || (ph.purchasePrice * (ph.quantity || 1)),
              ph.invoiceNumber || '',
              ph.invoiceDate || ph.purchaseDate,
              ph.warrantyExpiry || '',
              ph.notes || ''
            ]
          );
        }
        console.log('[Seed] Purchase history records synced.');
      }
    } catch (e) {
      console.warn('[Seed] Purchase history sync error:', e.message);
    }

    // 15. Furniture Admin Procurement & Servicing Module (only seed if empty)
    try {
      const [prCount] = await pool.query('SELECT COUNT(*) AS cnt FROM purchase_requests');
      if (prCount[0].cnt === 0) {
        console.log('[Seed] Seeding Furniture Admin procurement & servicing tables...');
        for (const pr of initialPurchaseRequests) {
          await pool.query(
            `INSERT IGNORE INTO purchase_requests (
              id, department, requested_by_id, requested_by_name, furniture_name, furniture_category,
              sub_category, quantity, specifications, reason, preferred_delivery_date, priority,
              supporting_documents, status, internal_remarks, recommended_quotation_id,
              assigned_furniture_admin_id, approved_by_id, approved_by_name, approval_date
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              pr.id, pr.department, pr.requested_by_id || null, pr.requested_by_name,
              pr.furniture_name, pr.furniture_category, pr.sub_category || null, pr.quantity,
              pr.specifications || '', pr.reason, pr.preferred_delivery_date || null, pr.priority || 'Medium',
              pr.supporting_documents || '[]', pr.status, pr.internal_remarks || null,
              pr.recommended_quotation_id || null, pr.assigned_furniture_admin_id || null,
              pr.approved_by_id || null, pr.approved_by_name || null, pr.approval_date || null
            ]
          );
        }

        for (const q of initialDealerQuotations) {
          await pool.query(
            `INSERT IGNORE INTO dealer_quotations (
              id, purchase_request_id, quotation_type, dealer_id, furniture_name, quantity,
              unit_price, total_price, gst_percent, gst_amount, transportation_charges, installation_charges,
              grand_total, warranty_period, estimated_delivery_date, delivery_duration_days,
              quotation_document, additional_remarks, status, recommended_by, recommended_at, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              q.id, q.purchase_request_id, q.quotation_type || 'purchase', q.dealer_id,
              q.furniture_name, q.quantity, q.unit_price, q.total_price, q.gst_percent, q.gst_amount,
              q.transportation_charges, q.installation_charges, q.grand_total, q.warranty_period || '',
              q.estimated_delivery_date || null, q.delivery_duration_days || null,
              q.quotation_document || '', q.additional_remarks || '', q.status,
              q.recommended_by || null, q.recommended_at || null, q.submitted_at || null
            ]
          );
        }

        for (const po of initialPurchaseOrders) {
          await pool.query(
            `INSERT IGNORE INTO purchase_orders (
              id, po_number, purchase_request_id, quotation_id, dealer_id, dealer_name, department,
              subtotal, gst_amount, transportation_charges, installation_charges, total_amount,
              order_date, expected_delivery_date, payment_status, delivery_status, status,
              delivery_notes, created_by_id, created_by_name, approved_by_id, approved_by_name, inventory_synced
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              po.id, po.po_number, po.purchase_request_id, po.quotation_id || null, po.dealer_id,
              po.dealer_name, po.department, po.subtotal, po.gst_amount, po.transportation_charges,
              po.installation_charges, po.total_amount, po.order_date, po.expected_delivery_date || null,
              po.payment_status, po.delivery_status, po.status, po.delivery_notes || '',
              po.created_by_id || null, po.created_by_name || '', po.approved_by_id || null,
              po.approved_by_name || '', po.inventory_synced ? 1 : 0
            ]
          );
        }

        for (const poi of initialPurchaseOrderItems) {
          await pool.query(
            `INSERT IGNORE INTO purchase_order_items (
              id, purchase_order_id, furniture_name, category, sub_category, specifications,
              quantity, delivered_quantity, unit_price, gst_percent, gst_amount, total_price,
              warranty_period, target_building, target_room
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              poi.id, poi.purchase_order_id, poi.furniture_name, poi.category, poi.sub_category,
              poi.specifications, poi.quantity, poi.delivered_quantity, poi.unit_price,
              poi.gst_percent, poi.gst_amount, poi.total_price, poi.warranty_period,
              poi.target_building, poi.target_room
            ]
          );
        }

        for (const sr of initialServiceRequests) {
          await pool.query(
            `INSERT IGNORE INTO service_requests (
              id, department, requested_by_id, requested_by_name, furniture_asset_id, furniture_name,
              furniture_location, issue_description, issue_images, priority, request_date, status,
              assigned_dealer_id, assigned_dealer_name, estimated_cost, actual_cost, technician_name,
              technician_phone, progress_notes, approved_by_id, approved_by_name, approval_date
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              sr.id, sr.department, sr.requested_by_id || null, sr.requested_by_name,
              sr.furniture_asset_id, sr.furniture_name, sr.furniture_location, sr.issue_description,
              sr.issue_images || '[]', sr.priority, sr.request_date, sr.status,
              sr.assigned_dealer_id || null, sr.assigned_dealer_name || null, sr.estimated_cost || 0,
              sr.actual_cost || 0, sr.technician_name || null, sr.technician_phone || null,
              sr.progress_notes || null, sr.approved_by_id || null, sr.approved_by_name || null,
              sr.approval_date || null
            ]
          );
        }

        for (const da of initialDealerAssignments) {
          await pool.query(
            `INSERT IGNORE INTO dealer_assignments (
              id, assignment_type, reference_id, dealer_id, dealer_name, assigned_by_id,
              assigned_by_name, status, due_date, communication_notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              da.id, da.assignment_type, da.reference_id, da.dealer_id, da.dealer_name,
              da.assigned_by_id || null, da.assigned_by_name || '', da.status, da.due_date || null,
              da.communication_notes || ''
            ]
          );
        }

        for (const ah of initialApprovalHistory) {
          await pool.query(
            `INSERT IGNORE INTO approval_history (
              id, entity_type, entity_id, related_request_id, submitted_by_id, submitted_by_name,
              estimated_amount, recommended_dealer_id, recommended_dealer_name, action,
              approved_by_id, approved_by_name, approval_date, approval_remarks
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              ah.id, ah.entity_type, ah.entity_id, ah.related_request_id || null,
              ah.submitted_by_id || null, ah.submitted_by_name || '', ah.estimated_amount || 0,
              ah.recommended_dealer_id || null, ah.recommended_dealer_name || '', ah.action,
              ah.approved_by_id || null, ah.approved_by_name || null, ah.approval_date || null,
              ah.approval_remarks || ''
            ]
          );
        }

        for (const rsh of initialRequestStatusHistory) {
          await pool.query(
            `INSERT IGNORE INTO request_status_history (
              id, request_type, request_id, previous_status, new_status,
              changed_by_id, changed_by_name, changed_by_role, remarks
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              rsh.id, rsh.request_type, rsh.request_id, rsh.previous_status || null,
              rsh.new_status, rsh.changed_by_id || null, rsh.changed_by_name || '',
              rsh.changed_by_role || '', rsh.remarks || ''
            ]
          );
        }

        for (const dc of initialDealerCommunications) {
          await pool.query(
            `INSERT IGNORE INTO dealer_communications (
              id, dealer_id, reference_type, reference_id, channel, subject, message,
              logged_by_id, logged_by_name
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              dc.id, dc.dealer_id, dc.reference_type || 'general', dc.reference_id || null,
              dc.channel || 'Portal', dc.subject, dc.message, dc.logged_by_id || null,
              dc.logged_by_name || ''
            ]
          );
        }
        console.log('[Seed] Furniture Admin procurement & servicing data seeded.');
      }
    } catch (e) {
      console.warn('[Seed] Furniture Admin data sync error:', e.message);
    }
  } catch (err) {
    console.error('Seeding error:', err.message);
  }
}
