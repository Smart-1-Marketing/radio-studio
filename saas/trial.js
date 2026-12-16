import express from 'express';
import { createHmac, randomInt } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { digest, token, transaction } from './db.js';
import { edisonIssuer, radioOrigin } from './edison-sso.js';
import { canRegister, trialAddress } from './trial-requests.js';
import { esc, welcome } from './views.js';

const minute = 60000;
const endpoint = edisonIssuer+'/account/radio/trial';
const normalize = text => typeof text==='string' ? text.trim().toLowerCase() : '';
const limit = (key,n) => rateLimit({windowMs:minute,limit:n,keyGenerator:()=>key,
  standardHeaders:'draft-7',legacyHeaders:false});

// EDISON can send only a message that this single-instance service initiated.
// The random ticket travels only between the two fixed origins, never in a
// browser or a URL. The mailbox and code are released once, in memory only.
export function registerTrialDispatch(app,origin,request=fetch) {
  if (origin!==radioOrigin) return null;
  const pending = new Map();
  app.post('/trial/dispatch',limit('trial-dispatch',80),
    express.json({limit:'1kb',inflate:false}),(req,res)=>{
      res.set('Cache-Control','no-store');
      const ticket = req.body?.ticket;
      if (req.headers.origin || typeof ticket!=='string' || !/^[a-f0-9]{64}$/.test(ticket))
        return res.sendStatus(403);
      const key = digest(ticket);
      const data = pending.get(key);
      pending.delete(key);
      if (!data || data.expires<=Date.now()) return res.sendStatus(403);
      data.claimed = true;
      res.json({email:data.email,code:data.code});
    });

  // Automatically offer operator invitations during an EDISON rollout.
  // Cache the route check across visitors, including concurrent requests.
  let available, nextCheck = 0;
  function ready() {
    if (Date.now()>=nextCheck) {
      nextCheck = Date.now()+minute;
      available = request(endpoint,{method:'OPTIONS',redirect:'error',signal:AbortSignal.timeout(3500)})
        .then(r=>r.ok && r.headers.get('allow')?.split(/,\s*/).includes('POST')).catch(()=>false);
    }
    return available;
  }
  async function send({to,code}) {
    const ticket = token();
    const key = digest(ticket);
    const entry = {email:to,code,expires:Date.now()+30_000};
    pending.set(key,entry);
    try {
      const response = await request(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(50_000),
        headers:{'content-type':'application/json'},body:JSON.stringify({ticket})});
      if (response.status!==204 || !entry.claimed) throw new Error('Trial email unavailable.');
    } catch (error) {
      available = Promise.resolve(false);
      nextCheck = Date.now()+minute;
      throw error;
    } finally {
      pending.delete(key);
    }
  }
  return {ready,send};
}

function manual(email='') {
  return `<p>Automatic email verification is temporarily unavailable. Request an invitation to set up your workspace.</p>
    <form action="/trial/request" method="post">
      <label>Work email<input type="email" required maxlength="254" autocomplete="email" name="email" value="${esc(email)}"></label>
      <button>Request an invitation</button>
    </form><p>Have a code? <a href="/join">Use your invitation</a></p>`;
}
const signIn = '<p>Already registered? <a href="/login">Sign in</a></p>';
function start(ready,email='',invalid=false) {
  return welcome('Start your free trial', (invalid?'<p role="alert">Check your email address and try again.</p>':'') + (ready ? `
    <p>Try the studio for 15 days. No card required and no automatic charge.</p>
    <form method="post" action="/trial">
      <label>Work email<input name="email" type="email" required maxlength="254" autocomplete="email" value="${esc(email)}"></label>
      <button>Send my code</button>
      <small>Smart 1 Suite will use your email to deliver a verification code and may create a contact for it.</small>
    </form><p>Already have a code? <a href="/trial/verify">Finish setup</a></p>` : manual(email))+signIn);
}
function verify(email,name='',error='') {
  return welcome('Verify your email', `
    <p>New to Radio Studio? Enter the 8-digit code from your email within 15 minutes.</p>
    ${error ? '<p class="sign-in-error" role="alert">'+esc(error)+'</p>' : ''}
    <form action="/trial/verify" method="post">
      <label>Work email<input name="email" type="email" value="${esc(email)}" required maxlength="254" autocomplete="username"></label>
      <label>Verification code<input name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" required autocomplete="one-time-code"></label>
      <label>Station or company name<input name="name" required maxlength="120" autocomplete="organization" value="${esc(name)}"></label>
      <label>Password (12 characters or more)<input name="password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label>
      <button>Start my 15-day trial</button>
    </form>
    <details><summary>Didn’t get a code?</summary>
      <p>Check spam, or <a href="/trial">request another code</a> after one minute. If a teammate invited you, use their link.</p>
      <form method="post" action="/trial/request">
        <label>Work email<input type="email" name="email" value="${esc(email)}" required maxlength="254"></label>
        <button>Request a manual invitation</button>
      </form>
    </details>${signIn}`);
}

