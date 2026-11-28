
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
oracledb.fetchAsString = [ oracledb.CLOB ];
const jwt = require('jsonwebtoken');

// Shared expiry logic - MUST match routes/admin.js exactly
const IS_EXPIRED_DATE = `(NVL(IS_ONGOING,0)=0 AND NVL(DURATION_DAYS,30) <> 0 AND CAST(CREATED_AT AS DATE) + NVL(DURATION_DAYS,30) < SYSDATE)`;
const NOT_EXPIRED = `NOT (${IS_EXPIRED_DATE})`;

// SECURITY FIX: Strict verify only. No fallback secrets, no unsigned decode.
// Old code tried several hardcoded fallback secrets, then fell back to
// unsigned decode WITHOUT verifying the signature - anyone could forge a
// token with any email and getUserFromReq() would accept it.
// Now: JWT_SECRET from .env is required, one secret only, signature must verify.
// If JWT_SECRET is missing or the signature fails, return null (anonymous).
function getUserFromReq(req) {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
    if(!token) return null;
    const secret = process.env.JWT_SECRET;
    if(!secret) return null;
    try { return jwt.verify(token, secret); } catch(_) { return null; }
  } catch(_) { return null; }
}

function pickOrganizer(body) {
  const b = body || {};
  const pick = (...keys) => {
    for (const k of keys) { if (b[k] !== undefined && b[k] !== null && b[k] !== '') return b[k]; }
    return null;
  };
  const isOrgBen = b.is_organizer_beneficiary ?? b.IS_ORGANIZER_BENEFICIARY ?? b.isOrganizerBeneficiary ?? b.is_organizer_beneficiary_flag;
  const flag = (isOrgBen === true || isOrgBen === 1 || isOrgBen === '1' || String(isOrgBen).toLowerCase() === 'true') ? 1 : 0;
  let organizerName = pick('organizer_name','ORGANIZER_NAME','organizerName','organizer');
  let organizerTown = pick('organizer_town','ORGANIZER_TOWN','organizer_city','ORGANIZER_CITY','organizerTown','organizerCity');
  let organizerCountry = pick('organizer_country','ORGANIZER_COUNTRY','organizerCountry');
  let coorganizerName = pick('coorganizer_name','COORGANIZER_NAME','coOrganizer_name','coOrganizerName','co_organizer_name');
  let coorganizerTown = pick('coorganizer_town','COORGANIZER_TOWN','coorganizer_city','COORGANIZER_CITY','coOrganizerTown','coOrganizerCity');
  let coorganizerCountry = pick('coorganizer_country','COORGANIZER_COUNTRY','coOrganizerCountry');
  let beneficiaryName = pick('beneficiary_name','BENEFICIARY_NAME','beneficiaryName');
  let beneficiaryTown = pick('beneficiary_town','BENEFICIARY_TOWN','beneficiary_location','BENEFICIARY_LOCATION','beneficiaryTown','beneficiaryLocation','beneficiary_city');
  let beneficiaryCountry = pick('beneficiary_country','BENEFICIARY_COUNTRY','beneficiaryCountry');
  let beneficiaryType = pick('beneficiary_type','BENEFICIARY_TYPE','beneficiaryType');
  if (flag === 1) {
    if (!beneficiaryName && organizerName) beneficiaryName = organizerName;
    if (!beneficiaryTown && organizerTown) beneficiaryTown = organizerTown;
    if (!beneficiaryCountry && organizerCountry) beneficiaryCountry = organizerCountry;
    if (!beneficiaryType) beneficiaryType = 'Person';
  }
  return { organizerName, organizerTown, organizerCountry, coorganizerName, coorganizerTown, coorganizerCountry, beneficiaryName, beneficiaryTown, beneficiaryCountry, beneficiaryType, isOrganizerBeneficiary: flag };
}

