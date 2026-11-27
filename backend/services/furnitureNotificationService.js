import { getPool } from '../db.js';
import { sendReportEmail, isEmailConfigured } from './emailService.js';

export function makeId(prefix) {
  return `${prefix}-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
}

export async function generateSequentialId(table, prefix, conn = null) {
  const db = conn || getPool();
  const year = new Date().getFullYear();
  const [rows] = await db.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
  let seq = (rows[0]?.cnt || 0) + 1;
  let candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;

  // Ensure uniqueness even if rows were deleted
  for (let attempt = 0; attempt < 15; attempt++) {
    const [exists] = await db.query(`SELECT id FROM \`${table}\` WHERE id = ? LIMIT 1`, [candidate]);
    if (exists.length === 0) return candidate;
    seq += 1;
    candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
  }
  return `${prefix}-${year}-${Date.now().toString().slice(-5)}`;
}

export async function recordStatusHistory({
  requestType,
  requestId,
  previousStatus = null,
  newStatus,
  user,
  remarks = '',
  connection = null,
}) {
  const db = connection || getPool();
  const id = makeId('RSH');
  await db.query(
    `INSERT INTO request_status_history (
      id, request_type, request_id, previous_status, new_status,
      changed_by_id, changed_by_name, changed_by_role, remarks
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      requestType,
      requestId,
      previousStatus,
      newStatus,
      user?.id || null,
      user?.name || 'System',
      user?.role || 'system',
      remarks || '',
    ]
  );
  return id;
}

export async function logFurnitureAudit({
  user,
  action,
  entity,
  entityId,
  details,
  connection = null,
}) {
  try {
    const db = connection || getPool();
    await db.query(
      `INSERT INTO audit_logs (id, userId, userName, userRole, action, entity, entityId, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        makeId('AUD'),
        user?.id || null,
        user?.name || 'System',
        user?.role || 'system',
        action,
        entity,
        entityId || '',
        details || '',
      ]
    );
  } catch (err) {
    console.warn('[FurnitureAudit] Non-blocking audit log warning:', err.message);
  }
}

/**
 * Targeted notification dispatcher for Furniture Admin workflows.
 * Sends in-app notifications ONLY to relevant users/roles and optionally emails if SMTP configured.
 */
export async function notifyFurnitureWorkflow({
  title,
  message,
  type = 'furniture',
  link = '/furniture-admin/dashboard',
  department = null,
  recipientRoles = [],
  recipientVendorIds = [],
  recipientUserIds = [],
  excludeUserId = null,
  assetId = null,
  connection = null,
}) {
  try {
    const db = connection || getPool();
    const targets = new Map();

    // 1. Resolve users by role
    if (recipientRoles.length > 0) {
      for (const role of recipientRoles) {
        if (role === 'deptadmin' && department) {
          const [rows] = await db.query(
            `SELECT id, name, role, department, email FROM users WHERE role = 'deptadmin' AND department = ?`,
            [department]
          );
          rows.forEach((u) => targets.set(u.id, u));
        } else {
          const [rows] = await db.query(
            `SELECT id, name, role, department, email FROM users WHERE role = ?`,
            [role]
          );
          rows.forEach((u) => targets.set(u.id, u));
        }
      }
    }

    // 2. Resolve dealer users by vendor_id
    if (recipientVendorIds.length > 0) {
      const placeholders = recipientVendorIds.map(() => '?').join(', ');
      const [rows] = await db.query(
        `SELECT id, name, role, department, email FROM users WHERE role = 'dealer' AND vendor_id IN (${placeholders})`,
        recipientVendorIds
      );
      rows.forEach((u) => targets.set(u.id, u));
    }

    // 3. Resolve direct user IDs
    if (recipientUserIds.length > 0) {
      const placeholders = recipientUserIds.map(() => '?').join(', ');
      const [rows] = await db.query(
        `SELECT id, name, role, department, email FROM users WHERE id IN (${placeholders})`,
        recipientUserIds
      );
      rows.forEach((u) => targets.set(u.id, u));
    }

    const recipients = Array.from(targets.values()).filter((u) => !excludeUserId || u.id !== excludeUserId);

    for (const u of recipients) {
      const notifId = makeId('NOTIF');
      await db.query(
        `INSERT INTO notifications (
          id, title, message, time, \`read\`, department, recipient_user_id, recipient_role,
          notification_channel, asset_id, direction, status, type, link
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'in-app', ?, 'furniture_workflow', 'created', ?, ?)`,
        [
          notifId,
          title,
          message,
          'Just now',
          u.role === 'deptadmin' ? u.department : (department || u.department || null),
          u.id,
          u.role,
          assetId,
          type,
          u.role === 'dealer' ? '/dealer/portal' : link,
        ]
      );

      // Non-blocking email dispatch if SMTP configured
      if (isEmailConfigured() && u.email && u.email.includes('@')) {
        sendReportEmail({
          to: u.email,
          subject: `[AssetMS] ${title}`,
          message: `Hello ${u.name},\n\n${message}\n\nOpen AssetMS to review details.\n`,
        }).catch(() => {});
      }
    }

    return recipients.length;
  } catch (err) {
    console.warn('[FurnitureNotification] Non-blocking notification error:', err.message);
    return 0;
  }
}
