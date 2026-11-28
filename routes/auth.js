
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const kycDir = path.join(__dirname, '..', 'uploads', 'kyc');
if (!fs.existsSync(kycDir)) fs.mkdirSync(kycDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, kycDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const name = `${Date.now()}-${file.fieldname}-${Math.random().toString(36).slice(2,8)}${ext}`;
    cb(null, name);
  }
});

// FILE FILTER: ID can be photo OR PDF (cafe computer), Selfie must be photo only
const fileFilter = (req, file, cb) => {
  const allowedImage = ['image/jpeg','image/jpg','image/png','image/webp'];
  const allowedPdf = ['application/pdf'];
  if(file.fieldname === 'selfie'){
    if(allowedImage.includes(file.mimetype)){
      cb(null, true);
    } else {
      cb(new Error('Selfie must be a real photo (JPG/PNG), not PDF. Please take a selfie photo.'), false);
    }
  } else if(file.fieldname === 'idDocument'){
    // ID: photo OR pdf
    if(allowedImage.includes(file.mimetype) || allowedPdf.includes(file.mimetype)){
      cb(null, true);
    } else {
      cb(new Error('ID Document must be JPG, PNG or PDF'), false);
    }
  } else if(file.fieldname === 'lcLetter'){
    if(allowedImage.includes(file.mimetype) || allowedPdf.includes(file.mimetype)){
      cb(null, true);
    } else {
      cb(new Error('LC Letter must be JPG, PNG or PDF'), false);
    }
  } else {
    cb(null, true);
  }
};

const upload = multer({ storage, fileFilter, limits: { fileSize: 10 * 1024 * 1024 } });

