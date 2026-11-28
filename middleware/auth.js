
const jwt = require('jsonwebtoken');

// SECURITY FIX: No fallback secret. JWT_SECRET is required.
// Old code: jwt.verify(token, process.env.JWT_SECRET || 'secret')
// Anyone who knew the fallback 'secret' could forge any token.
// If JWT_SECRET is missing, fail closed instead of accepting forged tokens.
function getSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('Missing JWT_SECRET in .env');
  return s;
}

module.exports = function (req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ status: 'error', message: 'Access denied. No token provided.' });
    }

    try {
        const decoded = jwt.verify(token, getSecret());
        req.user = decoded;
        next();
    } catch (err) {
        return res.status(403).json({ status: 'error', message: 'Invalid or expired token.' });
    }
};

