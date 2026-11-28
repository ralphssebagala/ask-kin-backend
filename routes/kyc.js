const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../config/db');
const oracledb = require('oracledb');

// POST /api/kyc - Manual KYC from CreateCampaign
router.post('/', async (req, res) => {
  let conn;
  try {
    const { userId, email, creatorEmail, fullName, name, idType, idNumber, idDoc, selfieHoldingId, mobileMoneyNumber, mobileMoneyName, provider } = req.body;
    const finalEmail = email || creatorEmail || userId;
    const finalName = fullName || name || finalEmail;
    const finalUserId = userId || finalEmail;
    conn = await db.getConnection();
    let saveIdDoc = idDoc || null;
    let saveSelfie = selfieHoldingId || null;
    if (saveIdDoc && saveIdDoc.length > 4000) saveIdDoc = saveIdDoc.substring(0, 4000);
    if (saveSelfie && saveSelfie.length > 4000) saveSelfie = saveSelfie.substring(0, 4000);
    try {
      await conn.execute(`UPDATE ASKKIN.USERS SET FULL_NAME = NVL(:fullName, FULL_NAME), ID_TYPE = :idType, ID_NUMBER = :idNumber, ID_DOC_PATH = NVL(:idDoc, ID_DOC_PATH), SELFIE_PATH = NVL(:selfie, SELFIE_PATH), MOBILE_MONEY_NUMBER = NVL(:mm, MOBILE_MONEY_NUMBER), MOBILE_MONEY_NAME = NVL(:mmName, MOBILE_MONEY_NAME), PROVIDER = NVL(:prov, PROVIDER), KYC_STATUS = 'pending' WHERE ID = :id OR LOWER(EMAIL) = LOWER(:email)`, { fullName: finalName, idType: idType || 'National ID', idNumber: idNumber || null, idDoc: saveIdDoc, selfie: saveSelfie, mm: mobileMoneyNumber || null, mmName: mobileMoneyName || null, prov: provider || 'MTN', id: finalUserId, email: finalEmail }, { autoCommit: true });
    } catch (e) {
      await conn.execute(`UPDATE users SET kyc_status = 'pending' WHERE id = :id`, { id: finalUserId }, { autoCommit: true });
    }
    res.json({ status: 'success', message: 'KYC submitted as pending' });
  } catch (e) {
    console.error('KYC POST ERROR', e);
    res.status(500).json({ error: e.message });
  } finally { if (conn) try { await conn.close(); } catch (_) {} }
});

// GET /api/kyc/pending - for Dashboard & Delegate
router.get('/pending', async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    let rows = [];
    try {
      const r = await conn.execute(`SELECT ID, FULL_NAME, EMAIL, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME, PROVIDER, ID_TYPE, ID_NUMBER, ID_DOC_PATH, SELFIE_PATH, KYC_STATUS, CREATED_AT FROM ASKKIN.USERS WHERE KYC_STATUS = 'pending' ORDER BY CREATED_AT DESC`, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      rows = r.rows;
    } catch (e) {
      const r2 = await conn.execute(`SELECT ID, FULL_NAME, EMAIL, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME, PROVIDER, ID_TYPE, ID_NUMBER, ID_DOC_PATH, SELFIE_PATH, STATUS as KYC_STATUS, CREATED_AT FROM ASKKIN.KYC_SUBMISSIONS WHERE STATUS = 'pending' ORDER BY CREATED_AT DESC`, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      rows = r2.rows;
    }
    res.json({ status: 'success', kyc: rows, count: rows.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally { if (conn) try { await conn.close(); } catch (_) {} }
});

router.get('/', async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    const r = await conn.execute(`SELECT ID, FULL_NAME, EMAIL, KYC_STATUS, CREATED_AT FROM ASKKIN.USERS WHERE KYC_STATUS IS NOT NULL ORDER BY CREATED_AT DESC FETCH FIRST 50 ROWS ONLY`, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    res.json({ status: 'success', kyc: r.rows });
  } catch (e) {
    res.json({ status: 'success', kyc: [], message: 'No KYC table yet' });
  } finally { if (conn) try { await conn.close(); } catch (_) {} }
});

router.post('/:id/approve', async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    try {
      await conn.execute(`UPDATE ASKKIN.USERS SET KYC_STATUS='approved' WHERE ID=:id`, { id: req.params.id }, { autoCommit: true });
      await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET STATUS='live' WHERE CREATOR_ID=:id AND LOWER(STATUS)='pending'`, { id: req.params.id }, { autoCommit: true });
    } catch {
      await conn.execute(`UPDATE ASKKIN.KYC_SUBMISSIONS SET STATUS='approved' WHERE ID=:id`, { id: req.params.id }, { autoCommit: true });
    }
    res.json({ status: 'success', message: 'KYC approved and campaigns set live' });
  } catch (e) { res.status(500).json({ error: e.message }); }
  finally { if (conn) try { await conn.close(); } catch (_) {} }
});

router.post('/:id/reject', async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    try { await conn.execute(`UPDATE ASKKIN.USERS SET KYC_STATUS='rejected' WHERE ID=:id`, { id: req.params.id }, { autoCommit: true }); }
    catch { await conn.execute(`UPDATE ASKKIN.KYC_SUBMISSIONS SET STATUS='rejected' WHERE ID=:id`, { id: req.params.id }, { autoCommit: true }); }
    res.json({ status: 'success', message: 'KYC rejected' });
  } catch (e) { res.status(500).json({ error: e.message }); }
  finally { if (conn) try { await conn.close(); } catch (_) {} }
});

// ORIGINAL: POST /api/kyc/callback <- Smile
router.post('/callback', async (req, res) => {
  const signature = req.headers['x-smileid-signature'];
  if (!signature) return res.status(401).json({ error: 'No signature' });
  const secret = process.env.SMILE_ID_API_KEY || process.env.SMILE_ID_SECRET;
  const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (signature !== expected) return res.status(401).json({ error: 'Invalid signature' });
  const { userId, result } = req.body;
  const status = result?.Actions?.Verify_Document === 'PASSED' ? 'approved' : 'rejected';
  let conn;
  try {
    conn = await db.getConnection();
    const r = await conn.execute(`UPDATE ASKKIN.USERS SET KYC_STATUS = :s WHERE ID = :id`, { s: status, id: userId }, { autoCommit: true });
    if (r.rowsAffected === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ status: 'success', kyc: status });
  } catch (e) { res.status(500).json({ error: 'DB error' }); }
  finally { if (conn) await conn.close(); }
});

module.exports = router;