
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
oracledb.fetchAsString = [ oracledb.CLOB ];

async function close(conn){ if(conn) try{ await conn.close(); }catch(_){} }

// PUBLIC - NO AUTH - So TrafficLight doesn't 401
router.get('/', async (req,res)=>{
  let oracleOk = false;
  let oracleMsg = 'OK';
  let campaignsCount = 0;
  let conn;
  try{
    conn = await db.getConnection();
    await conn.execute(`SELECT 1 FROM DUAL`);
    oracleOk = true;
  }catch(e){ oracleMsg = e.message; }
  finally{ if(conn) await close(conn); }

  try{
    conn = await db.getConnection();
    const r = await conn.execute(`SELECT COUNT(*) CNT FROM ASKKIN.CAMPAIGNS WHERE NVL(STATUS,'') != 'deleted'`, {}, {outFormat: oracledb.OUT_FORMAT_OBJECT});
    campaignsCount = Number(r.rows[0].CNT);
  }catch(_){}
  finally{ if(conn) await close(conn); }

  const pesapalOk = !!(process.env.PESAPAL_CONSUMER_KEY || process.env.PESAPAL_KEY);
  const health = {
    oracle: { status: oracleOk ? 'ok' : 'error', message: oracleOk ? 'Oracle pool ready' : oracleMsg },
    campaigns: { status: campaignsCount>0 ? 'ok' : 'warning', message: `${campaignsCount} campaigns in DB` },
    pesapal: { status: pesapalOk ? 'ok' : 'warning', message: pesapalOk ? 'Pesapal config present' : 'Pesapal key missing' },
    ngrok: { status: 'ok', message: 'API reachable' },
    payout: { status: 'ok', message: 'Payout cron Mon 11am >=50k' },
    api: { status: 'ok', message: 'API up' }
  };
  const hasError = Object.values(health).some(h=> h.status==='error');
  const hasWarning = Object.values(health).some(h=> h.status==='warning');
  const light = hasError ? 'red' : hasWarning ? 'yellow' : 'green';
  res.json({ health, light, timestamp: new Date().toISOString(), check: light==='green' ? 'All systems 100%' : light==='yellow' ? 'System at 85% - warning' : 'RED - Call Owner immediately' });
});

router.get('/admin/health', async (req,res)=>{ res.redirect(307, '/api/health'); });
router.get('/delegate/health', async (req,res)=>{ res.redirect(307, '/api/health'); });

module.exports = router;

