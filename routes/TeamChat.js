
// routes/teamChat.js - FINAL V2 - DELEGATES uses NAME (not FULL_NAME), login returns {name,email} lowercase - JWT over body + FULL_NAME lookup + generic Delegate fix

const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
const { anyRole } = require('../middleware/rbac');

async function close(conn){ if(conn) try{ await conn.close(); }catch(_){} }
function toHex(id){ try{ if(!id) return Math.random().toString(36).slice(2); return Buffer.from(id).toString('hex'); }catch{ return String(id); } }

// FIXED: Prioritize DELEGATES table by senderName/email, fix Evelyn sending as Admin

router.post('/messages', anyRole, async (req, res) => {
  let conn;
  try {
    const { message, senderName, senderEmail } = req.body || {};
    if(!message || !message.trim()) return res.status(400).json({error:'Empty'});
    conn = await db.getConnection();
    
    // REVIEWED FIX: Trust JWT (req.user) over body. Frontend used to send stale Evelyn
    // senderName even on /admin. JWT is the token actually used - it cannot be stale.
    const jwtEmail = (req.user?.email || req.user?.EMAIL || req.user?.userEmail || '').toLowerCase().trim();
    const jwtRole = String(req.user?.role || req.user?.ROLE || '').toLowerCase();
    const jwtName = (req.user?.name || req.user?.FULL_NAME || req.user?.NAME || '').trim();
    let email = jwtEmail || (senderEmail || 'unknown@ask-kin.com').toLowerCase().trim();
    let displayName = jwtName || (senderName || '').trim();
    
    // If no displayName, try to get from DELEGATES
    if(!displayName){
      displayName = email.split('@')[0];
    }
    
    let role = 'delegate';
    const ownerEmails = ['askkin.client@gmail.com', 'askkin.owner@gmail.com', 'owner@ask-kin.com'];
    
    // Check if this is truly owner - check DELEGATES table first to avoid misclassifying Evelyn
    let isDelegate = false;
    try{
      const d = await conn.execute(
        `SELECT NAME, EMAIL FROM ASKKIN.DELEGATES WHERE LOWER(EMAIL)=:e OR LOWER(FULL_NAME)=LOWER(:n)`,
        {e: email, n: displayName},
        {outFormat: oracledb.OUT_FORMAT_OBJECT}
      );
      if(d.rows.length>0){
        isDelegate = true;
        displayName = d.rows[0].NAME; // Use real delegate name: Evelyn Amony, Juma Kityo, etc
        email = (d.rows[0].EMAIL || email).toLowerCase();
      }
    }catch(_){}
    
    // JWT says owner -> owner, even if body said delegate (stale frontend). Fixes Happy Friday bug.
    if (jwtRole === 'owner' || jwtRole === 'admin') { isDelegate = false; }
    // If name is generic / empty ('Delegate'), look up DELEGATES by JWT email alone.
    // Fixes 'Hello Ralph' showing as generic Delegate instead of Evelyn Amony.
    if ((!displayName || displayName === 'Delegate') && jwtEmail) {
      try{
        const dj = await conn.execute(`SELECT NAME, EMAIL FROM ASKKIN.DELEGATES WHERE LOWER(EMAIL)=LOWER(:e)`, { e: jwtEmail }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        if (dj.rows.length > 0) { displayName = dj.rows[0].NAME; email = String(dj.rows[0].EMAIL || email).toLowerCase(); isDelegate = true; }
      }catch(_){}
    }
    // Only mark as owner if NOT a delegate and email matches owner list
    if(!isDelegate && (ownerEmails.includes(email) || email === 'askkin.client@gmail.com')){
      displayName = 'Admin (Owner)';
      role = 'owner';
    }
    
    await conn.execute(
      `INSERT INTO ASKKIN.TEAM_MESSAGES (ID, SENDER_NAME, SENDER_EMAIL, MESSAGE, CREATED_AT) VALUES (SYS_GUID(), :name, :email, :msg, SYSTIMESTAMP)`,
      { name: displayName, email: email, msg: message.trim().substring(0,2000) },
      { autoCommit: true }
    );
    res.json({ status: 'success', name: displayName, role, email });
  } catch(e){
    console.error('TEAM POST Error', e.message);
    res.status(500).json({error:e.message});
  } finally { await close(conn); }
});

router.get('/messages', anyRole, async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    const r = await conn.execute(
      `SELECT ID, SENDER_NAME, SENDER_EMAIL, MESSAGE, CREATED_AT FROM ASKKIN.TEAM_MESSAGES ORDER BY CREATED_AT DESC FETCH FIRST 100 ROWS ONLY`,
      {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const messages = [];
    for(const row of r.rows){
      let realName = row.SENDER_NAME || 'Unknown';
      let role = 'delegate';
      const email = (row.SENDER_EMAIL||'').toLowerCase();
      const ownerEmails = ['askkin.client@gmail.com', 'askkin.owner@gmail.com', 'owner@ask-kin.com'];
      
      // Check if sender is in DELEGATES table - if yes, keep delegate name
      let isDelegate = false;
      try{
        const d = await conn.execute(`SELECT NAME FROM ASKKIN.DELEGATES WHERE LOWER(EMAIL)=:e OR LOWER(FULL_NAME)=LOWER(:n)`, {e: email, n: realName}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
        if(d.rows.length>0){
          isDelegate = true;
          realName = d.rows[0].NAME;
        }
      }catch(_){}
      
      if(!isDelegate && ownerEmails.includes(email)){
        realName = 'Admin (Owner)';
        role = 'owner';
      }
      
      messages.push({
        id: toHex(row.ID),
        name: realName,
        email: row.SENDER_EMAIL,
        role: role,
        message: row.MESSAGE,
        time: row.CREATED_AT,
        senderName: realName
      });
    }
    messages.reverse();
    res.json({ status: 'success', messages });
  } catch(e){
    console.error('TEAM CHAT GET Error:', e.message);
    res.json({ status: 'success', messages: [], error: e.message });
  } finally { await close(conn); }
});

module.exports = router;


