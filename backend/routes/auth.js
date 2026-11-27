import { Router } from 'express';
import { getPool } from '../db.js';
import { normalizeRole, resolveRequestUser, signToken } from '../middleware/auth.js';

const router = Router();

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }

    const pool = getPool();
    const [rows] = await pool.query(
      `SELECT id, username, password, name, role, department, email, phone, vendor_id
       FROM users
       WHERE LOWER(username) = LOWER(?)
       LIMIT 1`,
      [String(username).trim()]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    const userRow = rows[0];
    if (String(userRow.password) !== String(password)) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    let vendorName = null;
    if (userRow.vendor_id) {
      const [vRows] = await pool.query('SELECT name FROM vendors WHERE id = ? LIMIT 1', [userRow.vendor_id]);
      if (vRows.length > 0) vendorName = vRows[0].name;
    }

    const safeUser = {
      id: userRow.id,
      username: userRow.username,
      name: userRow.name,
      role: normalizeRole(userRow.role),
      department: userRow.department || (normalizeRole(userRow.role) === 'dealer' ? 'External Dealer' : 'Admin Block'),
      email: userRow.email || '',
      phone: userRow.phone || '',
      vendor_id: userRow.vendor_id || null,
      vendorName,
      avatar: (userRow.name || userRow.username)
        .split(' ')
        .filter(Boolean)
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2),
    };

    const token = signToken(safeUser);
    res.json({ user: safeUser, token });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/auth/me
router.get('/me', async (req, res) => {
  try {
    const user = await resolveRequestUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    res.json({ user });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