async function tryInsertUser(conn, data) {
  const schemasToTry = [
    // 1. Full KYC with 3 docs + PASSWORD_HASH
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD_HASH, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME, PROVIDER, ID_TYPE, ID_NUMBER, ID_DOC_PATH, SELFIE_PATH, LC_LETTER_PATH, LC_LETTER_NAME, KYC_STATUS) VALUES (SYS_GUID(), :fullName, :email, :pass, :mmNumber, :mmName, :provider, :idType, :idNumber, :idDoc, :selfie, :lcPath, :lcName, 'pending')`,
      binds: { fullName: data.fullName, email: data.email, pass: data.hashed, mmNumber: data.mobileMoneyNumber||null, mmName: data.mobileMoneyName||null, provider: data.provider||null, idType: data.idType||null, idNumber: data.idNumber||null, idDoc: data.idDocPath||null, selfie: data.selfiePath||null, lcPath: data.lcLetterPath||null, lcName: data.lcLetterName||null }
    },
    // 2. Full KYC with 3 docs + PASSWORD (live schema)
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME, PROVIDER, ID_TYPE, ID_NUMBER, ID_DOC_PATH, SELFIE_PATH, LC_LETTER_PATH, LC_LETTER_NAME, KYC_STATUS) VALUES (SYS_GUID(), :fullName, :email, :pass, :mmNumber, :mmName, :provider, :idType, :idNumber, :idDoc, :selfie, :lcPath, :lcName, 'pending')`,
      binds: { fullName: data.fullName, email: data.email, pass: data.hashed, mmNumber: data.mobileMoneyNumber||null, mmName: data.mobileMoneyName||null, provider: data.provider||null, idType: data.idType||null, idNumber: data.idNumber||null, idDoc: data.idDocPath||null, selfie: data.selfiePath||null, lcPath: data.lcLetterPath||null, lcName: data.lcLetterName||null }
    },
    // 3. Without LC columns (old schema fallback)
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD_HASH, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME, PROVIDER, ID_TYPE, ID_NUMBER, ID_DOC_PATH, SELFIE_PATH, KYC_STATUS) VALUES (SYS_GUID(), :fullName, :email, :pass, :mmNumber, :mmName, :provider, :idType, :idNumber, :idDoc, :selfie, 'pending')`,
      binds: { fullName: data.fullName, email: data.email, pass: data.hashed, mmNumber: data.mobileMoneyNumber||null, mmName: data.mobileMoneyName||null, provider: data.provider||null, idType: data.idType||null, idNumber: data.idNumber||null, idDoc: data.idDocPath||null, selfie: data.selfiePath||null }
    },
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD, MOBILE_MONEY_NUMBER, MOBILE_MONEY_NAME, PROVIDER, ID_TYPE, ID_NUMBER, ID_DOC_PATH, SELFIE_PATH, KYC_STATUS) VALUES (SYS_GUID(), :fullName, :email, :pass, :mmNumber, :mmName, :provider, :idType, :idNumber, :idDoc, :selfie, 'pending')`,
      binds: { fullName: data.fullName, email: data.email, pass: data.hashed, mmNumber: data.mobileMoneyNumber||null, mmName: data.mobileMoneyName||null, provider: data.provider||null, idType: data.idType||null, idNumber: data.idNumber||null, idDoc: data.idDocPath||null, selfie: data.selfiePath||null }
    },
    // Minimalist
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD, PHONE, USERNAME, USERNAME_TYPE) VALUES (SYS_GUID(), :fullName, :email, :pass, :phone, :username, :usernameType)`,
      binds: { fullName: data.fullName, email: data.email||null, pass: data.hashed, phone: data.phone||null, username: data.email||data.phone||null, usernameType: data.email ? 'email' : 'phone' }
    },
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD_HASH, PHONE, USERNAME, USERNAME_TYPE) VALUES (SYS_GUID(), :fullName, :email, :pass, :phone, :username, :usernameType)`,
      binds: { fullName: data.fullName, email: data.email||null, pass: data.hashed, phone: data.phone||null, username: data.email||data.phone||null, usernameType: data.email ? 'email' : 'phone' }
    },
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD) VALUES (SYS_GUID(), :fullName, :email, :pass)`,
      binds: { fullName: data.fullName, email: data.email, pass: data.hashed }
    },
    {
      sql: `INSERT INTO ASKKIN.USERS (ID, FULL_NAME, EMAIL, PASSWORD_HASH) VALUES (SYS_GUID(), :fullName, :email, :pass)`,
      binds: { fullName: data.fullName, email: data.email, pass: data.hashed }
    }
  ];

  for (let i=0; i<schemasToTry.length; i++) {
    try {
      await conn.execute(schemasToTry[i].sql, schemasToTry[i].binds, { autoCommit: true });
      console.log(`[REGISTER] Insert succeeded with schema #${i+1}`);
      return true;
    } catch (e) {
      console.log(`[REGISTER] Schema #${i+1} failed: ${e.message}`);
    }
  }
  throw new Error('All insert schemas failed');
}

