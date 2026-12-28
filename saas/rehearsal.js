// Install a single private rehearsal on a separate database. It has no login,
// no mail sender, no access to production stations and no way to buy usage.
import { createDecipheriv } from 'node:crypto';
import { join } from 'node:path';
import { existsSync,rmSync } from 'node:fs';
import { Router } from 'express';
import { digest,openDatabase,token,transaction } from './db.js';
import { publicReviews } from './delivery.js';
import { initBranding } from './branding.js';
import { radioOrigin } from './edison-sso.js';

const hex=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const path=/^https:\/\/res\.cloudinary\.com\/smart1snap\/raw\/upload\/v\d+\/smart1-radio-studio\/rehearsal\/[A-Za-z0-9_-]{1,80}$/;
const week=7*86400000;

async function readMix(config,request) {
  const {url,key,mp3}=config;
  if (!hex(key) || !hex(mp3) || typeof url!=='string' || !path.test(url)) throw new Error();
  const r=await request(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if (!r.ok) throw new Error();
  const chunks=[];
  let length=0;
  for await (const part of r.body) {
    length+=part.length;
    if (length>1024*1024) throw new Error();
    chunks.push(part);
  }
  const data=Buffer.concat(chunks);
  const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),data.subarray(0,12));
  decipher.setAuthTag(data.subarray(-16));
  const audio=Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]);
  if (audio.length<1024 || digest(audio)!==mp3 || audio.toString('ascii',0,3)!=='ID3') throw new Error();
  return audio;
}

export async function rehearsal({origin,root,config,request=fetch}) {
  if (origin!==radioOrigin || !root) return;
  const folder=join(root,'approval-rehearsal');
  const existing=existsSync(join(folder,'workspaces.sqlite'));
  if (!config && !existing) return;
  const db=openDatabase(folder);
  let timer;
  const close=()=>{ clearTimeout(timer); if (db.isOpen) db.close(); };
  try {
    const router=Router();
    initBranding(db);
    publicReviews(router,db);
    let take=db.prepare('SELECT review,expires FROM takes WHERE spot=1').get();
    if (!take) {
      if (!config) { close(); return; }
      const item=JSON.parse(config);
      const {review,script,expires}=item;
      if (!hex(review) || !Number.isSafeInteger(expires) || expires<=Date.now() || expires>Date.now()+week ||
          typeof script!=='string' || !script.trim() || script.length>450) throw new Error();
      const audio=await readMix(item,request);
      transaction(db,()=>{
        db.exec("INSERT INTO stations VALUES(1,'Radio Studio · Test','qa@example.test','','')");
        db.exec("INSERT INTO clients VALUES(1,1,'Juniper Coffee')");
        db.prepare("INSERT INTO spots(id,station,client,title,brief,script,target) VALUES(1,1,1,'Juniper Coffee · Saturday for two','Fictional approval test',?,15)").run(script);
        db.prepare("INSERT INTO takes(spot,id,version,mime,audio,review,expires) VALUES(1,?,1,'audio/mpeg',?,?,?)")
          .run(token(),audio,review,expires);
      });
      take={review,expires};
    }
    const expire=()=>{
      close();
      for (const suffix of ['','-wal','-shm']) {
        try { rmSync(join(folder,'workspaces.sqlite'+suffix),{force:true}); }
        catch { console.error('Rehearsal cleanup pending.'); }
      }
    };
    if (take.expires<=Date.now()) { expire(); return; }
    timer=setTimeout(expire,take.expires-Date.now()).unref();
    // An independently keyed copy exercises the decision once, leaving the
    // inbox recipient free to approve or request a change on the real proof.
    let checking;
    async function verify(port) {
      const endpoint='http://127.0.0.1:'+port+'/review/';
      const get=(path,opts={})=>fetch(endpoint+path,{redirect:'manual',signal:AbortSignal.timeout(10000),...opts});
      const row=db.prepare('SELECT audio,decision FROM takes WHERE spot=1').get();
      if (row.decision) return;
      const key=token();
      checking=key;
      const id=token();
      const rehearsalSpot=transaction(db,()=>{
        const spot=db.prepare("INSERT INTO spots(station,client,title,brief,script,target) SELECT station,client,title,brief,script,target FROM spots WHERE id=1")
          .run().lastInsertRowid;
        db.prepare("INSERT INTO takes(spot,id,version,mime,audio,review,expires) VALUES(?,?,1,'audio/mpeg',?,?,?)")
          .run(spot,id,row.audio,key,Date.now()+60000);
        return spot;
      });
      try {
        const page=await get(take.review);
        const audio=await get(take.review+'/audio');
        const expected=Buffer.from(row.audio);
        if (!page.ok || !(await page.text()).includes('id="review-response"') ||
            !audio.ok || !expected.equals(Buffer.from(await audio.arrayBuffer()))) throw new Error();
        const locked=await get(take.review+'/download');
        await locked.body?.cancel();
        if (locked.status!==403) throw new Error();
        const accepted=await get(key,{method:'POST',headers:{origin},
          body:new URLSearchParams({decision:'approved',reviewer:'Radio Studio QA'})});
        await accepted.body?.cancel();
        const download=await get(key+'/download');
        if (accepted.status!==303 || download.status!==200 || !download.headers.get('content-disposition')?.startsWith('attachment') ||
            !expected.equals(Buffer.from(await download.arrayBuffer()))) throw new Error();
        return expected.length;
      } finally {
        checking=undefined;
        transaction(db,()=>{
          db.prepare('DELETE FROM takes WHERE id=?').run(id);
          db.prepare('DELETE FROM spots WHERE id=?').run(rehearsalSpot);
        });
      }
    }
    return {
      verify,
      close,
      route(req,res,next) {
        if (!db.isOpen || take.expires<=Date.now() || !req.path.startsWith('/review/')) return next();
        const key=req.path.split('/')[2];
        if (key!==take.review && key!==checking) return next();
        return router(req,res,next);
      }
    };
  } catch (err) { close(); throw err; }
}
