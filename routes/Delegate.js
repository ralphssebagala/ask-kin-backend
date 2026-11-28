const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
const { anyRole } = require('../middleware/rbac');
oracledb.fetchAsString = [ oracledb.CLOB ];

// FIX KYC: same rule as admin - KYC = pending AND (all 3 docs OR pending/queried campaign)
// Account-only users go to /interested, NOT KYC.
// FIX CLOB: Docs are CLOBs - NEVER TRIM / compare them in SQL (ORA-00932). Filter in JS.

async function close(conn){ if(conn) try{ await conn.close(); }catch(_){} }
function toPlain(rows){
  if(!rows) return [];
  return rows.map(r=>{
    const o={};
    for(const k in r){
      let v=r[k];
      if(v==null){ o[k]=v; continue; }
      if(typeof v==='object'){
        const tn=v.constructor?v.constructor.name:'';
        if(tn==='Lob'){ try{ o[k]=v.toString(); }catch(_){ o[k]=null; } continue; }
        if(v instanceof Date){ o[k]=v.toISOString(); continue; }
      }
      o[k]=v;
    }
    return o;
  });
}
function hasDoc(v){ return v != null && String(v).trim() !== ''; }
function isKycReadyJS(u, pendingCreatorIds){
  const hasAll = hasDoc(u.ID_DOC_PATH) && hasDoc(u.SELFIE_PATH) && hasDoc(u.LC_LETTER_PATH);
  const hasPendingCamp = pendingCreatorIds && pendingCreatorIds.has(String(u.ID));
  return hasAll || hasPendingCamp;
}
async function getPendingCreatorIds(conn){
  try{
    const r = await conn.execute(`SELECT CREATOR_ID FROM ASKKIN.CAMPAIGNS WHERE LOWER(TRIM(STATUS)) IN ('pending','queried') AND NVL(STATUS,'') <> 'deleted'`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
    return new Set(toPlain(r.rows).map(x => String(x.CREATOR_ID)));
  }catch(_){ return new Set(); }
}
async function getLiveCreatorIds(conn){
  try{
    const r = await conn.execute(`SELECT CREATOR_ID FROM ASKKIN.CAMPAIGNS WHERE LOWER(TRIM(STATUS)) IN ('live','approved') AND NVL(STATUS,'') <> 'deleted'`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
    return new Set(toPlain(r.rows).map(x => String(x.CREATOR_ID)));
  }catch(_){ return new Set(); }
}
async function getPendingUsers(conn){
  const r = await conn.execute(`SELECT ID, FULL_NAME, EMAIL, PHONE, ID_TYPE, ID_NUMBER, MOBILE_MONEY_NAME, MOBILE_MONEY_NUMBER, PROVIDER, KYC_STATUS, ID_DOC_PATH, SELFIE_PATH, LC_LETTER_PATH, LC_LETTER_NAME, CREATED_AT FROM ASKKIN.USERS WHERE KYC_STATUS='pending' ORDER BY CREATED_AT DESC`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
  return toPlain(r.rows);
}
function interestedStage(u, camps){
  if(camps && camps.length > 0) return 'Campaign started';
  if(hasDoc(u.ID_DOC_PATH) || hasDoc(u.SELFIE_PATH) || hasDoc(u.LC_LETTER_PATH)) return 'KYC started';
  return 'Account only';
}
function daysIdle(u){
  if(!u.CREATED_AT) return 0;
  return Math.max(0, Math.floor((new Date() - new Date(u.CREATED_AT)) / 86400000));
}

// HEALTH REMOVED - handled by public routes/health.js - fixes 401

// GET /api/delegate/delegates - list active delegates
router.get('/delegates', anyRole, async (req,res)=>{
  let conn;
  try{
    conn=await db.getConnection();
    const r=await conn.execute(
      `SELECT ID, FULL_NAME, EMAIL, STATUS, IS_ACTIVE FROM ASKKIN.DELEGATES WHERE IS_ACTIVE=1 FETCH FIRST 100 ROWS ONLY`,
      {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}
    );
    res.json({ delegates: toPlain(r.rows) });
  }catch(e){
    console.error('delegate delegates', e.message);
    res.json({ delegates:[] });
  }finally{ if(conn) await close(conn); }
});

// GET /api/delegate/cards - dashboard counts
router.get('/cards', anyRole, async (req,res)=>{
  let conn;
  try{
    conn=await db.getConnection();
    const pendUsers = await getPendingUsers(conn);
    const pendIds = await getPendingCreatorIds(conn);
    const liveIds = await getLiveCreatorIds(conn);
    const kycCount = pendUsers.filter(u => isKycReadyJS(u, pendIds)).length;
    const interestedCount = pendUsers.filter(u => !isKycReadyJS(u, pendIds) && !liveIds.has(String(u.ID))).length;
    const camp=await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.CAMPAIGNS WHERE LOWER(TRIM(STATUS))='live' AND NVL(STATUS,'') != 'deleted'`, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    // (c) FIX: count SUCCESS only. Old code counted EVERY row incl. PENDING dry-runs / failed attempts.
    // Proof 21-Nov: PENDING 3 (25,000) + SUCCESS 2 (15,000) = 5 counted, should have been 2.
    // 22-Nov: SUCCESS 2. So old Week = 5 + 2 = 7, correct SUCCESS-only Week = 2 + 2 = 4.
    // Today was right today (2) only by coincidence — no PENDINGs today.
    // Also: Week window is now last 7 CALENDAR days (TRUNC), not SYSDATE-7 (168h ago), so it lines up with Today.
    const donToday=await conn.execute(`SELECT COUNT(*) CNT, NVL(SUM(AMOUNT),0) SUM_AMT FROM ASKKIN.DONATIONS WHERE TRUNC(CREATED_AT)=TRUNC(SYSDATE) AND STATUS IN ('SUCCESS','COMPLETED')`, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    const donWeek=await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.DONATIONS WHERE TRUNC(CREATED_AT) >= TRUNC(SYSDATE)-6 AND STATUS IN ('SUCCESS','COMPLETED')`, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    res.json({
      donationsToday: Number(donToday.rows[0].CNT||0),
      donationsTodayValue: `UGX ${Number(donToday.rows[0].SUM_AMT||0).toLocaleString()}`,
      donationsWeek: Number(donWeek.rows[0].CNT||0),
      kycPending: Number(kycCount||0),
      interestedPending: Number(interestedCount||0),
      campaignsCount: Number(camp.rows[0].CNT||0)
    });
  }catch(e){
    console.error('delegate cards', e.message);
    res.status(500).json({ error:e.message });
  }finally{ if(conn) await close(conn); }
});

// GET /api/delegate/kyc/pending - KYC only
router.get('/kyc/pending', anyRole, async (req,res)=>{
  let conn;
  try{
    conn=await db.getConnection();
    const all = await getPendingUsers(conn);
    const pendIds = await getPendingCreatorIds(conn);
    const filtered = all.filter(u => isKycReadyJS(u, pendIds));
    res.json({ pending: filtered, kyc: filtered });
  }catch(e){
    console.error('delegate kyc/pending', e.message);
    res.status(500).json({ error:e.message });
  }finally{ if(conn) await close(conn); }
});

// GET /api/delegate/interested - Interested / follow-ups
router.get('/interested', anyRole, async (req,res)=>{
  let conn;
  try{
    conn=await db.getConnection();
    const all = await getPendingUsers(conn);
    const pendIds = await getPendingCreatorIds(conn);
    const liveIds = await getLiveCreatorIds(conn);
    let users = all.filter(u => !isKycReadyJS(u, pendIds) && !liveIds.has(String(u.ID)));
    for(let u of users){
      let camps=[];
      try{
        const cr=await conn.execute(`SELECT ID, TITLE, STATUS, CREATED_AT FROM ASKKIN.CAMPAIGNS WHERE CREATOR_ID=:id AND NVL(STATUS,'') != 'deleted' ORDER BY CREATED_AT DESC`, {id:u.ID}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
        camps=toPlain(cr.rows);
      }catch(_){ camps=[]; }
      u.CAMPAIGNS=camps;
      u.STAGE=interestedStage(u, camps);
      u.DAYS_IDLE=daysIdle(u);
      u.DOCS_UPLOADED=[u.ID_DOC_PATH, u.SELFIE_PATH, u.LC_LETTER_PATH].filter(hasDoc).length;
    }
    res.json({ interested: users, pending: users });
  }catch(e){
    console.error('delegate interested', e.message);
    res.status(500).json({ error:e.message });
  }finally{ if(conn) await close(conn); }
});

// GET /api/delegate/kyc/with-campaigns - KYC + campaign photo + payout + duration + story
router.get('/kyc/with-campaigns', anyRole, async (req,res)=>{
  let conn;
  try{
    conn=await db.getConnection();
    let all = await getPendingUsers(conn);
    const pendIds = await getPendingCreatorIds(conn);
    let users = all.filter(u => isKycReadyJS(u, pendIds));
    for(let u of users){
      try{
        const cr=await conn.execute(
          `SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, IMAGE, PAYOUT_METHOD, PAYOUT_PROVIDER, PAYOUT_MOMO_NUMBER, PAYOUT_NAME, BANK_NAME, BANK_ACCOUNT_NUMBER, BANK_ACCOUNT_NAME, IS_FEATURED, FEATURED, CREATED_AT, CREATOR_ID, DURATION_DAYS, IS_ONGOING, TOWN_CITY FROM ASKKIN.CAMPAIGNS WHERE CREATOR_ID=:id AND NVL(STATUS,'') != 'deleted' ORDER BY CREATED_AT DESC`,
          {id:u.ID},
          {outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { IMAGE: { type: oracledb.STRING }, DESCRIPTION: { type: oracledb.STRING } } }
        );
        let camps=toPlain(cr.rows);
        camps=camps.map(c=>Object.assign({},c,{
          PAYOUT_MOMO_NUMBER_FALLBACK:c.PAYOUT_MOMO_NUMBER||u.MOBILE_MONEY_NUMBER||u.PHONE||'N/A',
          PAYOUT_NAME_FALLBACK:c.PAYOUT_NAME||c.BANK_ACCOUNT_NAME||u.MOBILE_MONEY_NAME||u.FULL_NAME||'N/A',
          OWNER_NAME:u.FULL_NAME,
          DURATION_DAYS_RESOLVED:c.DURATION_DAYS||60,
          STORY_RESOLVED:c.DESCRIPTION||'No story',
          TOWN_CITY_RESOLVED:c.TOWN_CITY||''
        }));
        u.CAMPAIGNS=camps;
      }catch(e){
        u.CAMPAIGNS=[];
      }
    }
    res.json({ kyc: users, pending: users });
  }catch(e){
    console.error('delegate kyc/with-campaigns', e.message);
    res.status(500).json({ error:e.message });
  }finally{ if(conn) await close(conn); }
});

// GET /api/delegate/campaigns/:status - EXACT MATCH - fixes SUSPENDED (16) -> (0)
router.get('/campaigns/:status', anyRole, async (req,res)=>{
  let conn;
  try{
    conn=await db.getConnection();
    const raw=(req.params.status||'').toLowerCase().trim();
    let where='';
    if(raw==='pending') where="LOWER(TRIM(STATUS))='pending'";
    else if(raw==='live') where="(LOWER(TRIM(STATUS))='live' OR LOWER(TRIM(STATUS))='approved')";
    else if(raw==='paused') where="LOWER(TRIM(STATUS))='paused'";
    else if(raw==='suspended') where="LOWER(TRIM(STATUS))='suspended'";
    else if(raw==='expired') where="LOWER(TRIM(STATUS))='expired'";
    else if(raw==='queried') where="LOWER(TRIM(STATUS))='queried'";
    else where="LOWER(TRIM(STATUS))=:s";
    where+=` AND NVL(STATUS,'') != 'deleted'`;
    const params=(['pending','live','paused','suspended','expired','queried'].includes(raw))?{}:{s:raw};
    const r=await conn.execute(
      `SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, IMAGE, PAYOUT_METHOD, PAYOUT_PROVIDER, PAYOUT_MOMO_NUMBER, PAYOUT_NAME, BANK_NAME, BANK_ACCOUNT_NUMBER, BANK_ACCOUNT_NAME, IS_FEATURED, FEATURED, CREATED_AT, CREATOR_ID, DURATION_DAYS, IS_ONGOING, TOWN_CITY FROM ASKKIN.CAMPAIGNS WHERE ${where} ORDER BY CREATED_AT DESC FETCH FIRST 100 ROWS ONLY`,
      params,
      { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { IMAGE: { type: oracledb.STRING }, DESCRIPTION: { type: oracledb.STRING } } }
    );
    let campaigns=toPlain(r.rows).map(c=>Object.assign({},c,{
      DURATION_DAYS_RESOLVED:c.DURATION_DAYS||60,
      STORY_RESOLVED:c.DESCRIPTION||'No story',
      TOWN_CITY_RESOLVED:c.TOWN_CITY||'',
      PAYOUT_MOMO_NUMBER_FALLBACK:c.PAYOUT_MOMO_NUMBER||'N/A'
    }));
    res.json({ campaigns });
  }catch(e){
    console.error('delegate campaigns', e.message);
    res.status(500).json({ error:e.message, campaigns:[] });
  }finally{ if(conn) await close(conn); }
});

// POST /api/delegate/kyc/:id/:action - approve / reject / query
router.post('/kyc/:id/:action', anyRole, async (req,res)=>{
  let conn;
  try{
    const id=req.params.id;
    const action=req.params.action;
    conn=await db.getConnection();
    let ns='pending';
    if(action==='approve') ns='approved';
    else if(action==='reject') ns='rejected';
    else if(action==='query') ns='queried';
    await conn.execute(`UPDATE ASKKIN.USERS SET KYC_STATUS=:s WHERE ID=:id`, {s:ns, id}, {autoCommit:true});
    if(ns==='approved'){
      try{
        await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS='live' WHERE CREATOR_ID=:id AND LOWER(TRIM(STATUS))='pending'`, {id}, {autoCommit:true});
      }catch(_){}
    }
    res.json({ status:'success', message:`KYC ${action} - ${ns}` });
  }catch(e){
    console.error('delegate kyc action', e.message);
    res.status(500).json({ error:e.message });
  }finally{ if(conn) await close(conn); }
});

// POST /api/delegate/campaigns/:id/:action - pause / suspend / resume / feature / approve / query
router.post('/campaigns/:id/:action', anyRole, async (req,res)=>{
  let conn;
  try{
    const id=req.params.id;
    const act=req.params.action;
    conn=await db.getConnection();
    if(act==='feature'){
      await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET IS_FEATURED=1 WHERE ID=:id`, {id}, {autoCommit:true});
      return res.json({ status:'success', message:'Featured' });
    }
    let ns='live';
    if(act==='approve') ns='live';
    else if(act==='suspend') ns='suspended';
    else if(act==='pause') ns='paused';
    else if(act==='resume') ns='live';
    else if(act==='query') ns='queried';
    else if(act==='reject') ns='rejected';
    await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS=:s WHERE ID=:id`, {s:ns, id}, {autoCommit:true});
    res.json({ status:'success', message:`Campaign ${act} - ${ns}` });
  }catch(e){
    console.error('delegate campaigns action', e.message);
    res.status(500).json({ error:e.message });
  }finally{ if(conn) await close(conn); }
});

module.exports=router;