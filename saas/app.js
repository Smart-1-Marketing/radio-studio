import { registerCampaigns, campaignPanel } from './campaign.js';
import { registerApprovalMail } from './approval-mail.js';
import { registerDirector, applyDirection, directionNote } from './director.js';
import { publicEdisonVoice, stationEdisonVoice, edisonVoicePanel } from './edison-voice.js';
import { registerSpecClient } from './spec-client.js';
import { registerHomepage } from './homepage.js';
import { initBranding, registerBranding } from './branding.js';
import { registerApprovals } from './approvals.js';
import express from 'express';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { digest, token, transaction } from './db.js';
import { access, newSpot, editor, page, esc } from './views.js';
import { publicSnap, stationSnap, snapPanel } from './snap.js';
import { publicReviews, stationAudio, audioPanel, registerMicrophone } from './delivery.js';
import { stationRevisions, scriptHistory, revisionPanel, saveStudioScript, versionFields } from './revisions.js';
import { registerMixSave } from './mix-save.js';
import { registerResearch } from './research.js';
import { registerQuickstart, registerDemo } from './quickstart.js';
import { registerTrials, registerTrialDispatch } from './trial.js';
import { initTrialRequests, registerTrialRequests, canRegister } from './trial-requests.js';
import { registerUpdates } from './updates.js';
import { registerLibrary, initLibrary } from './library.js';
import { registerClientRoutes } from './clients.js';
import { initTeam, registerTeam, registerAcceptance, emailTaken } from './team.js';
import { registerRecovery, registerSecurity, account, hasRecoveryCode } from './recovery.js';
import { initPlans, registerPlans, quotaNotice, reserveUsage, startTrial, trialEnds } from './plans.js';
import { initOperator, registerOperator, isOperator } from './operator.js';
import { registerWebhook } from './billing-webhook.js';
import { registerEdison } from './suite.js';
import { edisonIssuer, edisonStatus, registerEdisonLink, registerEdisonLogin } from './edison-sso.js';
import { initSuite } from './suite-store.js';
import { registerBilling } from './billing.js';
import { initBilling, isPaid, subscriptionFor } from './billing-store.js';
import { toneById } from '../src/catalog.js';
import { estimateSeconds, normalizeForSpeech } from '../src/services/speech.js';

const derive = promisify(scrypt);
const editorTools = readFileSync(new URL('./editor-tools.js', import.meta.url), 'utf8');
const day = 86400000;
const cookie = 'radio_station_session';
const cookieOpts = { httpOnly: true, sameSite: 'lax', path: '/' };
const css = ['studio.css','billing.css','suite.css','quickstart.css','record.css','trial.css','production.css','client-studio.css','loudness.css','mix.css','research.css','branding.css','approvals.css','feedback.css','spec-client.css','director.css','campaign.css','approval-mail.css','edison-voice.css'].map(file=>readFileSync(new URL(file,import.meta.url),'utf8')).join('\n');
function reject(status, message) { throw Object.assign(new Error(message), { status }); }
function value(body, key, limit, optional = false) {
  const v = typeof body?.[key] === 'string' ? body[key].trim() : '';
  if ((!v && !optional) || v.length > limit) reject(400, 'Check the form fields and try again.');
  return v;
}
function validEmail(email) {
  if (typeof email !== 'string' || email.length>254 || /[\x00-\x20\x7f\s,;<>]/.test(email)) return false;
  const [local,domain,extra] = email.split('@');
  return Boolean(local && domain && extra===undefined && domain.includes('.') && domain.split('.').every(Boolean));
}
async function hashPassword(password) {
  if (typeof password!=='string' || password.length<12 || password.length>256)
    reject(400,'Enter a password of 12 to 256 characters.');
  const salt = randomBytes(16).toString('hex');
  return {salt,verifier:(await derive(password,salt,64)).toString('hex')};
}