router.get('/pending', async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    const r = await conn.execute(
      `SELECT * FROM ASKKIN.CAMPAIGNS WHERE LOWER(STATUS) LIKE '%pending%' ORDER BY CREATED_AT DESC`,
      {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    res.json({ status: 'success', campaigns: r.rows, count: r.rows.length });
  } catch (e) {
    console.error('PENDING ERROR', e);
    res.status(500).json({ error: e.message });
  } finally {
    if(conn){ try{ await conn.close(); }catch(_){} }
  }
});

router.post('/', async (req, res) => {
  let conn;
  try {
    const body = req.body || {};
    const user = getUserFromReq(req);
    const title = body.title || body.TITLE;
    const description = body.description || body.DESCRIPTION || body.story || body.STORY;
    const category = body.category || body.CATEGORY || 'General';
    const goalRaw = body.goal || body.GOAL || body.goal_display || body.GOAL_DISPLAY || body.targetAmount || body.TARGET_AMOUNT || 1000000;
    const goal = (()=>{ const str=String(goalRaw); const num=str.replace(/[^0-9.]/g,''); return Number(num)||0 })() || 1000000;
    const durationRaw = body.durationDays || body.DURATION_DAYS || body.duration_days || body.duration || body.DURATION || 30;
    const duration = (String(durationRaw).toLowerCase()==='ongoing' || durationRaw===0 || durationRaw==='0') ? 0 : (Number(durationRaw)||30);
    const isOngoing = body.isOngoing || body.IS_ONGOING || (String(category).includes('NGO') && (duration==0 || duration=='0')) ? 1 : 0;
    const finalDuration = isOngoing ? 0 : duration;
    const location = body.townCity || body.TOWN_CITY || body.town || body.TOWN || body.city || body.CITY || body.location || body.LOCATION || null;
    const image = body.image || body.IMAGE || null;
    const payoutMethod = body.payoutMethod || body.PAYOUT_METHOD || body.payout_method || body.payout_mode || body.PAYOUT_MODE || 'Mobile Money';
    const payoutProvider = body.payoutProvider || body.PAYOUT_PROVIDER || body.payout_provider || body.momoProvider || body.momo_provider || body.provider || null;
    const payoutProviderOther = body.payoutProviderOther || body.PAYOUT_PROVIDER_OTHER || body.payout_provider_other || null;
    const payoutMomoNumber = body.payoutMomoNumber || body.PAYOUT_MOMO_NUMBER || body.payout_momo_number || body.momoNumber || body.momo_number || body.payoutMomo || body.momo || body.payout_account || body.payout_momo_number || null;
    const payoutName = body.payoutName || body.PAYOUT_NAME || body.payout_name || body.payout_account_name || body.momoNames || body.momo_names || body.accountName || body.bankAccountName || body.bank_account_name || body.momoName || body.momo_name || null;
    const bankName = body.bankName || body.BANK_NAME || body.bank_name || body.bank || null;
    const bankAccountNumber = body.bankAccountNumber || body.BANK_ACCOUNT_NUMBER || body.bank_account_number || body.accountNumber || body.account_number || body.bankAccount || null;
    const bankAccountName = body.bankAccountName || body.BANK_ACCOUNT_NAME || body.bank_account_name || body.accountName || body.account_name || payoutName;
    const bankCountry = body.bankCountry || body.BANK_COUNTRY || body.bank_country || body.country || 'Uganda';
    const org = pickOrganizer(body);
    const postLinks = Array.isArray(body.videoLinks) ? body.videoLinks : (Array.isArray(body.VIDEO_LINKS) ? body.VIDEO_LINKS : []);
    const postYoutube = body.youtubeUrl || body.youtube_url || body.YOUTUBE_URL || postLinks.find((v)=>/youtube|youtu\.be/i.test(String(v))) || '';
    const postTiktok = body.tiktokUrl || body.tiktok_url || body.TIKTOK_URL || postLinks.find((v)=>/tiktok/i.test(String(v))) || '';
    if(!title) return res.status(400).json({ error: 'Title is required' });
    conn = await db.getConnection();
    let finalCreatorId = body.creatorId || body.creator_id || body.CREATOR_ID || (user ? (user.id || user.ID) : null) || null;
    if(!finalCreatorId && user && user.email) {
      try {
        const u = await conn.execute(`SELECT ID FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:email)`, { email: user.email }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        if(u.rows.length>0) finalCreatorId = u.rows[0].ID;
      } catch(_){}
    }
    const creatorName = body.creator_name || body.CREATOR_NAME || body.creatorName || body.fullName || body.FULL_NAME || body.momoNames || body.momo_names || null;
    if(!finalCreatorId) finalCreatorId = 'test-user';
    const id = body.id || body.ID || ('camp_' + Date.now() + Math.random().toString(36).slice(2,8));
    try {
      await conn.execute(
        `INSERT INTO ASKKIN.CAMPAIGNS (ID, TITLE, CATEGORY, DESCRIPTION, GOAL, RAISED, DURATION_DAYS, IS_ONGOING, CREATOR_ID, CREATED_AT, STATUS, IS_VERIFIED, DONOR_COUNT, IMAGE, TOWN_CITY, PAYOUT_METHOD, PAYOUT_PROVIDER, PAYOUT_MOMO_NUMBER, PAYOUT_NAME, BANK_NAME, BANK_ACCOUNT_NUMBER, BANK_ACCOUNT_NAME, ORGANIZER_NAME, ORGANIZER_TOWN, ORGANIZER_COUNTRY, COORGANIZER_NAME, COORGANIZER_TOWN, COORGANIZER_COUNTRY, BENEFICIARY_NAME, BENEFICIARY_TOWN, BENEFICIARY_COUNTRY, BENEFICIARY_TYPE, IS_ORGANIZER_BENEFICIARY) VALUES (:id, :title, :category, :description, :goal, 0, :durationDays, :isOngoing, :creatorId, SYSTIMESTAMP, 'pending', 0, 0, :image, :townCity, :payoutMethod, :payoutProvider, :payoutMomoNumber, :payoutName, :bankName, :bankAccountNumber, :bankAccountName, :organizerName, :organizerTown, :organizerCountry, :coorganizerName, :coorganizerTown, :coorganizerCountry, :beneficiaryName, :beneficiaryTown, :beneficiaryCountry, :beneficiaryType, :isOrganizerBeneficiary)`,
        { id, title, category, description, goal, durationDays: finalDuration, isOngoing, creatorId: finalCreatorId, image, townCity: location, payoutMethod, payoutProvider, payoutMomoNumber, payoutName, bankName, bankAccountNumber, bankAccountName, organizerName: org.organizerName, organizerTown: org.organizerTown, organizerCountry: org.organizerCountry, coorganizerName: org.coorganizerName, coorganizerTown: org.coorganizerTown, coorganizerCountry: org.coorganizerCountry, beneficiaryName: org.beneficiaryName, beneficiaryTown: org.beneficiaryTown, beneficiaryCountry: org.beneficiaryCountry, beneficiaryType: org.beneficiaryType, isOrganizerBeneficiary: org.isOrganizerBeneficiary },
        { autoCommit: true }
      );
      console.log(`[CREATE] ${id} - ${title} - owner ${creatorName} - payout ${payoutMethod} - MoMo ${payoutMomoNumber} - Bank ${bankAccountNumber} - Name ${payoutName}/${bankAccountName} - Duration ${finalDuration} - Goal ${goal}`);
    } catch(e1) {
      console.log('[CREATE] With payout failed:', e1.message, '- trying minimal with payout');
      try {
        await conn.execute(
          `INSERT INTO ASKKIN.CAMPAIGNS (ID, TITLE, CATEGORY, DESCRIPTION, GOAL, DURATION_DAYS, CREATOR_ID, CREATED_AT, STATUS, TOWN_CITY, PAYOUT_METHOD, PAYOUT_MOMO_NUMBER, PAYOUT_NAME, ORGANIZER_NAME, ORGANIZER_TOWN, ORGANIZER_COUNTRY, COORGANIZER_NAME, COORGANIZER_TOWN, COORGANIZER_COUNTRY, BENEFICIARY_NAME, BENEFICIARY_TOWN, BENEFICIARY_COUNTRY, BENEFICIARY_TYPE, IS_ORGANIZER_BENEFICIARY) VALUES (:id, :title, :category, :description, :goal, :durationDays, :creatorId, SYSTIMESTAMP, 'pending', :townCity, :payoutMethod, :payoutMomoNumber, :payoutName, :organizerName, :organizerTown, :organizerCountry, :coorganizerName, :coorganizerTown, :coorganizerCountry, :beneficiaryName, :beneficiaryTown, :beneficiaryCountry, :beneficiaryType, :isOrganizerBeneficiary)`,
          { id, title, category, description, goal, durationDays: finalDuration, creatorId: finalCreatorId, townCity: location, payoutMethod, payoutMomoNumber, payoutName, organizerName: org.organizerName, organizerTown: org.organizerTown, organizerCountry: org.organizerCountry, coorganizerName: org.coorganizerName, coorganizerTown: org.coorganizerTown, coorganizerCountry: org.coorganizerCountry, beneficiaryName: org.beneficiaryName, beneficiaryTown: org.beneficiaryTown, beneficiaryCountry: org.beneficiaryCountry, beneficiaryType: org.beneficiaryType, isOrganizerBeneficiary: org.isOrganizerBeneficiary },
          { autoCommit: true }
        );
      } catch(e2) {
        console.log('[CREATE] Minimal with payout failed:', e2.message, '- falling back to basic');
        await conn.execute(
          `INSERT INTO ASKKIN.CAMPAIGNS (ID, TITLE, CATEGORY, DESCRIPTION, GOAL, DURATION_DAYS, CREATOR_ID, CREATED_AT, STATUS, TOWN_CITY, ORGANIZER_NAME, ORGANIZER_TOWN, ORGANIZER_COUNTRY, COORGANIZER_NAME, COORGANIZER_TOWN, COORGANIZER_COUNTRY, BENEFICIARY_NAME, BENEFICIARY_TOWN, BENEFICIARY_COUNTRY, BENEFICIARY_TYPE, IS_ORGANIZER_BENEFICIARY) VALUES (:id, :title, :category, :description, :goal, :durationDays, :creatorId, SYSTIMESTAMP, 'pending', :townCity, :organizerName, :organizerTown, :organizerCountry, :coorganizerName, :coorganizerTown, :coorganizerCountry, :beneficiaryName, :beneficiaryTown, :beneficiaryCountry, :beneficiaryType, :isOrganizerBeneficiary)`,
          { id, title, category, description, goal, durationDays: finalDuration, creatorId: finalCreatorId, townCity: location, organizerName: org.organizerName, organizerTown: org.organizerTown, organizerCountry: org.organizerCountry, coorganizerName: org.coorganizerName, coorganizerTown: org.coorganizerTown, coorganizerCountry: org.coorganizerCountry, beneficiaryName: org.beneficiaryName, beneficiaryTown: org.beneficiaryTown, beneficiaryCountry: org.beneficiaryCountry, beneficiaryType: org.beneficiaryType, isOrganizerBeneficiary: org.isOrganizerBeneficiary },
          { autoCommit: true }
        );
      }
    }
    let postVideoStored = false;
    if (postYoutube || postTiktok) {
      try { await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET YOUTUBE_URL=:youtubeUrl, TIKTOK_URL=:tiktokUrl WHERE ID=:id`, { youtubeUrl: postYoutube || null, tiktokUrl: postTiktok || null, id }, { autoCommit: true }); postVideoStored = true; } catch (ve) { console.log('[CREATE] Video links not stored — YOUTUBE_URL/TIKTOK_URL column missing?', ve.message); }
    }
    res.json({ status: 'success', message: 'Campaign created pending verification', campaign: { ID: id, TITLE: title, STATUS: 'pending' }, id, videoStored: postVideoStored });
  } catch (e) {
    console.error('CREATE ERROR', e);
    res.status(500).json({ error: e.message });
  } finally {
    if(conn){ try{ await conn.close(); }catch(_){} }
  }
});

router.put('/:id', async (req, res) => {
  let conn;
  try {
    const id = req.params.id;
    const body = req.body || {};
    const title = body.title || body.TITLE;
    const description = body.description || body.DESCRIPTION || body.story || body.STORY;
    const category = body.category || body.CATEGORY;
    const goal = body.goal || body.GOAL;
    const durationDays = body.durationDays || body.DURATION_DAYS || body.duration;
    const isOngoing = body.isOngoing !== undefined ? (body.isOngoing ? 1 : 0) : (body.IS_ONGOING !== undefined ? Number(body.IS_ONGOING) : undefined);
    const townCity = body.townCity || body.TOWN_CITY || body.town || body.TOWN;
    const image = body.image || body.IMAGE;
    const payoutMethod = body.payoutMethod || body.PAYOUT_METHOD;
    const payoutProvider = body.payoutProvider || body.PAYOUT_PROVIDER;
    const payoutMomoNumber = body.payoutMomoNumber || body.PAYOUT_MOMO_NUMBER || body.momoNumber;
    const payoutName = body.payoutName || body.PAYOUT_NAME || body.bankAccountName;
    const bankName = body.bankName || body.BANK_NAME;
    const bankAccountNumber = body.bankAccountNumber || body.BANK_ACCOUNT_NUMBER;
    const bankAccountName = body.bankAccountName || body.BANK_ACCOUNT_NAME || payoutName;
    const bankCountry = body.bankCountry || body.BANK_COUNTRY;
    const org = pickOrganizer(body);
    const hasOrgField = (v) => v !== undefined;
    const linksArr = Array.isArray(body.videoLinks) ? body.videoLinks : (Array.isArray(body.VIDEO_LINKS) ? body.VIDEO_LINKS : []);
    const youtubeUrl = body.youtubeUrl || body.youtube_url || body.YOUTUBE_URL || linksArr.find((v)=>/youtube|youtu\.be/i.test(String(v))) || '';
    const tiktokUrl = body.tiktokUrl || body.tiktok_url || body.TIKTOK_URL || linksArr.find((v)=>/tiktok/i.test(String(v))) || '';
    conn = await db.getConnection();
    const updates = [];
    const binds = { id };
    if(title) { updates.push('TITLE=:title'); binds.title = title; }
    if(category) { updates.push('CATEGORY=:category'); binds.category = category; }
    if(description) { updates.push('DESCRIPTION=:description'); binds.description = description; }
    if(goal !== undefined) { updates.push('GOAL=:goal'); binds.goal = Number(goal); }
    if(durationDays !== undefined) { updates.push('DURATION_DAYS=:durationDays'); binds.durationDays = Number(durationDays); }
    if(isOngoing !== undefined) { updates.push('IS_ONGOING=:isOngoing'); binds.isOngoing = isOngoing; }
    if(townCity) { updates.push('TOWN_CITY=:townCity'); binds.townCity = townCity; }
    if(image) { updates.push('IMAGE=:image'); binds.image = image; }
    if(payoutMethod) { updates.push('PAYOUT_METHOD=:payoutMethod'); binds.payoutMethod = payoutMethod; }
    if(payoutProvider) { updates.push('PAYOUT_PROVIDER=:payoutProvider'); binds.payoutProvider = payoutProvider; }
    if(payoutMomoNumber) { updates.push('PAYOUT_MOMO_NUMBER=:payoutMomoNumber'); binds.payoutMomoNumber = payoutMomoNumber; }
    if(payoutName) { updates.push('PAYOUT_NAME=:payoutName'); binds.payoutName = payoutName; }
    if(bankName) { updates.push('BANK_NAME=:bankName'); binds.bankName = bankName; }
    if(bankAccountNumber) { updates.push('BANK_ACCOUNT_NUMBER=:bankAccountNumber'); binds.bankAccountNumber = bankAccountNumber; }
    if(bankAccountName) { updates.push('BANK_ACCOUNT_NAME=:bankAccountName'); binds.bankAccountName = bankAccountName; }
    if(bankCountry) { updates.push('BANK_COUNTRY=:bankCountry'); binds.bankCountry = bankCountry; }
    if(hasOrgField(body.organizer_name) || hasOrgField(body.ORGANIZER_NAME) || hasOrgField(body.organizerName)) { updates.push('ORGANIZER_NAME=:organizerName'); binds.organizerName = org.organizerName; }
    if(hasOrgField(body.organizer_town) || hasOrgField(body.ORGANIZER_TOWN) || hasOrgField(body.organizer_city) || hasOrgField(body.organizerTown)) { updates.push('ORGANIZER_TOWN=:organizerTown'); binds.organizerTown = org.organizerTown; }
    if(hasOrgField(body.organizer_country) || hasOrgField(body.ORGANIZER_COUNTRY) || hasOrgField(body.organizerCountry)) { updates.push('ORGANIZER_COUNTRY=:organizerCountry'); binds.organizerCountry = org.organizerCountry; }
    if(hasOrgField(body.coorganizer_name) || hasOrgField(body.COORGANIZER_NAME) || hasOrgField(body.coOrganizerName)) { updates.push('COORGANIZER_NAME=:coorganizerName'); binds.coorganizerName = org.coorganizerName; }
    if(hasOrgField(body.coorganizer_town) || hasOrgField(body.COORGANIZER_TOWN) || hasOrgField(body.coorganizer_city) || hasOrgField(body.coOrganizerTown)) { updates.push('COORGANIZER_TOWN=:coorganizerTown'); binds.coorganizerTown = org.coorganizerTown; }
    if(hasOrgField(body.coorganizer_country) || hasOrgField(body.COORGANIZER_COUNTRY) || hasOrgField(body.coOrganizerCountry)) { updates.push('COORGANIZER_COUNTRY=:coorganizerCountry'); binds.coorganizerCountry = org.coorganizerCountry; }
    if(hasOrgField(body.beneficiary_name) || hasOrgField(body.BENEFICIARY_NAME) || hasOrgField(body.beneficiaryName)) { updates.push('BENEFICIARY_NAME=:beneficiaryName'); binds.beneficiaryName = org.beneficiaryName; }
    if(hasOrgField(body.beneficiary_town) || hasOrgField(body.BENEFICIARY_TOWN) || hasOrgField(body.beneficiary_location) || hasOrgField(body.beneficiaryTown)) { updates.push('BENEFICIARY_TOWN=:beneficiaryTown'); binds.beneficiaryTown = org.beneficiaryTown; }
    if(hasOrgField(body.beneficiary_country) || hasOrgField(body.BENEFICIARY_COUNTRY) || hasOrgField(body.beneficiaryCountry)) { updates.push('BENEFICIARY_COUNTRY=:beneficiaryCountry'); binds.beneficiaryCountry = org.beneficiaryCountry; }
    if(hasOrgField(body.beneficiary_type) || hasOrgField(body.BENEFICIARY_TYPE) || hasOrgField(body.beneficiaryType)) { updates.push('BENEFICIARY_TYPE=:beneficiaryType'); binds.beneficiaryType = org.beneficiaryType; }
    if(hasOrgField(body.is_organizer_beneficiary) || hasOrgField(body.IS_ORGANIZER_BENEFICIARY) || hasOrgField(body.isOrganizerBeneficiary)) { updates.push('IS_ORGANIZER_BENEFICIARY=:isOrganizerBeneficiary'); binds.isOrganizerBeneficiary = org.isOrganizerBeneficiary; }
    const hasVideo = ('youtubeUrl' in body) || ('tiktokUrl' in body) || ('youtube_url' in body) || ('tiktok_url' in body) || ('YOUTUBE_URL' in body) || ('TIKTOK_URL' in body);
    if (updates.length === 0 && !hasVideo) return res.status(400).json({ error: 'No fields' });
    updates.push("STATUS='pending'");
    const query = `UPDATE ASKKIN.CAMPAIGNS SET ${updates.join(', ')} WHERE ID=:id`;
    const r = await conn.execute(query, binds, { autoCommit: true });
    let videoStored = false;
    if (hasVideo) {
      try {
        await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET YOUTUBE_URL=:youtubeUrl, TIKTOK_URL=:tiktokUrl WHERE ID=:id`, { youtubeUrl: youtubeUrl || null, tiktokUrl: tiktokUrl || null, id }, { autoCommit: true });
        videoStored = true;
      } catch (ve) {
        console.log('[UPDATE] Video links not stored — YOUTUBE_URL/TIKTOK_URL column missing?', ve.message);
      }
    }
    console.log(`[UPDATE] ${id} updated - ${r.rowsAffected} rows, videoStored=${videoStored}, youtube=${youtubeUrl ? 'yes' : 'no'}, tiktok=${tiktokUrl ? 'yes' : 'no'}`);
    res.json({ status: 'success', message: 'Updated and pending re-review', id, rowsAffected: r.rowsAffected, videoStored });
  } catch(e) {
    console.error('UPDATE ERROR', e);
    res.status(500).json({ error: e.message });
  } finally {
    if(conn){ try{ await conn.close(); }catch(_){} }
  }
});