export function registerTrials(app,{db,origin,validEmail,hashPassword,asyncRoute,sendTrial,relay,createOwner,sendSession}) {
  db.exec(`CREATE TABLE IF NOT EXISTS trial_codes(
    email TEXT PRIMARY KEY, hash TEXT, issued INTEGER NOT NULL, expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL, sends INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0
  )`);
  const ready = () => sendTrial ? true : relay?.ready();
  const send = sendTrial || relay?.send;
  // A database copy alone cannot be used to brute-force an eight-digit code.
  // In-flight codes expire on restart. Owners can request a fresh code.
  const key = token();
  const hash = (email,code) => createHmac('sha256',key).update(email+'\0'+code).digest('hex');
  const check = db.prepare('SELECT 1 FROM trial_codes WHERE email=? AND hash=? AND expires>? AND attempts<5 AND ready=1');
  app.get('/trial',limit('trial-page',180),asyncRoute(async(req,res)=>res.send(start(await ready()))));
  app.get('/trial/verify',(req,res)=>res.send(verify('')));
  app.post('/trial',limit('trial-mail',15),asyncRoute(async(req,res)=>{
    const email = trialAddress(req.body?.email,validEmail);
    const enabled = await ready();
    if (!email) return res.status(400).send(start(enabled,'',true));
    if (!enabled) return res.send(start(false,email));
    const now = Date.now();
    db.prepare('DELETE FROM trial_codes WHERE expires<=?').run(now);
    const prev = db.prepare('SELECT * FROM trial_codes WHERE email=?').get(email);
    if (canRegister(db,email) && !(prev && (prev.issued>now-minute || prev.attempts>=5 || prev.sends>=3))) {
      const code = String(randomInt(100_000_000)).padStart(8,'0');
      const proof = hash(email,code);
      db.prepare(`INSERT INTO trial_codes(email,hash,issued,expires,attempts,sends) VALUES (?,?,?,?,0,1)
        ON CONFLICT(email) DO UPDATE SET hash=excluded.hash,issued=excluded.issued,
        expires=excluded.expires,sends=sends+1,ready=0`).run(email,proof,now,now+15*minute);
      // Return the same screen promptly for new addresses, existing accounts
      // and outstanding team invites. Only a confirmed delivery activates it.
      void (async()=>{
        try {
          await send({to:email,code,url:origin+'/trial/verify'});
          db.prepare('UPDATE trial_codes SET ready=1 WHERE email=? AND hash=?').run(email,proof);
        } catch {
          db.prepare('UPDATE trial_codes SET hash=NULL WHERE email=? AND hash=?').run(email,proof);
        }
      })().catch(()=>console.warn('Unable to finalize a trial email.'));
    }
    res.send(verify(email));
  }));
  app.post('/trial/verify',limit('trial-verify',60),asyncRoute(async(req,res)=>{
    const email = trialAddress(req.body?.email,validEmail);
    const name = typeof req.body?.name==='string' ? req.body.name.trim() : '';
    const password = req.body?.password;
    const code = normalize(req.body?.code);
    const invalid = () => res.status(400).send(verify(email,name,'Check the email and latest code, or request a new one.'));
    if (!email || !/^[0-9]{8}$/.test(code)) return invalid();
    if (!name || name.length>120 || typeof password!=='string' || password.length<12 || password.length>256)
      return res.status(400).send(verify(email,name,'Enter your workspace name and a password of 12 to 256 characters.'));
    const proof = hash(email,code);
    if (!check.get(email,proof,Date.now())) {
      db.prepare('UPDATE trial_codes SET attempts=attempts+1 WHERE email=? AND attempts<5 AND ready=1').run(email);
      return invalid();
    }
    const credentials = await hashPassword(password);
    const session = transaction(db,()=>{
      if (!check.get(email,proof,Date.now()) || !canRegister(db,email)) return null;
      return createOwner(name,email,credentials);
    });
    if (!session) return invalid();
    sendSession(res,session,'/start?from=trial');
  }));
}
