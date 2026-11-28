// routes/admin.js - FULL CLEAN - Universal (Admin = Delegate logic, admin endpoints)
// FIX EXPIRED: Live excludes date-expired, Expired includes date-expired.
//  A campaign is date-expired if NOT ongoing AND CREATED_AT + DURATION_DAYS < SYSDATE.
//  STATUS is never auto-updated - expiry is computed on read so Paused/Suspended stay intact.
// FIX KYC: KYC = pending AND (all 3 docs OR a pending/queried campaign).
//  Account-only users (e.g. Frank: no docs, no campaign) go to /interested, NOT KYC.
// FIX CLOB: Docs are CLOBs - NEVER TRIM / compare them in SQL (ORA-00932). Filter in JS.

const express = require('express');
const router = express.Router();

const db = require('../config/db');
const oracledb = require('oracledb');
const { anyRole } = require('../middleware/rbac');
oracledb.fetchAsString = [ oracledb.CLOB ];

// Shared expiry logic - MUST match routes/campaigns.js exactly
const IS_EXPIRED_DATE = `(NVL(IS_ONGOING,0)=0 AND NVL(DURATION_DAYS,30) <> 0 AND CAST(CREATED_AT AS DATE) + NVL(DURATION_DAYS,30) < SYSDATE)`;
const NOT_EXPIRED = `NOT (${IS_EXPIRED_DATE})`;

async function close(conn){ if(conn) try{ await conn.close(); }catch(_){} }
function toPlain(rows){
  if(!rows) return [];
  return rows.map(r=>{
    const o={}; for(const k in r){ let v=r[k]; if(v==null){o[k]=v;continue;} if(typeof v==='object'){ const tn=v.constructor?v.constructor.name:''; if(tn==='Lob'){ try{ o[k]=v.toString(); }catch(_){ o[k]=null; } continue; } if(v instanceof Date){ o[k]=v.toISOString(); continue; } } o[k]=v; } return o;
  });
}
function isDateExpiredJS(c){
  if(!c) return false;
  const ongoing = Number(c.IS_ONGOING ?? c.isOngoing ?? 0) === 1;
  const dur = Number(c.DURATION_DAYS ?? c.durationDays ?? c.duration ?? 30);
  if(ongoing || !dur || dur === 0) return false;
  const created = c.CREATED_AT || c.createdAt || c.created_at;
  if(!created) return false;
  const end = new Date(created); end.setDate(end.getDate() + dur);
  return end < new Date();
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
  const d = (new Date() - new Date(u.CREATED_AT)) / 86400000;
  return Math.max(0, Math.floor(d));
}

router.get('/health', anyRole, async (req,res)=>{
  try{
    let oracleOk=true;
    let conn;
    try{ conn=await db.getConnection(); await conn.execute(`SELECT 1 FROM DUAL`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); }catch(e){ oracleOk=false; } finally{ if(conn) await close(conn); }
    res.json({ health:{ oracle:{ status: oracleOk?'ok':'error' }, api:'up' }, light:'green', check:`All good`, timestamp:new Date().toISOString() });
  }catch(e){ res.json({ health:{ oracle:{ status:'error' }, api:'up' } }); }
});
router.get('/delegates', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    let rows=[];
    try{
      const r=await conn.execute(`SELECT * FROM ASKKIN.DELEGATES`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
      const all=toPlain(r.rows).map(d=> ({ ...d, NAME: d.NAME || d.FULL_NAME || d.EMAIL || '', FULL_NAME: d.FULL_NAME || d.NAME || d.EMAIL || '', EMAIL: d.EMAIL || '' }));
      rows=all.filter(d=> Number(d.IS_ACTIVE)!==0);
      return res.json({ status:'success', delegates: rows, total: all.length, active: rows.length });
    }catch(e){
      console.error('delegates SELECT * failed', e.message);
      try{
        const c=await conn.execute(`SELECT COLUMN_NAME FROM USER_TAB_COLUMNS WHERE TABLE_NAME='DELEGATES' ORDER BY COLUMN_ID`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
        const cols=toPlain(c.rows).map(x=>x.COLUMN_NAME).join(', ');
        return res.json({ status:'error', delegates: [], error: 'DELEGATES columns: '+cols+' | '+e.message });
      }catch(e2){
        return res.json({ status:'error', delegates: [], error: e.message });
      }
    }
  }catch(e){ console.error('delegates outer', e); return res.json({ status:'error', delegates: [], error: e.message }); }
  finally{ if(conn) await close(conn); }
});
router.delete('/delegates/:id', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    await conn.execute(`UPDATE ASKKIN.DELEGATES SET IS_ACTIVE=0 WHERE ID=:id`, {id:req.params.id}, {autoCommit:true});
    res.json({ status:'success' });
  }catch(e){ res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});