// REGISTER WITH 3 DOCS: ID (photo or PDF), Selfie (photo only), LC Letter (photo or PDF)
router.post('/register', upload.fields([{ name: 'idDocument', maxCount: 1 }, { name: 'selfie', maxCount: 1 }, { name: 'lcLetter', maxCount: 1 }]), async (req,res)=>{
  let conn;
  try{
    const body = req.body || {};
    const fullName = (body.fullName || body.full_name || body.name || body.FULL_NAME || '').toString().trim();
    const email = (body.email || body.EMAIL || '').toString().toLowerCase().trim();
    const password = body.password || body.PASSWORD || '';
    const phone = (body.phone || body.PHONE || body.mobileMoneyNumber || body.MOBILE_MONEY_NUMBER || '').toString().trim();
    const city = body.city || body.townCity || '';
    const country = body.country || body.payoutCountry || '';
    const mobileMoneyNumber = body.mobileMoneyNumber || phone;
    const mobileMoneyName = body.mobileMoneyName || fullName;
    const provider = body.provider || 'MTN';
    const idType = body.idType || 'National ID';
    const idNumber = body.idNumber || '';

    // FIX (current file): email is OPTIONAL — phone OR email is enough.
    if(!fullName) return res.status(400).json({ message: 'Full Name required' });
    if(!password) return res.status(400).json({ message: 'Password required' });
    if(!email && !phone) return res.status(400).json({ message: 'Provide phone or email' });
    if(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email or leave it blank' });

    const idDocFile = req.files?.idDocument?.[0];
    const selfieFile = req.files?.selfie?.[0];
    const lcFile = req.files?.lcLetter?.[0];

    const idDocPath = idDocFile ? `/uploads/kyc/${idDocFile.filename}` : null;
    const selfiePath = selfieFile ? `/uploads/kyc/${selfieFile.filename}` : null;
    const lcLetterPath = lcFile ? `/uploads/kyc/${lcFile.filename}` : null;
    const lcLetterName = lcFile ? lcFile.originalname : null;

    // Validation notes for cafe computer case
    console.log(`[KYC UPLOAD] ID: ${idDocPath} (${idDocFile?.mimetype}) | Selfie: ${selfiePath} (${selfieFile?.mimetype}) | LC: ${lcLetterPath} (${lcFile?.mimetype})`);

    conn = await db.getConnection();
    if (email) {
      const exists = await conn.execute(`SELECT ID FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:email)`, { email }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      if(exists.rows.length>0) return res.status(409).json({ message: 'User already exists' });
    }
    if (phone) {
      try {
        const existsPhone = await conn.execute(`SELECT ID FROM ASKKIN.USERS WHERE MOBILE_MONEY_NUMBER=:phone OR PHONE=:phone`, { phone }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        if(existsPhone.rows.length>0) return res.status(409).json({ message: 'This phone is already registered. Please Sign in.' });
      } catch(_) { /* PHONE column may not exist on older schema — skip */ }
    }

    const hashed = await bcrypt.hash(password, 10);
    await tryInsertUser(conn, { fullName, email: email || null, hashed, phone, mobileMoneyNumber, mobileMoneyName, provider, idType, idNumber, idDocPath, selfiePath, lcLetterPath, lcLetterName });

    let u = null;
    if (email) {
      const r = await conn.execute(`SELECT ID, FULL_NAME, EMAIL FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:email)`, { email }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      u = r.rows[0];
    }
    if (!u && phone) {
      try {
        const r2 = await conn.execute(`SELECT ID, FULL_NAME, EMAIL FROM ASKKIN.USERS WHERE MOBILE_MONEY_NUMBER=:phone ORDER BY CREATED_AT DESC FETCH FIRST 1 ROW ONLY`, { phone }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        u = r2.rows[0];
      } catch(_) {}
    }
    if (!u) throw new Error('Account created but could not be loaded. Please Sign in.');
    const token = jwt.sign({ id: u.ID, email: u.EMAIL || null, phone: phone || null }, process.env.JWT_SECRET, { expiresIn:'7d' });

    res.json({ status:'success', token, user:{ id:u.ID, fullName: u.FULL_NAME, email: u.EMAIL, kycStatus: 'pending', phone, city, country, idDocPath, selfiePath, lcLetterPath, lcLetterName }});
  }catch(e){ 
    console.error('REGISTER ERROR', e); 
    if(e.message && e.message.includes('Selfie must be a real photo')){
      return res.status(400).json({ message: e.message });
    }
    res.status(500).json({ message: e.message }); 
  }
  finally{ if(conn) try{await conn.close();}catch(_){} }
});

// LOGIN
router.post('/login', async (req,res)=>{
  let conn;
  try{
    const {email, phone, password}=req.body || {};
    // FIX: login by Email OR Phone — app has a Phone toggle, backend only checked email.
    const loginId = (email || phone || '').toString().trim();
    if(!loginId || !password) return res.status(400).json({ error:'Email/phone and password required' });
    const isEmail = loginId.includes('@');
    conn=await db.getConnection();
    const queries = isEmail ? [
      `SELECT ID, FULL_NAME, EMAIL, PASSWORD_HASH FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:id)`,
      `SELECT ID, FULL_NAME, EMAIL, PASSWORD FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:id)`
    ] : [
      `SELECT ID, FULL_NAME, EMAIL, PASSWORD_HASH FROM ASKKIN.USERS WHERE MOBILE_MONEY_NUMBER=:id OR PHONE=:id`,
      `SELECT ID, FULL_NAME, EMAIL, PASSWORD FROM ASKKIN.USERS WHERE MOBILE_MONEY_NUMBER=:id OR PHONE=:id`
    ];
    for (let q of queries) {
      try {
        const r = await conn.execute(q, { id: isEmail ? loginId.toLowerCase() : loginId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        if(r.rows.length===0) continue;
        const u = r.rows[0];
        const hash = u.PASSWORD_HASH || u.PASSWORD;
        if(!hash) continue;
        const ok = await bcrypt.compare(password, hash);
        if(!ok) return res.status(401).json({ error:'Wrong password' });
        const token = jwt.sign({id:u.ID,email:u.EMAIL || null, phone: phone || null}, process.env.JWT_SECRET, {expiresIn:'7d'});
        return res.json({ status:'success', token, user:{ id:u.ID, fullName:u.FULL_NAME, email:u.EMAIL }});
      } catch (inner) {
        console.log('Login query failed, trying next:', inner.message);
        continue;
      }
    }
    return res.status(404).json({ error:'User not found' });
  }catch(e){ console.error('LOGIN ERROR', e); res.status(500).json({ error:e.message }); }
  finally{ if(conn) try{await conn.close();}catch(_){} }
});

// DELEGATE LOGIN
router.post('/delegate/login', async (req,res)=>{
  let conn;
  try{
    const {email,password}=req.body;
    if(!email ||!password) return res.status(400).json({ error:'Email and password required' });
    conn=await db.getConnection();
    const r=await conn.execute(`SELECT ID, NAME, EMAIL, PHONE, ROLE, PASSWORD_HASH, IS_ACTIVE, EXPIRES_AT FROM ASKKIN.DELEGATES WHERE LOWER(EMAIL)=LOWER(:email)`, { email: email.toLowerCase().trim() }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if(r.rows.length===0) return res.status(404).json({ error:'No delegate account for this email. Contact owner at askkin.client@gmail.com' });
    const d=r.rows[0];
    if(Number(d.IS_ACTIVE)!==1) return res.status(403).json({ error:'Delegate revoked - contact owner' });
    if(d.EXPIRES_AT && new Date(d.EXPIRES_AT) < new Date()) return res.status(403).json({ error:'Delegate expired - contact owner' });
    if(!d.PASSWORD_HASH) return res.status(401).json({ error:'No password set - ask owner to reset' });
    const ok=await bcrypt.compare(password, d.PASSWORD_HASH);
    if(!ok) return res.status(401).json({ error:'Wrong password' });
    const token=jwt.sign({ email:d.EMAIL.toLowerCase(), role:(d.ROLE||'delegate').toLowerCase(), persistent:true, id:d.ID }, process.env.JWT_SECRET, { expiresIn:'10y' });
    res.json({ status:'success', token, delegate:{ id:d.ID, name:d.NAME, email:d.EMAIL, phone:d.PHONE, role:d.ROLE, persistent:true }});
  }catch(e){ console.error('DELEGATE LOGIN', e); res.status(500).json({ error:e.message }); }
  finally{ if(conn) try{await conn.close();}catch(_){} }
});

// OWNER LOGIN
router.post('/owner/login', async (req,res)=>{
  try{
    const {email,password}=req.body;
    if(!email ||!password) return res.status(400).json({ error:'Email and password required' });
    const ownerEmail = (process.env.OWNER_EMAIL || 'askkin.client@gmail.com').toLowerCase();
    const ownerPass = process.env.OWNER_PASSWORD || 'Owner@2026';
    if(email.toLowerCase().trim() !== ownerEmail) return res.status(404).json({ error:'Not owner account - use delegate login for delegates' });
    if(password !== ownerPass) return res.status(401).json({ error:'Wrong owner password' });
    const token=jwt.sign({ email: ownerEmail, role: 'owner', id: 'owner' }, process.env.JWT_SECRET, { expiresIn:'10y' });
    return res.json({ status:'success', token, owner:{ email: ownerEmail, role:'owner' }});
  }catch(e){ console.error('OWNER LOGIN', e); res.status(500).json({ error:e.message }); }
});

module.exports=router;


