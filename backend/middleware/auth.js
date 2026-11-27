import crypto from 'crypto';
import { getPool } from '../db.js';

const AUTH_SECRET = process.env.AUTH_SECRET || 'assetms-furniture-rbac-secret-2026';

export function normalizeRole(role) {
  if (!role) return '';
  const clean = String(role).toLowerCase().replace(/[\s_-]/g, '');
  if (clean === 'superadmin' || clean === 'superadministrator') return 'superadmin';
  if (clean === 'furnitureadmin') return 'furniture_admin';
  if (clean === 'deptadmin' || clean === 'departmentadmin') return 'deptadmin';
  if (clean === 'auditor') return 'auditor';
  if (clean === 'dealer' || clean === 'vendor') return 'dealer';
  if (clean === 'faculty') return 'faculty';
  return clean;
}

export function signToken(user) {
  const payload = {
    id: user.id,
    username: user.username,
    role: normalizeRole(user.role),
    iat: Date.now(),
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000, // 7 days
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  try {
    const [encoded, sig] = token.split('.');
    const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function resolveRequestUser(req) {
  if (req.authUser) return req.authUser;

  let candidateId = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const decoded = verifyToken(authHeader.slice(7).trim());
    if (decoded && (decoded.id || decoded.username)) {
      candidateId = decoded.id || decoded.username;
    }
  }

  if (!candidateId && req.headers['x-user-id']) {
    candidateId = String(req.headers['x-user-id']).trim();
  }

  if (!candidateId) return null;

  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT id, username, name, role, department, email, phone, vendor_id
     FROM users
     WHERE id = ? OR username = ?
     LIMIT 1`,
    [candidateId, candidateId]
  );

  if (rows.length === 0) return null;

  const user = {
    ...rows[0],
    role: normalizeRole(rows[0].role),
  };
  req.authUser = user;
  return user;
}

export async function requireAuth(req, res, next) {
  try {
    const user = await resolveRequestUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: 'Authentication check failed: ' + err.message });
  }
}

export function requireRole(...allowedRoles) {
  const normalizedAllowed = allowedRoles.map(normalizeRole);
  return async (req, res, next) => {
    try {
      const user = await resolveRequestUser(req);
      if (!user) {
        return res.status(401).json({ error: 'Authentication required. Please sign in.' });
      }
      if (!normalizedAllowed.includes(user.role)) {
        return res.status(403).json({
          error: `Forbidden: Role '${user.role}' is not permitted to perform this action.`,
        });
      }
      next();
    } catch (err) {
      res.status(500).json({ error: 'Authorization check failed: ' + err.message });
    }
  };
}