router.delete('/:id', async (req, res) => {
  let conn;
  try {
    const id = req.params.id;
    conn = await db.getConnection();
    try{
      const d = await conn.execute(`SELECT COUNT(*) as CNT FROM ASKKIN.DONATIONS WHERE CAMPAIGN_ID=:id`, { id }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      if(d.rows[0].CNT > 0){
        return res.status(400).json({ error: 'Cannot delete - has donations. Use Close instead.' });
      }
    }catch(_){}
    const r = await conn.execute(`DELETE FROM ASKKIN.CAMPAIGNS WHERE ID=:id`, { id }, { autoCommit: true });
    if(r.rowsAffected===0) return res.status(404).json({ error: 'Campaign not found' });
    console.log(`[DELETE] ${id} deleted`);
    res.json({ status: 'success', message: 'Campaign deleted', id });
  } catch(e) {
    console.error('DELETE ERROR', e);
    res.status(500).json({ error: e.message });
  } finally {
    if(conn){ try{ await conn.close(); }catch(_){} }
  }
});

router.get('/', async (req, res) => {
  let conn;
  try {
    const { creator_id, user_id, creatorId, email, status } = req.query;
    const creatorFilter = creator_id || user_id || creatorId;
    conn = await db.getConnection();
    let query = `SELECT * FROM ASKKIN.CAMPAIGNS`;
    const binds = {};
    const whereClauses = [];
    if (creatorFilter) {
      whereClauses.push(`CREATOR_ID = :creatorId`);
      binds.creatorId = creatorFilter;
    }
    if (email) {
      const userResult = await conn.execute(`SELECT ID FROM ASKKIN.USERS WHERE LOWER(EMAIL)=LOWER(:email)`, { email }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      if (userResult.rows.length > 0) {
        whereClauses.push(`CREATOR_ID = :creatorIdFromEmail`);
        binds.creatorIdFromEmail = userResult.rows[0].ID;
      }
    }
    if (status) {
      const s = String(status).toLowerCase();
      if (s === 'live') whereClauses.push(`(LOWER(STATUS) IN ('live','approved')) AND ${NOT_EXPIRED}`);
      else if (s === 'pending') whereClauses.push("LOWER(STATUS) LIKE '%pending%'");
      else if (s === 'paused') whereClauses.push("LOWER(STATUS)='paused'");
      else if (s === 'expired') whereClauses.push(`(LOWER(STATUS)='expired' OR ((LOWER(STATUS) IN ('live','approved')) AND ${IS_EXPIRED_DATE}))`);
      else if (s === 'suspended') whereClauses.push("LOWER(STATUS)='suspended'");
    }
    if (whereClauses.length > 0) {
      query += ` WHERE ` + whereClauses.join(' AND ');
    }
    query += ` ORDER BY CREATED_AT DESC FETCH FIRST 100 ROWS ONLY`;
    const result = await conn.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { DESCRIPTION: { type: oracledb.STRING }, IMAGE: { type: oracledb.STRING }, STORY: { type: oracledb.STRING } } });
    try {
      const ids = result.rows.map(r => r.ID);
      if (ids.length) {
        const placeholders = ids.map((_, i) => `:id${i}`).join(',');
        const binds2 = {}; ids.forEach((id, i) => { binds2[`id${i}`] = id; });
        const cnt = await conn.execute(`SELECT CAMPAIGN_ID, COUNT(*) AS CNT FROM ASKKIN.DONATIONS WHERE CAMPAIGN_ID IN (${placeholders}) AND STATUS IN ('SUCCESS','COMPLETED') GROUP BY CAMPAIGN_ID`, binds2, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        const map = {}; cnt.rows.forEach(r => { map[String(r.CAMPAIGN_ID)] = Number(r.CNT || 0); });
        result.rows.forEach(r => { r.DONOR_COUNT = map[String(r.ID)] || 0; r.donorCount = r.DONOR_COUNT; });
      } else { result.rows.forEach(r => { r.DONOR_COUNT = 0; r.donorCount = 0; }); }
    } catch (e) { console.log('DONOR_COUNT live calc failed, keeping stored value:', e.message); }
    result.rows.forEach(r => { r.RECENT_DONORS = []; r.recentDonors = []; });
    result.rows.forEach(r => {
      if (typeof r.DESCRIPTION === 'string' && r.DESCRIPTION.length > 300) r.DESCRIPTION = r.DESCRIPTION.slice(0, 300) + '…';
      if (typeof r.description === 'string' && r.description.length > 300) r.description = r.description.slice(0, 300) + '…';
      if (r.STORY) r.STORY = '';
      if (r.story) r.story = '';
    });
    res.json({ status: 'success', campaigns: result.rows, count: result.rows.length });
  } catch (e) {
    console.error('GET ERROR', e);
    res.status(500).json({ error: e.message });
  } finally {
    if(conn){ try{ await conn.close(); }catch(_){} }
  }
});

router.get('/:id', async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    const r = await conn.execute(`SELECT * FROM ASKKIN.CAMPAIGNS WHERE ID = :id`, { id: req.params.id }, { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { DESCRIPTION: { type: oracledb.STRING }, IMAGE: { type: oracledb.STRING }, STORY: { type: oracledb.STRING } } });
    if (r.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    try {
      const cnt = await conn.execute(`SELECT COUNT(*) AS CNT FROM ASKKIN.DONATIONS WHERE CAMPAIGN_ID=:cid AND STATUS IN ('SUCCESS','COMPLETED')`, { cid: req.params.id }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      const n = Number(cnt.rows[0]?.CNT || 0); r.rows[0].DONOR_COUNT = n; r.rows[0].donorCount = n;
    } catch (e) { console.log('DONOR_COUNT single calc failed:', e.message); }
    try {
      const recent = await conn.execute(`SELECT DONOR_NAME, IS_ANONYMOUS FROM ASKKIN.DONATIONS WHERE CAMPAIGN_ID=:cid AND STATUS IN ('SUCCESS','COMPLETED') ORDER BY CREATED_AT DESC FETCH FIRST 3 ROWS ONLY`, { cid: req.params.id }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      r.rows[0].RECENT_DONORS = recent.rows.map(rr => { const anon = Number(rr.IS_ANONYMOUS || 0) === 1; const name = anon ? 'Anonymous' : (rr.DONOR_NAME || 'Anonymous'); const parts = name.trim().split(/\s+/); return { name: anon ? 'Anonymous' : name, initials: ((parts[0]?.[0] || 'A') + (parts[1]?.[0] || '')).toUpperCase(), anonymous: anon }; });
      r.rows[0].recentDonors = r.rows[0].RECENT_DONORS;
    } catch (e) { console.log('RECENT_DONORS single failed:', e.message); }
    res.json({ campaign: r.rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    if(conn){ try{ await conn.close(); }catch(_){} }
  }
});

module.exports = router;
