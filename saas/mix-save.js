import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { token, transaction } from './db.js';
import { createEdition } from './revisions.js';
import { isExpired, requireAudioSpace } from './plans.js';

function fail(status,message) { throw Object.assign(new Error(message),{status}); }

// Local renderer outputs canonical PCM. Never accept a compressed stream,
// extra metadata, mismatched length, or a take beyond the recorder limit.
function mixedWav(data) {
  if (!Buffer.isBuffer(data) || data.length<=44) return false;
  const channels=data.readUInt16LE(22);
  const frames=(data.length-44)/(channels*2);
  return data.toString('latin1',0,4)==='RIFF' && data.readUInt32LE(4)===data.length-8 &&
    data.toString('latin1',8,16)==='WAVEfmt ' && data.readUInt32LE(16)===16 &&
    data.readUInt16LE(20)===1 && [1,2].includes(channels) &&
    data.readUInt32LE(24)===48000 && data.readUInt32LE(28)===96000*channels &&
    data.readUInt16LE(32)===channels*2 && data.readUInt16LE(34)===16 &&
    data.toString('latin1',36,40)==='data' && data.readUInt32LE(40)===data.length-44 &&
    Number.isInteger(frames) && frames<=90*48000;
}

export function registerMixSave(app,db) {
  db.exec(`CREATE TABLE IF NOT EXISTS mixed_recordings(
    take TEXT PRIMARY KEY REFERENCES takes(id) ON DELETE CASCADE,
    source TEXT NOT NULL
  )`);
  const limit=rateLimit({windowMs:60000,limit:20,keyGenerator:req=>String(req.station.id),
    standardHeaders:'draft-7',legacyHeaders:false});
  const upload=express.raw({type:'audio/wav',limit:12*1024*1024,inflate:false});
  app.post('/spots/:id/mix',limit,upload,(req,res,next)=>{
    const {take,version,request_id:id}=req.query;
    if (![take,version,id].every(v=>typeof v==='string') || !/^[a-f0-9]{64}$/.test(id) ||
        !/^[a-f0-9]{64}$/.test(take) || !mixedWav(req.body))
      return res.status(400).json({error:'Prepare a new 48 kHz mix of up to 90 seconds.'});
    const station=req.station.id;
    const hash=createHash('sha256').update(JSON.stringify(['mix',take,version])).update(req.body).digest('hex');
    try {
      const saved=transaction(db,()=>{
        if (isExpired(db,station) || !db.prepare('SELECT 1 FROM sessions WHERE station=? AND hash=? AND expires>?')
          .get(station,req.sessionHash,Date.now())) fail(403,'Check your workspace access. You can download a local copy.');
        const prior=db.prepare('SELECT spot,fingerprint FROM spot_versions WHERE source=? AND request_id=?').get(req.spot.id,id);
        if (prior) {
          if (prior.fingerprint!==hash) fail(409,'This request already saved a different version.');
          return {id:prior.spot,created:false};
        }
        const spot=db.prepare(`SELECT s.* FROM spots s JOIN takes t ON t.spot=s.id AND t.version=s.version
          WHERE s.station=? AND s.id=? AND t.id=?
          AND NOT EXISTS(SELECT 1 FROM snap_receipts WHERE take=t.id)
          AND NOT EXISTS(SELECT 1 FROM mixed_recordings WHERE take=t.id)`).get(station,req.spot.id,take);
        if (!spot || String(spot.version)!==version || spot.client!==req.spot.client)
          fail(409,'Open the original studio voice take and prepare the mix again.');
        // A mix uses additional space. Do not subtract or replace the original.
        requireAudioSpace(db,station,null,req.body.length);
        const edition=createEdition(db,spot,{},id,hash);
        const recording=token();
        db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES (?,?,1,'audio/wav',?)").run(edition,recording,req.body);
        db.prepare('INSERT INTO mixed_recordings VALUES (?,?)').run(recording,take);
        return {id:edition,created:true};
      });
      res.status(saved.created?201:200).json({url:'/spots/'+saved.id+'#recording'});
    } catch(e) {
      if (e.status) return res.status(e.status).json({error:e.message});
      next(e);
    }
  });
}