router.get('/stats', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    let total=0, live=0, pend=0, kyc=0, interested=0;
    try{ const r=await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.CAMPAIGNS WHERE NVL(STATUS,'') != 'deleted'`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); total=Number(r.rows[0].CNT); }catch(_){ try{ const r=await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.CAMPAIGNS`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); total=Number(r.rows[0].CNT); }catch(_){} }
    try{ const r=await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.CAMPAIGNS WHERE (LOWER(TRIM(STATUS)) LIKE '%live%' OR LOWER(TRIM(STATUS))='approved') AND ${NOT_EXPIRED}`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); live=Number(r.rows[0].CNT); }catch(_){}
    try{ const r=await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.CAMPAIGNS WHERE LOWER(TRIM(STATUS)) LIKE '%pend%'`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); pend=Number(r.rows[0].CNT); }catch(_){}
    try{
      const pendUsers = await getPendingUsers(conn);
      const pendIds = await getPendingCreatorIds(conn);
      const liveIds = await getLiveCreatorIds(conn);
      kyc = pendUsers.filter(u => isKycReadyJS(u, pendIds)).length;
      interested = pendUsers.filter(u => !isKycReadyJS(u, pendIds) && !liveIds.has(String(u.ID))).length;
    }catch(e){ console.error('stats kyc/interested', e.message); }
    let todayCount=0, todayAmount=0, weekCount=0, weekAmount=0;
    try{ const r=await conn.execute(`SELECT COUNT(*) CNT, NVL(SUM(AMOUNT),0) AMT FROM ASKKIN.DONATIONS WHERE TRUNC(CREATED_AT)=TRUNC(SYSDATE) AND STATUS IN ('SUCCESS','COMPLETED')`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); todayCount=Number(r.rows[0].CNT||0); todayAmount=Number(r.rows[0].AMT||0); }catch(_){}
    try{ const r=await conn.execute(`SELECT COUNT(*) CNT, NVL(SUM(AMOUNT),0) AMT FROM ASKKIN.DONATIONS WHERE TRUNC(CREATED_AT) >= TRUNC(SYSDATE)-6 AND STATUS IN ('SUCCESS','COMPLETED')`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); weekCount=Number(r.rows[0].CNT||0); weekAmount=Number(r.rows[0].AMT||0); }catch(_){}
    res.json({ stats:{ totalCampaigns: total, liveCampaigns: live, pendingCampaigns: pend, kycPending: kyc, interestedPending: interested, todayCount, todayAmount, weekCount, weekAmount } });
  }catch(e){ res.json({ stats:{ totalCampaigns:0 } }); } finally{ if(conn) await close(conn); }
});
router.get('/chart', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    const range=(req.query.range||'weekly').toLowerCase();
    let days=7; if(range==='monthly') days=30; if(range==='quarterly') days=90;
    const r=await conn.execute(`SELECT TRUNC(CREATED_AT) D, COUNT(*) CNT, NVL(SUM(AMOUNT),0) AMT FROM ASKKIN.DONATIONS WHERE CREATED_AT >= SYSDATE-:d AND STATUS IN ('SUCCESS','COMPLETED') GROUP BY TRUNC(CREATED_AT) ORDER BY TRUNC(CREATED_AT)`, {d:days}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
    const data=toPlain(r.rows).map(row=>({ date: row.D, count: Number(row.CNT||0), amount: Number(row.AMT||0) }));
    res.json({ data });
  }catch(e){ res.json({ data: [] }); } finally{ if(conn) await close(conn); }
});

