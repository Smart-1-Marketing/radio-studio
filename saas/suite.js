import { createPublicKey, verify } from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { transaction } from './db.js';
import { canSubscribe } from './billing-store.js';
import { trialEnds, usageSnapshot } from './plans.js';
import { apply, fail, hex, offersFor, pair, snapshot, startCheckout, suiteLink, usage } from './suite-store.js';
import { suitePage } from './suite-view.js';
import { esc, page } from './views.js';

export function edisonAvailable(db,stationId) {
  return Boolean(stationId===undefined
    ? db.prepare('SELECT 1 FROM edison_capabilities LIMIT 1').get()
    : db.prepare('SELECT 1 FROM edison_capabilities WHERE station=?').get(stationId));
}

function exchange(db,raw,signature) {
  const data = JSON.parse(raw.toString('utf8'));
  const now = Date.now();
  if (!hex(data?.association) || !Number.isSafeInteger(data.timestamp) || Math.abs(now-data.timestamp)>120000 ||
      !['pair','read','apply'].includes(data.op) || !/^[a-f0-9]{128}$/.test(signature)) fail(403,'Invalid request.');
  let link;
  if (data.op!=='pair') {
    if (!Number.isSafeInteger(data.station)) fail(403,'Invalid workspace.');
    link = suiteLink(db,data.station);
    if (!link || link.association!==data.association) fail(410,'Disconnected.');
    if (link.contact!==data.contact || link.location!==data.location) fail(403,'Invalid customer.');
  }
  // A one-time operator authorization pins the per-workspace public key.
  // Subsequent requests never accept a key supplied by the caller.
  const pub = link ? link.publicKey : data.publicKey;
  if (!hex(pub)) fail(403,'Missing key.');
  const key = createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:Buffer.from(pub,'hex').toString('base64url')}});
  if (!verify(null,raw,key,Buffer.from(signature,'hex'))) fail(403,'Invalid signature.');
  return transaction(db,()=>{
    if (!link) link = pair(db,data,now);
    let result;
    if (data.op==='read') result = snapshot(db,link,data,now);
    if (data.op==='apply') apply(db,link,data,now);
    // Only a successful, signed pairing or fresh catalog sync advertises sign-in.
    // Rolling back the provider also revokes any dependent sign-in links.
    if (data.op==='pair' || data.op==='read') {
      if (data.edisonSignIn===true)
        db.prepare('INSERT OR IGNORE INTO edison_capabilities(station) VALUES(?)').run(link.station);
      else db.prepare('DELETE FROM edison_capabilities WHERE station=?').run(link.station);
    }
    return {association:link.association,station:link.station,usage:usage(db,link.station,now),...result};
  });
}

export function registerEdison(app,db) {
  // The sole server route accepts signed JSON, never a login session.
  const limit = rateLimit({windowMs:60000,limit:120,keyGenerator:()=> 'edison-sync',
    skipSuccessfulRequests:true,standardHeaders:'draft-7',legacyHeaders:false});
  app.post('/edison/v1',limit,express.raw({type:'application/json',limit:'16kb',inflate:false}),(req,res)=>{
    res.set('Cache-Control','no-store');
    if (req.headers.origin || !Buffer.isBuffer(req.body)) return res.sendStatus(403);
    try {
      res.json(exchange(db,req.body,req.get('X-Edison-Signature') || ''));
    } catch(error) {
      const status = error.status || (error instanceof SyntaxError ? 400 : 500);
      res.status(status).json({error:'Unable to complete EDISON request.'});
    }
  });
}

export function linkedBilling(db,station,link,features) {
  const ends = trialEnds(db,station.id);
  const subscription = station.subscription;
  const history = db.prepare(`SELECT kind,amount,revision,state,created,until FROM suite_orders
    WHERE station=? ORDER BY state='pending' DESC,created DESC LIMIT 12`).all(station.id);
  return suitePage(station,{...features,offers:offersFor(link),history,subscription,trialEnds:ends,
    usage:usageSnapshot(db,station.id),canSubscribe:canSubscribe(ends,subscription),linkedEmail:link.email,syncedAt:link.syncedAt});
}

export function suiteCheckout(db,req,res,features) {
  const {url,until} = startCheckout(db,req.station,req.body,features);
  // Navigate via a link so form-action stays restricted to known origins.
  res.set('Referrer-Policy','no-referrer').send(page('Smart 1 Suite checkout',`
    <section><h2>Complete your purchase</h2>
      <p>Pay with <strong>${esc(req.station.email)}</strong> in Smart 1 Suite before <strong>${new Date(until).toUTCString()}</strong>.
      After payment, return to Billing and allow a few minutes for confirmation.</p>
      <a class="button" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Continue to Smart 1 Suite</a>
      <p>Already paid? <a href="/billing">Check payment status</a></p>
    </section>`,req.station));
}
