import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { digest,token } from './db.js';
import { edisonIssuer,radioOrigin } from './edison-sso.js';

const endpoint=edisonIssuer+'/account/radio/review';

// Single-instance Radio service, like the trial relay. Only EDISON gets a
// ticket. It can fetch one fixed message for one pending job. Tickets never
// travel through a URL, a browser, or the database.
export function createSuiteApprovalSender(origin,env=process.env,request=fetch) {
  if (origin!==radioOrigin || env.RADIO_SAAS_SUITE_APPROVALS!=='1') return;
  const pending=new Map();
  let health,until=0,online=false;
  function ready() {
    if (Date.now()>=until) {
      until=Date.now()+60000;
      health=request(endpoint,{method:'OPTIONS',redirect:'error',signal:AbortSignal.timeout(3500)})
        .then(r=>r.status===204 && r.headers.get('allow')?.split(/,\s*/).includes('POST')===true)
        .catch(()=>false).then(ok=>{ online=ok; return ok; });
    }
    return health;
  }
  function register(app) {
    void ready();
    const limit=rateLimit({windowMs:60000,limit:100,keyGenerator:()=>'approval-dispatch',
      standardHeaders:'draft-7',legacyHeaders:false});
    app.post('/approval-mail/dispatch',limit,express.json({limit:'1kb',inflate:false}),(req,res)=>{
      res.set('Cache-Control','no-store');
      const ticket=req.body?.ticket;
      if (req.headers.origin!==undefined || typeof ticket!=='string' || !/^[a-f0-9]{64}$/.test(ticket) ||
          Object.keys(req.body).length!==1) return res.sendStatus(403);
      const key=digest(ticket);
      const entry=pending.get(key);
      pending.delete(key);
      if (!entry || entry.deadline<=Date.now() || !entry.redeem()) return res.sendStatus(403);
      entry.claimed=true;
      res.json(entry.delivery);
    });
  }
  async function send(delivery,redeem) {
    const ticket=token();
    const key=digest(ticket);
    const entry={delivery,redeem,deadline:Date.now()+30000};
    pending.set(key,entry);
    try {
      const response=await request(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(55000),
        headers:{'content-type':'application/json'},body:JSON.stringify({ticket})});
      if (!entry.claimed || response.status!==204) throw new Error('Unconfirmed review email.');
    } catch {
      // After redemption the Suite may already have sent the email. Never
      // submit the recipient again on timeout, restart or provider change.
      until=0;
      online=false;
      throw Object.assign(new Error('Suite delivery unavailable.'),{temporary:!entry.claimed,uncertain:entry.claimed});
    } finally {
      pending.delete(key);
    }
  }
  return Object.assign(send,{ready,available:()=>online,register,channel:'suite'});
}
