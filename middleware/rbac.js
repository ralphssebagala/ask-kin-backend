
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const oracledb = require('oracledb');

// LIVE OWNERS - askkin.client@gmail.com is operational owner
// ralph@ask-kin.com reserved for website launch, kept as secondary owner
const OWNER_EMAILS = [
  'askkin.client@gmail.com',
  'ralph@ask-kin.com', // reserved - will be active after website creation
  ...(process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean)
].map(e=>e.toLowerCase()).filter((v,i,a)=>a.indexOf(v)===i);

function getToken(req) {
  return (req.headers.authorization || '').replace('Bearer ', '').trim();
}

// SECURITY FIX: Strict verify only. No fallback secrets, no unsigned decode.
// Old code tried: process.env.JWT_SECRET, 'askkin-secret-key-2024',
// 'askkin-jwt-secret', 'ask-kin-jwt-2024' — anyone knowing any one of those
// could forge any token. Worse, it then did jwt.decode() WITHOUT verify and
// allowed anyone whose decoded (unverified) email matched an owner email.
// That meant anyone could forge an owner token with no secret at all.
// Now: JWT_SECRET is required, one secret only, signature must verify.
// If JWT_SECRET is missing, fail closed (401).
function verifyStrict(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret) return null;
  try {
    return jwt.verify(token, secret);
  } catch (_) {
    return null;
  }
}

async function authenticate(req, res, next) {
  try {
    const token = getToken(req);
    if (!token) return res.status(401).json({ error: 'No token - please login' });
    const decoded = verifyStrict(token);
    if(!decoded) return res.status(401).json({ error: 'Invalid or expired token - JWT_SECRET mismatch? Check .env' });
    req.user = decoded;
    next();
  } catch (e) {
    console.log('[RBAC] authenticate failed:', e.message);
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireRole(allowedRoles = []) {
  return async (req, res, next) => {
    let conn;
    try {
      const token = getToken(req);
      if (!token) {
        console.log('[RBAC] No token for', req.method, req.path);
        return res.status(401).json({ error: 'No token' });
      }
      const decoded = verifyStrict(token);
      if(!decoded) {
        console.log('[RBAC] Token verify failed for', req.path, '- JWT_SECRET:', !!process.env.JWT_SECRET);
        return res.status(401).json({ error: 'Auth failed - JWT_SECRET mismatch or token expired', path: req.path });
      }
      req.user = decoded;

      const email = (decoded.email || '').toLowerCase();
      const role = (decoded.role || '').toLowerCase();

      // OWNER bypass - exact match only (secure) - PRESERVED
      // This is safe now because it only runs AFTER the token signature verified above.
      if (OWNER_EMAILS.includes(email) || email === 'askkin.client@gmail.com' || role === 'owner' || decoded.id === 'owner') {
        req.role = 'owner';
        req.delegateId = null;
        console.log('[RBAC] Owner bypass granted:', email, '->', req.path);
        return next();
      }

      // Check ASKKIN.DELEGATES table - PRESERVED
      conn = await db.getConnection();
      const result = await conn.execute(
        `SELECT ID, ROLE, IS_ACTIVE, EXPIRES_AT FROM ASKKIN.DELEGATES WHERE LOWER(EMAIL)=:email`,
        { email },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );

      if (result.rows.length === 0) {
        console.log('[RBAC] Not in DELEGATES:', email, '- checking USERS table fallback');
        // Fallback: check USERS table if user is delegate role there
        try {
          const uRes = await conn.execute(
            `SELECT ID, ROLE FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:email)`,
            { email },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
          );
          if (uRes.rows.length > 0) {
            const uRole = String(uRes.rows[0].ROLE || '').toLowerCase();
            console.log('[RBAC] Found in USERS with role', uRole, 'for', email);
            if (['delegate','owner','admin'].includes(uRole)) {
              req.role = uRole || 'delegate';
              req.delegateId = uRes.rows[0].ID;
              // Auto-create DELEGATES entry for future
              try {
                await conn.execute(
                  `INSERT INTO ASKKIN.DELEGATES (ID, EMAIL, ROLE, IS_ACTIVE, CREATED_AT) VALUES (:id, :email, :role, 1, SYSTIMESTAMP)`,
                  { id: uRes.rows[0].ID, email, role: uRole },
                  { autoCommit: true }
                );
                console.log('[RBAC] Auto-created DELEGATES entry for', email);
              } catch(_) {}
              return next();
            }
          }
        } catch(e) {
          console.log('[RBAC] USERS fallback failed', e.message);
        }
        // Final: if still not in DELEGATES, return helpful 403 with instructions
        console.log('[RBAC] Not in DELEGATES and not in USERS as delegate:', email);
        return res.status(403).json({ error: 'Not authorized - owner only', email, hint: 'Run: INSERT INTO ASKKIN.DELEGATES (ID, EMAIL, ROLE, IS_ACTIVE) VALUES (SYS_GUID(), \'' + email + '\', \'delegate\', 1)' });
      }

      const del = result.rows[0];
      if (Number(del.IS_ACTIVE) !== 1) {
        return res.status(403).json({ error: 'Delegate revoked - contact owner' });
      }
      if (del.EXPIRES_AT && new Date(del.EXPIRES_AT) < new Date()) {
        return res.status(403).json({ error: 'Delegate expired' });
      }

      const userRole = (del.ROLE || '').toLowerCase();
      req.role = userRole;
      req.delegateId = del.ID;

      if (allowedRoles.length > 0 && !allowedRoles.includes(userRole)) {
        return res.status(403).json({ error: `Role ${userRole} not allowed`, required: allowedRoles });
      }

      next();
    } catch (e) {
      console.log('[RBAC] requireRole error:', e.message, 'for', req.path);
      return res.status(401).json({ error: 'Auth failed: ' + e.message });
    } finally {
      if (conn) try { await conn.close(); } catch (_) {}
    }
  };
}

const ownerOnly = requireRole(['owner']);
const delegateOrOwner = requireRole(['owner', 'delegate']);
const anyRole = requireRole(['owner', 'delegate', 'viewer']);

module.exports = { authenticate, requireRole, ownerOnly, delegateOrOwner, anyRole, OWNER_EMAILS };