router.get('/kyc/with-campaigns', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    let users=[];
    try{
      users = await getPendingUsers(conn);
      const pendIds = await getPendingCreatorIds(conn);
      users = users.filter(u => isKycReadyJS(u, pendIds));
    }catch(e){
      console.error('kyc/with-campaigns fetch', e.message);
      users=[];
    }
    for(let u of users){
      try{
        let camps=[];
        try{
          const cr=await conn.execute(`SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, IMAGE, PAYOUT_METHOD, PAYOUT_PROVIDER, PAYOUT_MOMO_NUMBER, PAYOUT_NAME, BANK_NAME, BANK_ACCOUNT_NUMBER, BANK_ACCOUNT_NAME, IS_FEATURED, FEATURED, CREATED_AT, CREATOR_ID, DURATION_DAYS, IS_ONGOING, TOWN_CITY FROM ASKKIN.CAMPAIGNS WHERE CREATOR_ID=:id AND NVL(STATUS,'') != 'deleted' ORDER BY CREATED_AT DESC`, {id:u.ID}, {outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { IMAGE: { type: oracledb.STRING }, DESCRIPTION: { type: oracledb.STRING } } });
          camps=toPlain(cr.rows);
        }catch(e){
          console.log('kyc full failed', e.message);
          try{
            const cr=await conn.execute(`SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, IMAGE, CREATED_AT, CREATOR_ID FROM ASKKIN.CAMPAIGNS WHERE CREATOR_ID=:id AND NVL(STATUS,'') != 'deleted' ORDER BY CREATED_AT DESC`, {id:u.ID}, {outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { IMAGE: { type: oracledb.STRING } } });
            camps=toPlain(cr.rows);
          }catch(e2){
            const cr=await conn.execute(`SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, CREATED_AT, CREATOR_ID FROM ASKKIN.CAMPAIGNS WHERE CREATOR_ID=:id ORDER BY CREATED_AT DESC`, {id:u.ID}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
            camps=toPlain(cr.rows);
          }
        }
        camps = camps.map(c=> Object.assign({}, c, {
          PAYOUT_MOMO_NUMBER_FALLBACK: c.PAYOUT_MOMO_NUMBER || u.MOBILE_MONEY_NUMBER || u.PHONE || 'N/A',
          PAYOUT_NAME_FALLBACK: c.PAYOUT_NAME || c.BANK_ACCOUNT_NAME || u.MOBILE_MONEY_NAME || u.FULL_NAME || 'N/A',
          OWNER_NAME: u.FULL_NAME,
          OWNER_EMAIL: u.EMAIL,
          DURATION_DAYS_RESOLVED: c.DURATION_DAYS || 60,
          STORY_RESOLVED: c.DESCRIPTION || 'No story',
          TOWN_CITY_RESOLVED: c.TOWN_CITY || ''
        }));
        u.CAMPAIGNS=camps;
        console.log(`Admin User ${u.ID} has ${camps.length} campaigns`);
      }catch(e){ u.CAMPAIGNS=[]; console.log('kyc attach error', e.message); }
    }
    res.json({ kyc: users });
  }catch(e){ console.error('kyc/with-campaigns', e); res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});

// NEW: Interested / follow-ups - registered, not KYC-ready, no live campaign
router.get('/interested', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    let users = await getPendingUsers(conn);
    const pendIds = await getPendingCreatorIds(conn);
    const liveIds = await getLiveCreatorIds(conn);
    users = users.filter(u => !isKycReadyJS(u, pendIds) && !liveIds.has(String(u.ID)));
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
    res.json({ interested: users });
  }catch(e){ console.error('interested', e); res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});

