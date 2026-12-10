
// backend: routes/supporters.js — save in backend/routes/ as supporters.js
// GET /api/supporters/top — ROLLING 31 days, not calendar month.
// A donor who gives at 11:58pm on Nov 30 must not vanish at 00:01 on Dec 1.
// Window = now - 31 days -> now. Label = month of (now - 1 day), so Dec 1 labels 'November 2026'
// (window start is Oct 31, but 30 of 31 days are November — labelling it October was wrong).
// If no SUCCESS donations in last 31 days, lists are empty and frontend shows nothing — by design.
// Returns ONLY bands/counts/badges — never exact amounts, never phone/email.
const express = require('express');
const oracledb = require('oracledb');
const db = require('../config/db'); // SAME helper as routes/donations.js
const { buildSupporters } = require('../utils/supporters-logic');
const router = express.Router();

async function getConnection(){
  // config/db in this backend exports either { getConnection } or a pool-like object.
  if (db && typeof db.getConnection === 'function') return await db.getConnection();
  if (typeof db === 'function') return await db();
  return oracledb.getConnection();
}

router.get('/top', async (req, res) => {
  // Rolling window — ignore ?month, it was calendar-month and is now retired.
  const endDate = new Date();
  const startDate = new Date(endDate.getTime() - 31 * 24 * 60 * 60 * 1000);
  let conn;
  try {
    conn = await getConnection();
    // FIX 2026-11-30: binds were :start / :end — :end is reserved in Oracle (ORA-01745).
    // Renamed to :startDate / :endDate. Nothing else changed.
    let rows = [];
    try {
      const r = await conn.execute(
        `SELECT DONOR_NAME AS "name", DONOR_PHONE AS "phone", DONOR_EMAIL AS "email", AMOUNT AS "amount",
                CAMPAIGN_ID AS "campaignId", SHOW_NAME AS "showName", CREATED_AT AS "createdAt"
         FROM ASKKIN.DONATIONS
         WHERE STATUS IN ('SUCCESS','COMPLETED') AND CREATED_AT >= :startDate AND CREATED_AT < :endDate`,
        { startDate, endDate }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      rows = r.rows || [];
    } catch (e) {
      if (!/SHOW_NAME|ORA-00904/.test(String(e.message || e))) throw e;
      // Pre-migration fallback: everyone Anonymous
      const r = await conn.execute(
        `SELECT DONOR_NAME AS "name", DONOR_PHONE AS "phone", DONOR_EMAIL AS "email", AMOUNT AS "amount",
                CAMPAIGN_ID AS "campaignId", 0 AS "showName", CREATED_AT AS "createdAt"
         FROM ASKKIN.DONATIONS
         WHERE STATUS IN ('SUCCESS','COMPLETED') AND CREATED_AT >= :startDate AND CREATED_AT < :endDate`,
        { startDate, endDate }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      rows = r.rows || [];
    }
    // FIX: label = month of (endDate - 1 day). Dec 1 -> Nov 30 -> 'November 2026'. Jan 1 -> Dec 31 -> 'December 2026'.
    const labelDate = new Date(endDate.getTime() - 24 * 60 * 60 * 1000);
    const monthLabel = labelDate.toLocaleString('en-GB', { month:'long', year:'numeric', timeZone:'UTC' });
    const out = buildSupporters(rows, monthLabel);
    out.period = 'Last 31 days';
    out.windowStart = startDate.toISOString();
    out.windowEnd = endDate.toISOString();
    res.json(out);
  } catch (e) { console.error('[supporters/top]', e); res.status(500).json({ error:'Failed to load supporters' }); }
  finally { if (conn) { try { await conn.close(); } catch {} } }
});
module.exports = router;

