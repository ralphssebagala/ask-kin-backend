
// server.js - HEALTH PUBLIC FIRST - Fixes 401
// RENDER FIX: listen immediately, DB connects in background.
// Render health check must pass even if Oracle is slow to connect.
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const cron = require('node-cron');
const path = require('path');

const db = require('./config/db');

// Routes
const authRoutes = require('./routes/auth');
const campaignRoutes = require('./routes/campaigns');
const supportRoutes = require('./routes/support');
const donationRoutes = require('./routes/donations');
const dashboardRoutes = require('./routes/dashboard');
const paymentsModule = require('./routes/payments');
const assistantRoutes = require("./routes/assistant");
const haltRouter = require('./routes/halt');
const supportersRoutes = require('./routes/supporters');

// Admin, Delegate, TeamChat, Health - load with fallbacks
let adminRoutes, delegateRoutes, teamChatRoutes, healthRoutes;
try { adminRoutes = require('./routes/admin'); console.log('✅ admin.js loaded'); } catch(e){ console.error('❌ admin.js FAILED', e.message); adminRoutes = express.Router(); adminRoutes.get('/ping',(req,res)=>res.json({ok:false, error:e.message})); }
try { delegateRoutes = require('./routes/delegate'); console.log('✅ delegate.js loaded'); } catch(e){ delegateRoutes = express.Router(); }
try { teamChatRoutes = require('./routes/teamChat'); console.log('✅ teamChat.js loaded'); } catch(e){ teamChatRoutes = express.Router(); }
try { healthRoutes = require('./routes/health'); console.log('✅ health PUBLIC loaded'); } catch(e){ console.log('health.js not found'); healthRoutes = null; }

const app = express();
const PORT = process.env.PORT || 5000;
console.log('FRONTEND_URL=', process.env.FRONTEND_URL);

app.use(cors({ origin: true, credentials: true, allowedHeaders: ['Content-Type','Authorization','X-Requested-With','Accept','Origin','X-Smile-Signature','Smile-Signature'], methods: ['GET','POST','PUT','DELETE','PATCH','OPTIONS'] }));
app.use(express.json({ limit: '20mb', verify: (req,res,buf)=>{ req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

function verifySmileSignature(req,res,next){ try{ const sig=req.headers['x-smile-signature']||req.headers['smile-signature']; const secret=process.env.SMILE_WEBHOOK_SECRET; if(!secret) return next(); if(!sig) return res.status(400).json({error:'Missing signature'}); const expected=crypto.createHmac('sha256',secret).update(req.rawBody).digest('hex'); if(expected!==sig) console.warn('Smile signature mismatch'); next(); }catch(e){ next(); } }

app.get('/', (req,res)=> res.json({ status:'success', message:'Ask Kin Backend - HEALTH PUBLIC FIRST', time: new Date().toISOString() }));

// ===== HEALTH FIRST - PUBLIC - MUST BE BEFORE ADMIN/DELEGATE =====
// RENDER FIX: always have a health endpoint, even if routes/health.js is missing.
// This one never touches the DB, so Render health check passes while Oracle connects.
const fallbackHealth = (req, res) => res.json({ ok: true, status: 'up', time: new Date().toISOString() });
app.get('/health', fallbackHealth);
app.get('/api/health', fallbackHealth);

if(healthRoutes){
  // Exact paths first
  app.use('/api/health', healthRoutes);
  app.use('/api/admin/health', healthRoutes);
  app.use('/api/delegate/health', healthRoutes);
  app.use('/health', healthRoutes);
  app.use('/admin/health', healthRoutes);
  app.use('/delegate/health', healthRoutes);
  console.log('✅ health PUBLIC mounted first - /api/health, /api/admin/health, /api/delegate/health all public 200');
}

// RENDER FIX: supporters was inside the if(healthRoutes) block before.
// If health.js failed to load, /api/supporters/top would 404 and Top Kin would vanish.
// Now it always mounts.
app.use('/api/supporters', supportersRoutes);

app.get('/api/admin/ping-direct', (req,res)=> res.json({ ok:true, direct:true }));

app.use('/api/auth', authRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/campaigns', campaignRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/donations', donationRoutes);
app.use('/api/payments', paymentsModule.router || paymentsModule);
app.use('/api/admin', adminRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/delegate', delegateRoutes);
app.use('/api/team', teamChatRoutes);

app.use('/auth', authRoutes);
app.use('/assistant', assistantRoutes);
app.use('/campaigns', campaignRoutes);
app.use('/support', supportRoutes);
app.use('/donations', donationRoutes);
app.use('/payments', paymentsModule.router || paymentsModule);
app.use('/admin', adminRoutes);
app.use('/dashboard', dashboardRoutes);
app.use('/delegate', delegateRoutes);
app.use('/team', teamChatRoutes);
app.use('/api/admin/campaigns', haltRouter);

try{ const kyc=require('./routes/kyc'); app.use('/api/kyc',kyc); app.use('/kyc',kyc);}catch(e){}
try{ const google=require('./routes/googleAuth'); app.use('/api/google',google); app.use('/google',google);}catch(e){}
try{ const payouts=require('./routes/payouts'); app.use('/api/payouts',payouts); app.use('/payouts',payouts);}catch(e){}
try{ app.use('/api',authRoutes);}catch(e){}
try{ const delegatesPlural=require('./routes/delegates'); app.use('/api/delegates',delegatesPlural); app.use('/delegates',delegatesPlural);}catch(e){}

app.use('/api/dev', (req, res) => res.status(410).json({ status: 'error', message: 'Dev donation endpoint removed' }));

app.post('/smile-id-webhook', verifySmileSignature, async (req,res)=>{ console.log('Smile webhook', req.body?.event||'event'); res.status(200).json({success:true}); });

app.use((req,res)=> res.status(404).json({ status:'error', message:'Route not found', path:req.path, method:req.method }));
app.use((err,req,res,next)=>{ console.error('Global error:', err.message); res.status(500).json({ status:'error', message:'Internal error: '+err.message }); });

// RENDER FIX: listen FIRST, then connect DB in background.
// Old code: listen only AFTER db.initialize() succeeded, and process.exit(1) if Oracle failed.
// On Render that = crash loop on a slow DB, and health check never passes.
// New: server is up immediately for /health, DB connects behind it. API calls that need DB
// will fail gracefully until pool is ready, instead of the whole service dying.
app.listen(PORT,'0.0.0.0',()=>{ console.log('🚀 Server on 0.0.0.0:'+PORT); console.log('Test: curl http://localhost:'+PORT+'/api/health - should be 200 without auth'); console.log('Test: curl http://localhost:'+PORT+'/api/admin/health - should be 200 without auth'); });

db.initialize().then(()=>{
  console.log('✅ Oracle pool ready');
  cron.schedule('0 11 * * 1', async ()=>{ try{ const r=await paymentsModule.runMondayPayouts(); console.log('[CRON Mon11am] payouts '+r.paid+'/'+r.eligible);}catch(e){ console.error('[CRON]',e.message);} }, { timezone:'Africa/Kampala' });
}).catch(err=>{
  // Do NOT process.exit(1) on Render - keep /health alive so Render doesn't restart-loop.
  // Log it loudly so you see it in Render logs, and the service stays up for retry / debugging.
  console.error('❌ Oracle failed - server still up for /health, DB calls will fail until pool connects:', err.message);
});

module.exports=app;