router.get('/campaigns/:status', anyRole, async (req,res)=>{
  let conn; try{
    conn=await db.getConnection();
    const status=(req.params.status||'').toLowerCase().trim();
    let where='';
    if(status==='pending') where="LOWER(TRIM(STATUS)) LIKE '%pend%'";
    else if(status==='live') where=`(LOWER(TRIM(STATUS)) LIKE '%live%' OR LOWER(TRIM(STATUS))='approved') AND ${NOT_EXPIRED}`;
    else if(status==='paused') where="LOWER(TRIM(STATUS)) LIKE '%paus%'";
    else if(status==='expired') where=`(LOWER(TRIM(STATUS)) LIKE '%expir%' OR ((LOWER(TRIM(STATUS)) LIKE '%live%' OR LOWER(TRIM(STATUS))='approved') AND ${IS_EXPIRED_DATE}))`;
    else if(status==='suspended') where="LOWER(TRIM(STATUS)) LIKE '%suspend%'";
    else where="LOWER(TRIM(STATUS))=:s";
    where += " AND NVL(STATUS,'') != 'deleted'";
    try{
      const params = (status==='pending'||status==='live'||status==='paused'||status==='expired'||status==='suspended') ? {} : {s:status};
      const sql = `SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, IMAGE, PAYOUT_METHOD, PAYOUT_PROVIDER, PAYOUT_MOMO_NUMBER, PAYOUT_NAME, BANK_NAME, BANK_ACCOUNT_NUMBER, BANK_ACCOUNT_NAME, IS_FEATURED, FEATURED, CREATED_AT, CREATOR_ID, DURATION_DAYS, IS_ONGOING, TOWN_CITY FROM ASKKIN.CAMPAIGNS WHERE ${where} ORDER BY CREATED_AT DESC FETCH FIRST 100 ROWS ONLY`;
      const opts = {outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { IMAGE: { type: oracledb.STRING }, DESCRIPTION: { type: oracledb.STRING } } };
      const r=await conn.execute(sql, params, opts);
      let campaigns=toPlain(r.rows).map(c=> Object.assign({}, c, { DURATION_DAYS_RESOLVED: c.DURATION_DAYS||60, STORY_RESOLVED: c.DESCRIPTION||'No story', TOWN_CITY_RESOLVED: c.TOWN_CITY||'', PAYOUT_MOMO_NUMBER_FALLBACK: c.PAYOUT_MOMO_NUMBER||'N/A', PAYOUT_NAME_FALLBACK: c.PAYOUT_NAME||c.BANK_ACCOUNT_NAME||'N/A' }));
      for(let c of campaigns){
        if((!c.PAYOUT_MOMO_NUMBER || c.PAYOUT_MOMO_NUMBER==='N/A') || !c.CREATOR_NAME){
          try{
            let ur=null;
            try{ const r2=await conn.execute(`SELECT FULL_NAME, EMAIL, PHONE, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME FROM ASKKIN.USERS WHERE ID=:id`, {id:c.CREATOR_ID}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); ur=toPlain(r2.rows)[0]; }catch(_){}
            if(!ur && c.CREATOR_ID && String(c.CREATOR_ID).includes('@')){
              try{ const r3=await conn.execute(`SELECT FULL_NAME, EMAIL, PHONE, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:e)`, {e:c.CREATOR_ID}, {outFormat: oracledb.OUT_FORMAT_OBJECT}); ur=toPlain(r3.rows)[0]; }catch(_){}
            }
            if(ur){
              c.CREATOR_NAME = c.CREATOR_NAME || ur.FULL_NAME || ur.EMAIL;
              c.FULL_NAME = c.FULL_NAME || ur.FULL_NAME;
              if(!c.PAYOUT_MOMO_NUMBER || c.PAYOUT_MOMO_NUMBER==='N/A'){ c.PAYOUT_MOMO_NUMBER = ur.MOBILE_MONEY_NUMBER || ur.PHONE || 'N/A'; c.PAYOUT_MOMO_NUMBER_FALLBACK = c.PAYOUT_MOMO_NUMBER; }
              if(!c.PAYOUT_NAME){ c.PAYOUT_NAME = ur.MOBILE_MONEY_NAME || ur.FULL_NAME || 'N/A'; c.PAYOUT_NAME_FALLBACK = c.PAYOUT_NAME; }
            }
          }catch(_){}
        }
      }
      console.log(`admin campaigns/${status} -> ${campaigns.length}`);
      res.json({ campaigns });
    }catch(e){
      console.log(`admin campaigns/${status} full failed ${e.message}, fallback minimal`);
      const r=await conn.execute(`SELECT ID, TITLE, CATEGORY, DESCRIPTION, GOAL, STATUS, CREATED_AT, CREATOR_ID, DURATION_DAYS, IS_ONGOING FROM ASKKIN.CAMPAIGNS WHERE ${where} ORDER BY CREATED_AT DESC FETCH FIRST 100 ROWS ONLY`, (status==='pending'||status==='live'||status==='paused'||status==='expired'||status==='suspended') ? {} : {s:status}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
      let campaigns=toPlain(r.rows).map(c=> Object.assign({}, c, { DURATION_DAYS_RESOLVED: 60, STORY_RESOLVED: c.DESCRIPTION||'No story', TOWN_CITY_RESOLVED: '', PAYOUT_MOMO_NUMBER_FALLBACK: 'N/A' }));
      if(status==='pending') campaigns=campaigns.filter(c=> String(c.STATUS||'').toLowerCase().includes('pend'));
      if(status==='live') campaigns=campaigns.filter(c=> (String(c.STATUS||'').toLowerCase().includes('live') || String(c.STATUS||'').toLowerCase().includes('approv')) && !isDateExpiredJS(c));
      if(status==='expired') campaigns=campaigns.filter(c=> String(c.STATUS||'').toLowerCase().includes('expir') || ((String(c.STATUS||'').toLowerCase().includes('live') || String(c.STATUS||'').toLowerCase().includes('approv')) && isDateExpiredJS(c)));
      res.json({ campaigns });
    }
  }catch(e){ console.error('admin campaigns/'+req.params.status, e); res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});

router.post('/kyc/:id/:action', anyRole, async (req,res)=>{
  let conn; try{
    const id=req.params.id; const action=req.params.action;
    conn=await db.getConnection();
    let ns='pending';
    if(action==='approve') ns='approved';
    else if(action==='reject') ns='rejected';
    else if(action==='query') ns='queried';
    await conn.execute(`UPDATE ASKKIN.USERS SET KYC_STATUS=:s WHERE ID=:id`, {s:ns, id}, {autoCommit:true});
    if(ns==='approved'){ try{ await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS='live' WHERE CREATOR_ID=:id AND (LOWER(TRIM(STATUS)) LIKE '%pend%' OR LOWER(TRIM(STATUS))='pending')`, {id}, {autoCommit:true}); }catch(_){} }
    res.json({ status:'success', message:`KYC ${action} - ${ns}` });
  }catch(e){ res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});

router.post('/campaigns/:id/:action', anyRole, async (req,res)=>{
  let conn; try{
    const id=req.params.id; const act=req.params.action;
    conn=await db.getConnection();
    if(act==='feature'){ await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET IS_FEATURED=1 WHERE ID=:id`, {id}, {autoCommit:true}); return res.json({ status:'success', message:'Featured' }); }
    let ns='live';
    if(act==='approve') ns='live';
    else if(act==='suspend') ns='suspended';
    else if(act==='pause') ns='paused';
    else if(act==='resume') ns='live';
    else if(act==='query') ns='queried';
    else if(act==='reject') ns='rejected';
    await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS=:s WHERE ID=:id`, {s:ns, id}, {autoCommit:true});
    res.json({ status:'success', message:`Campaign ${act} - ${ns}` });
  }catch(e){ res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});

module.exports=router;