
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const oracledb = require('oracledb');
const multer = require('multer');
const { anyRole } = require('../middleware/rbac');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5*1024*1024 } });

oracledb.fetchAsString = [ oracledb.CLOB ];

async function close(conn){ if(conn) try{ await conn.close(); }catch(_){} }

// Fix campaign image - updates IMAGE CLOB with clean base64
router.post('/:id/fix-image', anyRole, upload.single('image'), async (req,res)=>{
  let conn;
  try{
    const id = req.params.id;
    if(!req.file){ return res.status(400).json({ error:'No image file' }); }
    const b64 = req.file.buffer.toString('base64');
    conn = await db.getConnection();
    await conn.execute(`UPDATE ASKKIN.CAMPAIGNS SET IMAGE=:img WHERE ID=:id`, {img: b64, id}, {autoCommit:true});
    console.log(`Fixed image for campaign ${id} - ${b64.length} chars`);
    res.json({ status:'success', message:'Image fixed', length: b64.length });
  }catch(e){ console.error('fix-image error', e); res.status(500).json({ error:e.message }); } finally{ if(conn) await close(conn); }
});

module.exports = router;