export function createApp({ db, origin, rehearsal, writeScripts, researchBusiness, readHomepage, renderVoice, stockReads=renderVoice?['natural']:[], director, campaignWriter, edisonVoice, sendApprovalMail, sendReset, sendTrial, trialFetch, billing=null, edisonFetch }) {
  initTeam(db);
  initBilling(db);
  initSuite(db);
  initPlans(db);
  initOperator(db);
  initTrialRequests(db);
  const app = express();
  const secure = new URL(origin).protocol === 'https:';
  const attempts = new Map();
  app.disable('x-powered-by');
  // Server-to-server handlers authenticate independently of browser sessions.
  const relay = registerTrialDispatch(app,origin,trialFetch);
  sendApprovalMail?.register?.(app);
  registerEdison(app,db);
  const refreshPayments = registerWebhook(app,db,billing);
  app.use((req, res, next) => {
    const logo = /^\/(?:branding\/?$|review\/|listen\/|snap\/open\/?$)/i.test(req.path) ? ' data:' : '';
    const preview = /^\/(?:spots\/\d+|snap\/open|voice|voices)\/?$/i.test(req.path) ? ' blob:' : '';
    const stripeHosts = billing && /^\/billing\/?$/i.test(req.path) ? ' https://checkout.stripe.com https://billing.stripe.com' : '';
    const edisonHost = /^\/(login|security)\/?$/i.test(req.path) && edisonStatus(db,null,origin) ? ' '+edisonIssuer : '';
    res.set({'Cache-Control':'no-store','Referrer-Policy':'strict-origin',
      'X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src 'self'"+logo+"; font-src 'self'; media-src 'self'"+preview+"; script-src 'self'; connect-src 'self'; form-action 'self'"+stripeHosts+edisonHost+"; base-uri 'none'; frame-ancestors 'none'"});
    if (req.method === 'POST' && req.headers.origin !== origin) return res.sendStatus(403);
    next();
  });
  app.use(express.urlencoded({ extended:false, limit:'64kb', parameterLimit:16 }));
  app.get('/studio.css', (req, res) => res.type('css').send(css));
  for (const file of ['shell.js','audio-tools.js','review-tools.js','library-tools.js','loudness-tools.js','mix-tools.js','research-tools.js','branding-tools.js','approvals-tools.js','client-facts.js','client-facts-tools.js']) {
    const source = readFileSync(new URL(file,import.meta.url),'utf8');
    app.get('/'+file,(req,res)=>res.type('js').send(source));
  }
  for (const file of ['manrope.woff2','studio.webp','signal.svg']) {
    const data = readFileSync(new URL('./assets/'+file,import.meta.url));
    app.get('/assets/'+file,(req,res)=>res.set('Cache-Control','public, max-age=86400').type(file.split('.').pop()).send(data));
  }
  app.get('/healthz', (req, res) => res.json({ ok: db.prepare('SELECT 1 AS ok').get().ok === 1 }));
  initBranding(db);
  if (rehearsal) app.use(rehearsal.route);
  publicReviews(app, db);
  registerMicrophone(app);
  publicSnap(app,db);
  publicEdisonVoice(app,db,edisonVoice);
  registerDemo(app);
  app.get('/join', (req, res) => res.send(access(true)));
  app.get('/login', (req, res) => res.send(access(false,{
    edison:Boolean(edisonStatus(db,null,origin)),
    failed:req.query.edison==='failed',unlinked:req.query.edison==='unlinked'
  })));

  // Call within the transaction that verifies the sign-in method.
  function createSession(station,member,maxAge) {
    const raw = token();
    const hash = digest(raw);
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash, station, Date.now()+maxAge);
    if (member!==null) db.prepare('INSERT INTO member_sessions VALUES (?,?)').run(hash,member);
    return {raw,hash,maxAge};
  }
  function sendSession(res,{raw,maxAge},destination='/') {
    res.cookie(cookie,raw,{...cookieOpts,secure,maxAge}).redirect(303,destination);
  }
  function signIn(res,station,member=null,login) {
    const session = transaction(db,() => {
      if (login && account(db,login.email)?.verifier!==login.verifier) reject(401,'Sign in again with your current password.');
      return createSession(station,member,7*day);
    });
    sendSession(res,session);
  }
  const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req,res)).catch(next);
  const auth = {db,origin,signIn,hashPassword,validEmail,asyncRoute,sendReset};
  // Called only in the same transaction as a successful invitation or code check.
  function createOwner(name,email,{salt,verifier}) {
    db.prepare('DELETE FROM team_invites WHERE email=?').run(email);
    db.prepare('DELETE FROM trial_codes WHERE email=?').run(email);
    db.prepare('DELETE FROM trial_requests WHERE email=?').run(email);
    db.prepare('DELETE FROM invites WHERE hash IN (SELECT hash FROM trial_invitations WHERE email=?)').run(email);
    const id = db.prepare('INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,?,?)').run(name,email,salt,verifier).lastInsertRowid;
    startTrial(db,id);
    return createSession(id,null,7*day);
  }
  registerTrials(app,{...auth,relay,sendTrial,createOwner,sendSession});
  registerTrialRequests(app,auth);
  registerAcceptance(app,auth);
  registerRecovery(app,auth);
  app.post('/join', asyncRoute(async (req,res) => {
    const hash = digest(value(req.body,'invite',64));
    if (!db.prepare('SELECT 1 FROM invites WHERE hash=? AND expires>?').get(hash,Date.now())) reject(403,'This invitation is invalid or expired.');
    const name = value(req.body,'name',120);
    const email = value(req.body,'email',254).toLowerCase();
    if (!validEmail(email)) reject(400,'Enter a valid email address.');
    const credentials = await hashPassword(req.body.password);
    const session = transaction(db, () => {
      const bound = db.prepare('SELECT email FROM trial_invitations WHERE hash=?').get(hash);
      if (bound && (bound.email!==email || !canRegister(db,email)))
        reject(403,'Use the email on your invitation. If a teammate invited you, use their link.');
      if (!db.prepare('DELETE FROM invites WHERE hash=? AND expires>?').run(hash,Date.now()).changes) reject(403,'This invitation is invalid or expired.');
      if (emailTaken(db,email)) reject(409,'This email already belongs to a workspace.');
      return createOwner(name,email,credentials);
    });
    sendSession(res,session,'/start?from=trial');
  }));
  app.post('/login', asyncRoute(async (req,res) => {
    const email = value(req.body,'email',254).toLowerCase();
    const password = req.body.password;
    if (typeof password !== 'string' || password.length > 256) reject(400,'Check your password.');
    const now = Date.now();
    for (const [key,record] of attempts) if (record.until <= now) attempts.delete(key);
    const key = req.socket.remoteAddress;
    const attempt = attempts.get(key) || { count:0, until:now+60000 };
    attempts.set(key,attempt);
    if (++attempt.count > 30) reject(429,'Too many sign-in attempts. Try again in a minute.');
    const row = account(db,email);
    const proof = await derive(password,row?.salt || 'unregistered-account',64);
    if (!row || !/^[0-9a-f]{128}$/.test(row.verifier) || !timingSafeEqual(proof,Buffer.from(row.verifier,'hex'))) reject(401,'Check your email and password.');
    signIn(res,row.station,row.member,row);
  }));
  app.use((req,res,next) => {
    const raw = /(?:^|;\s*)radio_station_session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    req.sessionHash = digest(raw || '');
    next();
  });
  function sessionStation(hash) {
    const station = db.prepare(`SELECT s.id,s.name,COALESCE(m.email,s.email) AS email,ms.member AS memberId
      FROM sessions a JOIN stations s ON s.id=a.station
      LEFT JOIN member_sessions ms ON ms.hash=a.hash
      LEFT JOIN members m ON m.id=ms.member AND m.station=s.id
      WHERE a.hash=? AND a.expires>? AND (ms.member IS NULL OR m.id IS NOT NULL)`).get(hash,Date.now());
    if (station) station.role = station.memberId===null ? 'owner' : 'member';
    return station;
  }
  registerEdisonLogin(app,{...auth,edisonFetch,sessionStation,createSession,sendSession});
  app.use((req,res,next) => {
    const station = sessionStation(req.sessionHash);
    if (!station) return res.redirect(303,'/login');
    station.subscription = subscriptionFor(db,station.id);
    station.trialEnds = isPaid(station.subscription) ? null : trialEnds(db,station.id);
    station.expired = station.trialEnds!==null && station.trialEnds<=Date.now();
    if (req.path==='/') station.needsBackup = !hasRecoveryCode(db,station);
    req.station = station;
    next();
  });
  initLibrary(db);
  registerUpdates(app,db);
  app.post('/logout', (req,res) => {
    db.prepare('DELETE FROM sessions WHERE hash=?').run(req.sessionHash);
    res.clearCookie(cookie,{...cookieOpts,secure}).redirect(303,'/login');
  });
  app.get('/editor-tools.js',(req,res) => res.type('js').send(editorTools));
  registerSecurity(app,{...auth,edisonStatus});
  registerEdisonLink(app,{...auth,sessionStation,clearSession:res=>res.clearCookie(cookie,{...cookieOpts,secure})});
  registerTeam(app,auth);
  const paymentOptions = {db,origin,billing,asyncRoute,writing:Boolean(writeScripts || director),render:Boolean(renderVoice || edisonVoice)};
  registerBilling(app,{...paymentOptions,refreshPayments});
  registerPlans(app,{...paymentOptions,isOperator});
  registerOperator(app,db,origin);
  app.use((req,res,next) => {
    if (req.station.expired && req.method==='POST' && !/^\/(?:spots\/\d+\/(?:snap\/)?|(?:approvals|voices)\/\d+\/)revoke$/.test(req.path))
      reject(403,'Workspace access is paused. Check Usage to keep creating.');
    next();
  });
  registerBranding(app,db);
  registerApprovals(app,db,origin);
  registerClientRoutes(app, db);
  registerHomepage(app,{db,readHomepage,sessionStation});
  registerResearch(app,{db,researchBusiness});
  registerDirector(app,{db,director,sessionStation});
  registerQuickstart(app,{db,researchBusiness,director});
  app.get('/spots/new', (req,res) => {
    if (req.station.expired) return res.redirect(303,'/usage');
    const clients = db.prepare(`SELECT c.id,c.name,p.brief_notes FROM clients c
      LEFT JOIN client_profiles p ON p.client=c.id AND p.station=c.station
      WHERE c.station=? ORDER BY c.name COLLATE NOCASE`).all(req.station.id);
    res.send(newSpot(req.station,clients));
  });
  app.post('/spots', (req,res) => {
    const client = value(req.body,'client',32,true) || null;
    if (client && !db.prepare('SELECT 1 FROM clients WHERE station=? AND id=?').get(req.station.id,client)) reject(404,'Client unavailable.');
    const id = db.prepare('INSERT INTO spots(station,client,title,brief) VALUES (?,?,?,?)').run(req.station.id,client,value(req.body,'title',140),value(req.body,'brief',4000)).lastInsertRowid;
    res.redirect(303,'/spots/'+id);
  });
  app.param('id',(req,res,next,id) => {
    req.spot = db.prepare('SELECT * FROM spots WHERE station=? AND id=?').get(req.station.id,id);
    if (!req.spot) return res.sendStatus(404);
    next();
  });
  registerSpecClient(app,db);
  stationAudio(app, db, renderVoice, stockReads);
  registerMixSave(app,db);
  registerApprovalMail(app,{db,origin,sendApprovalMail,sessionStation});
  stationSnap(app,db,origin);
  stationEdisonVoice(app,db,origin,edisonVoice);
  stationRevisions(app, db);
  registerCampaigns(app,{db,writer:campaignWriter,sessionStation});
  registerLibrary(app, db);
  app.get('/spots/:id',(req,res) => {
    const mail=sendApprovalMail?.ready ? sendApprovalMail.available() && sendApprovalMail.channel : Boolean(sendApprovalMail);
    if (!req.spot.client && req.spot.version===1 && req.spot.brief.includes('\n') &&
        db.prepare('SELECT 1 FROM quickstart_requests WHERE station=? AND spot=?').get(req.station.id,req.spot.id)) {
      req.spot.advertiser=req.spot.brief.split('\n',1)[0].trim();
    }
    const options = db.prepare('SELECT options FROM writing_jobs WHERE spot=?').get(req.spot.id)?.options;
    const clients = db.prepare('SELECT id,name FROM clients WHERE station=? ORDER BY name COLLATE NOCASE').all(req.station.id);
    const recorded = Boolean(db.prepare('SELECT 1 FROM takes WHERE spot=?').get(req.spot.id));
    const brand = db.prepare('SELECT pronunciation,disclaimer,cta FROM client_brands WHERE station=? AND client=?').get(req.station.id,req.spot.client);
    if (!recorded) req.spot.parentAudio = db.prepare(`SELECT s.id,t.id AS take
      FROM spot_versions v JOIN spots s ON s.id=v.source JOIN takes t ON t.spot=s.id
      WHERE v.spot=? AND s.station=? AND s.script=? AND t.mime='audio/wav'
      AND NOT EXISTS(SELECT 1 FROM snap_receipts WHERE take=t.id)`).get(req.spot.id,req.station.id,req.spot.script);
    const version = db.prepare('SELECT edition,source FROM spot_versions WHERE spot=?').get(req.spot.id);
    const edition = version?.edition || 1;
    const kept=req.query.saved==='profile' && req.spot.client &&
      db.prepare('SELECT result FROM quickstart_profiles WHERE spot=?').get(req.spot.id)?.result;
    const message=kept==='saved'?'Spot saved. Your selected details are ready for future spots.':
      kept==='full'?'Spot saved. The client’s business facts are full, so your selections stayed with this spot.':
      'Spot saved. The client profile changed or already exists. Check the profile to add your selections.';
    const profileNotice=kept?`<p class="notice" role="status">${message} <a href="/clients/${req.spot.client}#brand">View client details</a></p>`:'';
    req.spot.direction=applyDirection(db,req.spot);
    req.spot.stockReads=stockReads;
    res.send(editor(req.station, req.spot, {
      campaign:campaignPanel(db,req.spot,req.station.expired,Boolean(campaignWriter)),
      direction:directionNote(req.spot.direction,stockReads),
      parentKey:version && req.query.saved==='script' ? digest(req.sessionHash+'-draft-'+version.source) : '',
      brand, edition, draftKey:digest(req.sessionHash+'-draft-'+req.spot.id),
      notice: req.station.expired ? '' : profileNotice+(quotaNotice(db,req.station.id,{writing:writeScripts && !options,render:Boolean((renderVoice || edisonVoice) && req.spot.script)}) || ''),
      clients, options: JSON.parse(options || '[]'), canWrite: Boolean(writeScripts),
      ...audioPanel(db,req.spot,origin,Boolean(renderVoice),req.station.expired,mail),
      snap:edisonVoicePanel(db,req.spot,recorded,req.station.expired,edisonVoice)+snapPanel(db,req.spot,recorded,req.station.expired),
      history:scriptHistory(db,req.spot),
      revisions: revisionPanel(db,req.spot,req.station.expired),
      fields: versionFields(req.spot), recorded, saved: req.query.saved === 'script'
    }));
  });
  app.get('/spots/:id/copy-sheet',(req,res)=>{
    const spot=req.spot;
    if (!spot.script) reject(404,'Save a script before printing it.');
    const client=db.prepare('SELECT name FROM clients WHERE station=? AND id=?').get(spot.station,spot.client);
    const edition=db.prepare('SELECT edition FROM spot_versions WHERE spot=?').get(spot.id)?.edition || 1;
    const estimate=estimateSeconds(normalizeForSpeech(spot.script).spoken);
    // Keep the printable view separate from the editor. Never include the brief,
    // previous edits, recording links, review notes or customer contact details.
    res.send(page(spot.title,`<article class="copy-sheet">
      <div class="print-tools"><a href="/spots/${spot.id}">Back to the spot</a>
        <button id="print-copy" class="button light" hidden>Print or save PDF</button></div>
      <p class="overline">${esc(req.station.name)} · ${esc(client?.name || 'Spec spot')}</p>
      <h1>${esc(spot.title)}</h1>
      <p class="sheet-meta">Version ${edition} · ${spot.target}s target · Estimated read ${estimate}s</p>
      <p class="copy">${esc(spot.script)}</p>
    </article>`,null,{library:true}));
  });
  app.post('/spots/:id/attach',(req,res) => {
    const client = value(req.body,'client',32);
    transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM clients WHERE station=? AND id=?').get(req.station.id,client)) reject(404,'Client unavailable.');
      const result = db.prepare('UPDATE spots SET client=? WHERE station=? AND id=? AND client IS NULL').run(client,req.station.id,req.spot.id);
      if (!result.changes) reject(409,'This spot already belongs to a client.');
    });
    res.redirect(303,'/spots/'+req.spot.id);
  });
  app.post('/spots/:id/script',(req,res) => {
    const script = value(req.body,'script',8000,true);
    if (req.body.snapshot !== undefined || req.body.request_id !== undefined) {
      const id = saveStudioScript(db,req,script);
      return res.redirect(303,'/spots/'+id+'?saved=script');
    }
    // A legacy form has no version-fork token. Never discard a saved take.
    if (req.spot.script!==script && db.prepare('SELECT 1 FROM takes WHERE spot=?').get(req.spot.id))
      reject(409,'Reopen this spot to save the changed script as a new version.');
    const result = db.prepare('UPDATE spots SET script=?,version=version+(script!=?) WHERE station=? AND id=? AND version=?')
      .run(script,script,req.station.id,req.spot.id,value(req.body,'version',20));
    if (!result.changes) reject(409,'This script changed in another tab. Reopen the spot before saving.');
    res.redirect(303,'/spots/'+req.spot.id);
  });
  app.post('/spots/:id/options',asyncRoute(async (req,res) => {
    if (!writeScripts) reject(503,'Script generation is unavailable.');
    const spot = req.spot;
    const client = db.prepare(`SELECT c.name,b.cta,b.tone,b.disclaimer FROM clients c
      LEFT JOIN client_brands b ON b.station=c.station AND b.client=c.id
      WHERE c.station=? AND c.id=?`).get(req.station.id,spot.client);
    const advertiser = client?.name || value(req.body,'advertiser',120);
    const disclaimer = client?.disclaimer || '';
    const started = Date.now();
    const generate = transaction(db, () => {
      const job = db.prepare('SELECT * FROM writing_jobs WHERE spot=?').get(spot.id);
      if (job?.options) return false;
      if (job && started-job.started < 300000) reject(409,'Scripts are being written. Reopen this spot shortly.');
      if (disclaimer && estimateSeconds(normalizeForSpeech(disclaimer).spoken)>=spot.target)
        reject(400,'The saved disclaimer alone fills this spot at a natural pace. Choose a longer spot or review the client’s disclaimer. No AI allowance was used.');
      reserveUsage(db,req.station.id,'writing',started);
      db.prepare('INSERT OR REPLACE INTO writing_jobs(spot,started) VALUES (?,?)').run(spot.id,started);
      return true;
    });
    if (generate) {
      const primary = client?.tone==='direct' ? 'bold' : client?.tone;
      const tones = [...new Set([primary,'conversational','playful','bold'].filter(Boolean))];
      const length = {15:'fifteen',30:'thirty',60:'sixty'}[spot.target];
      let options;
      try {
        options = await Promise.all(tones.map(async toneId => {
          const result = await writeScripts({
            target:spot.target, toneId, brand:{tone:primary},
            analysis:{summary:spot.brief,callToAction:client?.cta || ''},
            customer:{company:advertiser,disclaimer}
          });
          const draft = result?.[length]?.script;
          if (typeof draft !== 'string' || !draft.trim() || draft.includes('\0')) throw new Error('Incomplete draft');
          // Required copy is always included verbatim, even if the model skipped it.
          const script = disclaimer && !draft.includes(disclaimer) ? draft.trim()+'\n'+disclaimer : draft.trim();
          if (script.length>8000) throw new Error('Draft too long');
          return { label:toneById(toneId).label,script };
        }));
      } catch {
        db.prepare('DELETE FROM writing_jobs WHERE spot=? AND started=?').run(spot.id,started);
        reject(502,'The writer could not finish. Your saved script is safe. Try again or add your own.');
      }
      const saved = db.prepare('UPDATE writing_jobs SET options=? WHERE spot=? AND started=?')
        .run(JSON.stringify(options),spot.id,started);
      if (!saved.changes) reject(409,'This spot changed during writing. Reopen it to check the latest brief.');
    }
    res.redirect(303,'/spots/'+spot.id+'#script-options');
  }));
  app.use((err,req,res,next) => {
    const status = err.status || 500;
    if (req.path==='/start' && req.method==='POST' && req.get('Accept')==='application/json')
      return res.status(status).json({error:status<500 ? err.message : 'Unable to confirm the save. Try again.'});
    if (req.path.startsWith('/sso/edison/')) {
      const back = req.station ? '<a href="/security#edison">Back to Security</a>' : '<a href="/login">Back to sign in</a>';
      return res.status(status).send(page('EDISON sign-in',`<p role="alert">${esc(status<500 ? err.message : 'Please try again in a moment.')}</p>${back}`,req.station));
    }
    res.status(status).send(page('Radio Studio',`<p>${esc(status<500 || status===502 || status===503 ? err.message : 'Unable to save your work. Try again.')}</p>${req.station?.role==='owner' && req.path.startsWith('/billing')?'<p><a href="/billing">Back to Billing</a></p>':''}${req.station && (status===429 || req.station.expired)?'<p><a href="/usage">Check usage and access</a></p>':''}<a href="/">Return to workspace</a>`,req.station));
  });
  return app;
}
