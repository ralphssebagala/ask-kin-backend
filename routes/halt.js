// routes/halt.js - SURGICAL - Suspend (Both) + Resume for Admin + Delegate
// Mount in server.js: app.use('/api/admin/campaigns', haltRouter); app.use('/api/delegate/campaigns', haltRouter);
// OR mount once: app.use('/api/campaigns', haltRouter) and call /api/campaigns/:id/suspend - pick ONE, don't mount both.
// Both-only: STATUS='suspended', HALT_TYPE='BOTH'. Delegate CAN resume (Owner decision 10 Nov).
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
const { anyRole } = require('../middleware/rbac');
async function close(conn){ if(conn) try{ await conn.close(); }catch(_){} }
async function ensureCols(conn){
  // Add halt columns if missing - ignore if they already exist
  const cols = [['HALT_TYPE','VARCHAR2(30)'],['HALT_REASON','VARCHAR2(500)'],['HALTED_BY','VARCHAR2(100)'],['HALTED_AT','TIMESTAMP'],['DONOR_MESSAGE','VARCHAR2(500)']];
  for(const [c,t] of cols){ try{ await conn.execute(`ALTER TABLE ASKKIN.CAMPAIGNS ADD (${c} ${t})`, {}, {autoCommit:true}); }catch(_){} }
  try{ await conn.execute(`CREATE TABLE ASKKIN.CAMPAIGN_AUDIT (ID NUMBER GENERATED ALWAYS AS IDENTITY, CAMPAIGN_ID VARCHAR2(100), ACTION VARCHAR2(50), ACTOR_EMAIL VARCHAR2(100), REASON VARCHAR2(500), CREATED_AT TIMESTAMP DEFAULT SYSTIMESTAMP)`, {}, {autoCommit:true}); }catch(_){}
}
async function audit(conn, id, action, email, reason){
  try{ await conn.execute(`INSERT INTO ASKKIN.CAMPAIGN_AUDIT (CAMPAIGN_ID, ACTION, ACTOR_EMAIL, REASON, CREATED_AT) VALUES (:id,:a,:e,:r,SYSTIMESTAMP)`, {id:String(id), a:action, e:email, r:reason}, {autoCommit:true}); }catch(_){}
}
router.post('/:id/suspend', anyRole, async (req,res)=>{
  let conn; try{
    const { reason, detail, donorMessage } = req.body||{};
    if(!reason || !detail?.trim()) return res.status(400).json({ error:'Reason + detail required' });
    const email = (req.user?.email || req.user?.EMAIL || 'unknown@ask-kin.com').toLowerCase();
    conn = await db.getConnection(); await ensureCols(conn);
    await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS='suspended', HALT_TYPE='BOTH', HALT_REASON=:r, HALTED_BY=:e, HALTED_AT=SYSTIMESTAMP, DONOR_MESSAGE=:m WHERE ID=:id`, {r:`${reason} - ${detail}`, e:email, m: donorMessage||'This fundraiser is paused while we verify details. Donations are temporarily closed. Please check back soon.', id:req.params.id}, {autoCommit:true});
    await audit(conn, req.params.id, 'SUSPEND', email, `${reason} - ${detail}`);
    res.json({ status:'success', message:'Halted - Both' });
  }catch(e){ res.status(500).json({ error:e.message }); } finally{ await close(conn); }
});
router.post('/:id/resume', anyRole, async (req,res)=>{
  let conn; try{
    const { detail } = req.body||{};
    if(!detail?.trim()) return res.status(400).json({ error:'Reason for resuming required' });
    const email = (req.user?.email || req.user?.EMAIL || 'unknown@ask-kin.com').toLowerCase();
    conn = await db.getConnection(); await ensureCols(conn);
    await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS='live', HALT_TYPE=NULL, HALTED_BY=:e WHERE ID=:id`, {e:email, id:req.params.id}, {autoCommit:true});
    await audit(conn, req.params.id, 'RESUME', email, detail);
    res.json({ status:'success', message:'Resumed' });
  }catch(e){ res.status(500).json({ error:e.message }); } finally{ await close(conn); }
});
module.exports = router;
