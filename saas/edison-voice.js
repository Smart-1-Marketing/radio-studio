import express from 'express';
import { readFileSync } from 'node:fs';
import { rateLimit } from 'express-rate-limit';
import { digest, token, transaction } from './db.js';
import { isExpired, requireAudioSpace, reserveUsage } from './plans.js';
import { validWav } from './delivery.js';
import { esc, page } from './views.js';
import { icon } from './icons.js';
import { qrLink } from './handoff.js';
import { normalizeForSpeech } from '../src/services/speech.js';
export { createEdisonVoice } from './edison-voice-provider.js';

const day=86400000;
const hex=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const id=value=>typeof value==='string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const usage='one AI voice attempt';
const consent='edison-voice-v1';
const previewLine='This is an AI preview of my voice. Clear skies, a fresh start, and a little time for the things I love.';
const passage=`I am recording my own voice for a private AI preview. I will decide whether to approve it after I listen.

Early in the morning, I like to take the long way into town. The air feels cool, the bakery lights are on, and someone is already setting up tables outside.

Have you ever noticed how one familiar sound can bring back a whole day? For me, it’s the little bell above the door. I push it open, step inside, and hear a cheerful, “Good morning!”

Today, I’m picking up three fresh rolls, a jar of local honey, and a surprise for a friend. What’s the surprise? I’ll let you guess.

When the clock strikes nine, the square fills with voices. I slow down, take a breath, and smile. I’m glad I came this way.`;
const voiceJs=readFileSync(new URL('./edison-voice-tools.js',import.meta.url),'utf8');
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
const route=action=>(req,res,next)=>Promise.resolve().then(()=>action(req,res)).catch(next);

export function publicEdisonVoice(app,db,provider) {
  db.exec(`CREATE TABLE IF NOT EXISTS edison_voices(
    id INTEGER PRIMARY KEY, station INTEGER NOT NULL, client INTEGER NOT NULL,
    studio TEXT NOT NULL, advertiser TEXT NOT NULL, speaker TEXT NOT NULL,
    credential TEXT UNIQUE, state TEXT NOT NULL, created INTEGER NOT NULL,
    deadline INTEGER NOT NULL, days INTEGER NOT NULL, consent TEXT, consented INTEGER,
    reference TEXT, remote TEXT UNIQUE, preview BLOB, listened TEXT, approved INTEGER, activated INTEGER, expires INTEGER,
    revoked INTEGER, removed INTEGER, reason TEXT,
    FOREIGN KEY(station,client) REFERENCES clients(station,id)
  );
  CREATE INDEX IF NOT EXISTS edison_voice_workspace ON edison_voices(station,client,state);
  CREATE TABLE IF NOT EXISTS edison_voice_takes(
    take TEXT PRIMARY KEY REFERENCES takes(id) ON DELETE CASCADE,
    voice INTEGER NOT NULL REFERENCES edison_voices(id), rendered INTEGER NOT NULL
  );`);
  app.get('/edison-voice-tools.js',(req,res)=>res.type('js').send(voiceJs));
  installSpeaker(app,db,provider);
}

export function stationEdisonVoice(app,db,origin,provider) {
  installLibrary(app,db,origin,provider);
}

export function edisonVoicePanel(db,spot,recorded,expired,provider) {
  if (!spot.client || !spot.script) return '';
  if (recorded) {
    const receipt=db.prepare(`SELECT v.speaker FROM edison_voice_takes r JOIN edison_voices v ON v.id=r.voice
      JOIN takes t ON t.id=r.take WHERE t.spot=? AND v.station=? AND v.client=?`).get(spot.id,spot.station,spot.client);
    return receipt?`<p class="notice">Edison Voice · AI narration by permission of ${esc(receipt.speaker)}</p>`:'';
  }
  if (expired || !provider) return '';
  const voices=db.prepare(`SELECT v.id,v.speaker,v.expires FROM edison_voices v
    JOIN clients c ON v.client=c.id AND v.advertiser=c.name JOIN stations s ON v.station=s.id AND s.name=v.studio
    WHERE v.station=? AND v.client=? AND v.state='active' AND v.expires>? ORDER BY v.speaker`).all(spot.station,spot.client,Date.now());
  const path='/voices?client='+spot.client;
  if (!voices.length) return `<p class="ev-entry"><a href="${path}">${icon('mic',16)} Edison Voice</a> · Invite a speaker for future spots.</p>`;
  return `<section id="edison-take" class="ev"><h2>${icon('sound')} Edison Voice</h2>
    <form action="/spots/${spot.id}/edison-voice" method="post">
      <input type="hidden" name="version" value="${spot.version}">
      <label>Approved voice<select name="voice">${voices.map(v=>`<option value="${v.id}">${esc(v.speaker)}</option>`).join('')}</select></label>
      <details><summary>Advanced options</summary><label>Reading pace<select name="pace">
        <option value="1">Natural</option><option value="0.9">Relaxed</option><option value="1.1">Brisk</option>
      </select></label></details>
      <p>Uses the saved script and ${usage}. <a href="${path}">Manage voices</a></p>
      <button>Create voiceover ${icon('arrow')}</button><small role="status"></small>
    </form><script type="module" src="/edison-voice-tools.js"></script></section>`;
}

const closed='This Edison Voice invitation is closed. Ask the studio for a new link.';
const unavailable='Edison Voice is unavailable. Contact the studio before trying again.';
const lowerLimit=30;
const previewLimit=512*1024;
const tools='<script type="module" src="/edison-voice-tools.js"></script>';
const date=time=>new Date(time).toISOString().slice(0,10);
const providerRequired=provider=>{ if (!provider) fail(503,unavailable); };

// Retire the local permission first. Provider outages must never allow another
// render. The provider reference survives a lost response until reconciliation.
function retire(db,voice,reason) {
  db.prepare(`UPDATE edison_voices SET state='revoked',revoked=?,reason=?,preview=NULL,listened=NULL,credential=NULL
    WHERE id=? AND state!='revoked'`).run(Date.now(),reason,voice);
}

function expire(db) {
  const now=Date.now();
  db.prepare(`UPDATE edison_voices AS v SET state='revoked',revoked=?,credential=NULL,preview=NULL,listened=NULL,
    reason='Permission ended' WHERE state!='revoked' AND (
      (state='active' AND expires<=?) OR
      (state!='active' AND deadline<=?) OR
      (state='building' AND consented<=?) OR
      NOT EXISTS(SELECT 1 FROM clients c JOIN stations s ON c.station=s.id
        WHERE c.id=v.client AND c.name=v.advertiser AND s.name=v.studio))`).run(now,now,now,now-5*60_000);
}

const deleting=new WeakMap();
async function removeRemote(db,provider,id) {
  if (!provider) return;
  const voice=db.prepare("SELECT remote,reference,consented FROM edison_voices WHERE id=? AND state='revoked' AND reference IS NOT NULL").get(id);
  if (!voice) return;
  if (!deleting.has(db)) deleting.set(db,new Set());
  const inflight=deleting.get(db);
  if (inflight.has(id)) return;
  inflight.add(id);
  try {
    // When the create reply was lost, reconcile the opaque name before
    // deleting. Allow time for an in-flight creation or search indexing.
    if (!voice.remote) {
      if (!provider.find || voice.consented>Date.now()-5*60_000) return;
      voice.remote=await provider.find(voice.reference);
      if (!voice.remote && voice.consented>Date.now()-day) return;
    }
    if (voice.remote) await provider.remove(voice.remote);
    db.prepare("UPDATE edison_voices SET removed=?,remote=NULL,reference=NULL WHERE id=? AND reference=? AND state='revoked'")
      .run(Date.now(),id,voice.reference);
  } catch { /* A pending deletion stays disabled and will be retried. */ }
  finally { inflight.delete(id); }
}

export async function cleanEdisonVoice(db,provider) {
  expire(db);
  const pending=db.prepare("SELECT id FROM edison_voices WHERE state='revoked' AND reference IS NOT NULL").all();
  for (const row of pending) await removeRemote(db,provider,row.id);
}

function validReading(bytes) {
  // Accept only the microphone format. No arbitrary metadata or auxiliary chunks.
  if (!validWav(bytes) || bytes.toString('latin1',12,16)!=='fmt ' || bytes.readUInt32LE(16)!==16 ||
      bytes.readUInt16LE(22)!==1 || bytes.readUInt16LE(34)!==16 ||
      bytes.toString('latin1',36,40)!=='data' || bytes.readUInt32LE(40)!==bytes.length-44) return false;
  const rate=bytes.readUInt32LE(24);
  if (![44100,48000].includes(rate) || bytes.length<44+lowerLimit*rate*2 || bytes.length>44+90*rate*2) return false;
  // A simple silence check, not speaker identification.
  let audible=0;
  for (let i=44;i<bytes.length;i+=8) if (Math.abs(bytes.readInt16LE(i))>180) audible++;
  return audible>rate/4;
}

function recorder(practice) {
  return `<div id="ev-mic">
    <div class="ev-console">
      <div class="ev-line"><b id="ev-stage">Ready to record</b><span><span id="ev-time">0:00</span> / 1:30</span></div>
      <div id="ev-read" tabindex="0" aria-label="Read this passage">${esc(practice?passage.slice(passage.indexOf('Early')):passage)}</div>
      <meter id="ev-level" min="0" max="1" value="0" aria-label="Microphone level"></meter>
      <div class="ev-line"><button id="ev-record" class="button light" type="button">${icon('mic')} Start recording</button>
      <span>30–90 seconds</span></div>
    </div>
    <p id="ev-message" role="status">Find a quiet room. Read at your natural pace, with a few pauses.</p>
    <div id="ev-local" hidden>
      <audio controls aria-label="Your microphone recording"></audio>
      <button class="quiet" type="button" id="ev-retake">Record again</button>
    </div>
  </div>`;
}

function speakerPage() {
  return page('Edison Voice',`<section class="ev ev-phone" id="ev-speaker">
    <p role="status" id="ev-status">Opening your private invitation…</p>
    <noscript>Enable JavaScript to use this private invitation.</noscript>
    <div hidden id="ev-identity">
      <p class="eyebrow" id="ev-studio"></p>
      <h2>Hi, <span id="ev-person"></span></h2>
      <p id="ev-scope"></p>
    </div>
    <div hidden id="ev-intro">
      <p>With your permission, ElevenLabs will create an AI copy of your voice. First listen to your recording. Then decide whether to create a private preview.</p>
      <details><summary>Privacy and withdrawal</summary><p>Your microphone recording stays on this device until you request a preview. Radio Studio sends it to ElevenLabs for voice cloning and does not save the original. ElevenLabs processes the audio under the studio’s provider agreement. The studio stores your name, permission record and a temporary AI preview. You can decline or withdraw permission to stop future use and request voice deletion. Existing spots stay with the studio.</p></details>
      ${recorder(false)}
      <form hidden id="ev-create">
        <label>Type your name as shown above<input name="speaker" autocomplete="name" maxlength="80" required></label>
        <label class="ev-check"><input type="checkbox" required name="adult">I’m at least 18 and I recorded my own voice on this page.</label>
        <label class="ev-check"><input type="checkbox" required name="agree">I consent to sending my recording to ElevenLabs to clone my voice for a private preview. The studio needs my separate approval to use it in commercials.</label>
        <button>Create private preview ${icon('arrow')}</button>
      </form>
    </div>
    <div hidden id="ev-preview">
      <h3>Listen to your AI voice</h3>
      <p>${esc(previewLine)}</p>
      <audio id="ev-sample" controls aria-label="Your AI preview"></audio>
      <form id="ev-approve">
        <label class="ev-check"><input type="checkbox" required>I listened and authorize the studio above to use this AI voice for the named business and period only. I understand that existing recordings will remain if I withdraw permission.</label>
        <button disabled>Approve my voice</button>
      </form>
    </div>
    <div hidden id="ev-manage">
      <p>Keep this personal link to withdraw permission later. Anyone who has it can manage your voice.</p>
      <button type="button" class="quiet" id="ev-copy">${icon('copy')} Copy my private link</button>
      <input id="ev-link" readonly hidden aria-label="Private permission link">
    </div>
    <p role="status" id="ev-result"></p>
    <details id="ev-stop" hidden><summary>Withdraw permission</summary>
      <p>This stops new use immediately and requests deletion of your AI voice from ElevenLabs. Existing recordings and a record of your permission stay with the studio.</p>
      <button type="button" id="ev-revoke">Withdraw and delete voice</button>
    </details>
  </section>${tools}`);
}

function installSpeaker(app,db,provider) {
  // Keep retiring permissions and clearing previews even while cloning is disabled.
  const sweep=()=>cleanEdisonVoice(db,provider).catch(()=>console.error('Edison Voice cleanup requires attention.'));
  expire(db);
  if (provider?.scheduled) sweep();
  const cleanup=setInterval(()=>{
    if (!db.isOpen) return clearInterval(cleanup);
    sweep();
  },10*60_000);
  cleanup.unref();
  const limit=rateLimit({windowMs:60000,limit:150,keyGenerator:()=> 'edison-speaker',
    standardHeaders:'draft-7',legacyHeaders:false});
  function privatePage(req,res,next) {
    res.set({'X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
    next();
  }
  function lookup(req) {
    const key=req.get('X-Voice-Key');
    if (!hex(key)) fail(410,closed);
    expire(db);
    const voice=db.prepare('SELECT * FROM edison_voices WHERE credential=?').get(digest(key));
    if (!voice || voice.state==='revoked') fail(410,closed);
    return voice;
  }
  function summary(voice) {
    const {studio,speaker,advertiser,days,state,deadline,expires}=voice;
    return {studio,speaker,advertiser,days,state,deadline,expires};
  }
  function ready(req,state) {
    providerRequired(provider);
    const voice=lookup(req);
    if (isExpired(db,voice.station)) fail(403,'Ask the studio to restore access before continuing.');
    if (voice.state!==state) fail(409,'Refresh your private link to see the current step.');
    return voice;
  }
  app.get('/voice',privatePage,(req,res)=>res.send(req.query.practice==='1'?
    page('Practice with Edison Voice',`<section class="ev ev-phone">
      <p>Read the passage and listen back. Your audio stays on this device and clears when you leave.</p>
      ${recorder(true)}
      <a href="/voices">Back to Edison Voice</a>
    </section>${tools}`):speakerPage()));
  app.post('/voice/open',limit,privatePage,(req,res)=>res.json(summary(lookup(req))));
  app.post('/voice/reading',limit,privatePage,(req,res,next)=>{
    if (req.get('X-Voice-Consent')!==consent || !hex(req.get('X-Voice-Personal')) ||
        req.get('X-Voice-Key')===req.get('X-Voice-Personal')) fail(403,'Confirm both permissions before recording.');
    ready(req,'invited');
    next();
  },express.raw({type:'audio/wav',limit:44+90*48000*2,inflate:false}),route(async(req,res)=>{
    if (!validReading(req.body)) fail(400,'Record 30 to 90 seconds of clear speech and try again.');
    let signer;
    try { signer=decodeURIComponent(req.get('X-Voice-Name') || '').trim(); } catch { fail(400,'Check your name.'); }
    const reference=token().slice(0,32);
    const voice=transaction(db,()=>{
      const v=ready(req,'invited');
      if (signer!==v.speaker) fail(403,'Confirm your name as shown in the invitation.');
      // Leave the invitation and allowance intact if the studio is already full.
      // Check actual bytes again after synthesis in case another upload finishes.
      requireAudioSpace(db,v.station,null,previewLimit);
      reserveUsage(db,v.station,'render');
      // Move control from the studio invitation to a speaker-only credential
      // before contacting the provider. Never persist the microphone bytes.
      db.prepare(`UPDATE edison_voices SET state='building',consent=?,consented=?,credential=?,reference=? WHERE id=?`)
        .run(consent,Date.now(),digest(req.get('X-Voice-Personal')),reference,v.id);
      return v;
    });
    try {
      const remote=await provider.clone(req.body,reference);
      if (!remote?.id) throw new Error('Missing provider response.');
      db.prepare('UPDATE edison_voices SET remote=? WHERE id=?').run(remote.id,voice.id);
      const building=()=>{
        expire(db);
        if (isExpired(db,voice.station) || !db.prepare("SELECT 1 FROM edison_voices WHERE id=? AND state='building'").get(voice.id))
          fail(410,closed);
      };
      building();
      if (remote.needsVerification!==false) fail(422,'The provider requires additional verification. This voice was not enabled.');
      const audio=await provider.speak(remote.id,previewLine);
      if (!Buffer.isBuffer(audio) || audio.length<1 || audio.length>previewLimit) throw new Error('Invalid preview.');
      transaction(db,()=>{
        building();
        requireAudioSpace(db,voice.station,null,audio.length);
        db.prepare("UPDATE edison_voices SET state='preview',preview=? WHERE id=?").run(audio,voice.id);
      });
      res.json({...summary(voice),state:'preview'});
    } catch (error) {
      retire(db,voice.id,'Preview failed');
      await removeRemote(db,provider,voice.id);
      if ([410,422].includes(error.status)) throw error;
      fail(502,'The preview could not be created. Ask the studio for a new invitation.');
    }
  }));
  app.post('/voice/preview',limit,privatePage,(req,res)=>{
    const voice=ready(req,'preview');
    const receipt=token();
    db.prepare('UPDATE edison_voices SET listened=? WHERE id=?').run(digest(receipt),voice.id);
    res.set('X-Preview-Receipt',receipt).type('audio/mpeg').send(Buffer.from(voice.preview));
  });
  app.post('/voice/approve',limit,privatePage,(req,res)=>{
    const voice=ready(req,'preview');
    if (req.body?.permission!==consent || !hex(req.body?.receipt) || voice.listened!==digest(req.body.receipt))
      fail(403,'Listen and confirm permission first.');
    db.prepare(`UPDATE edison_voices SET state='accepted',preview=NULL,listened=NULL,approved=? WHERE id=?`).run(Date.now(),voice.id);
    res.json({...summary(voice),state:'accepted'});
  });
  app.post('/voice/revoke',limit,privatePage,route(async(req,res)=>{
    const voice=lookup(req);
    retire(db,voice.id,'Speaker withdrew');
    await removeRemote(db,provider,voice.id);
    res.json({state:'revoked'});
  }));
}
const statusLabels={invited:'Invited',building:'Creating preview',preview:'Speaker reviewing',
  accepted:'Confirm speaker',active:'Ready to use',revoked:'Closed'};
function card(voice,owner,canUse) {
  const {id,state,speaker,advertiser,created,approved,activated,days,expires,deadline,revoked,reason}=voice;
  const pending=state==='revoked' && voice.remote;
  const confirm=state==='accepted' && owner && canUse;
  const action=`/voices/${id}`;
  return `<li class="ev-row" id="voice-${id}">
    <div class="ev-person">${icon('sound',21)}<div><strong>${esc(speaker)}</strong><br><a href="/clients/${voice.client}">${esc(advertiser)}</a></div></div>
    <div><b class="ev-chip ev-${state}">${pending?'Deletion pending':statusLabels[state]}</b>
      <small>${state==='revoked'?esc(reason):state==='active'?'Until '+date(expires)+' UTC':'Complete by '+date(deadline)+' UTC'}</small></div>
    <div class="ev-controls">
      ${state==='active' && canUse?`<a class="button quiet" href="/start?client=${voice.client}">New spot ${icon('arrow',15)}</a>`:''}
      <details${confirm?' open':''}>
        <summary>${confirm?'Verify permission':owner && !revoked?'Manage':'Details'}</summary>
        ${approved?`<p>Speaker approved on ${date(approved)} for ${days} days. ${activated?'Activated on '+date(activated)+'.':''}</p>`:
          `<p>Invited ${date(created)} for ${days} days. ${voice.consented?'Preview consent recorded.':'No consent yet.'}</p>`}
        ${confirm?`<form action="${action}/activate" method="post">
          <label class="ev-check"><input type="checkbox" name="confirmed" value="yes" required>I checked directly with ${esc(speaker)} that they are an adult and approved their voice for ${esc(advertiser)}.</label>
          <button>Enable voice</button>
        </form>`:''}
        ${owner && (!revoked || pending)?`<form action="${action}/revoke" method="post">
          ${revoked?'':`<label class="ev-check"><input type="checkbox" name="confirmed" value="yes" required>${state==='invited'?'Close this private link.':'Stop new use and request deletion. Existing commercials remain.'}</label>`}
          <button class="quiet">${pending?'Retry deletion':state==='invited'?'Cancel invitation':'Withdraw and delete'}</button>
        </form>`:''}
        ${pending?'The voice is disabled. Provider deletion has not been confirmed.':''}
      </details>
    </div>
  </li>`;
}

function library(db,station,client,provider) {
  const owner=station.role==='owner';
  const clients=db.prepare('SELECT id,name FROM clients WHERE station=? ORDER BY name COLLATE NOCASE').all(station.id);
  if (client!==undefined && !clients.some(c=>String(c.id)===client)) fail(404,'Client unavailable.');
  const rows=db.prepare(`SELECT id,client,speaker,advertiser,state,created,consented,approved,activated,days,expires,
      deadline,reason,revoked,reference IS NOT NULL AS remote FROM edison_voices WHERE station=?
      AND (? IS NULL OR client=?) ORDER BY state='accepted' DESC, id DESC`).all(station.id,client??null,client??null);
  const open=rows.filter(v=>!v.revoked || v.remote);
  const history=rows.filter(v=>v.revoked && !v.remote);
  const canUse=Boolean(provider && !station.expired);
  const invite=canUse && owner && clients.length;
  const controls=invite?`<form class="ev-invite" method="post" action="/voices">
    <h2>Invite a speaker</h2>
    <label>Client<select name="client" required>
      <option value="">Choose a client</option>
      ${clients.map(c=>`<option value="${c.id}"${String(c.id)===client?' selected':''}>${esc(c.name)}</option>`).join('')}
    </select></label>
    <label>Speaker’s name<input name="speaker" maxlength="80" placeholder="First and last name" required></label>
    <details><summary>Advanced options</summary>
      <label>Voice permission<select name="days">
        <option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">One year</option>
      </select></label><small>Starts when the speaker approves. Either of you can end it early.</small>
    </details>
    <button class="button light">${icon('plus')} Create private link</button>
    <small>Each requested preview uses ${usage}.</small>
  </form>`:`<div class="ev-invite"><h2>${!provider?'Try a practice read':!clients.length?'Save a client first':'Manage permissions'}</h2>
    <p>${!provider?'Voice cloning is off for this studio. Practice on this device without sending a recording.':
      station.expired?'You can still close invitations and revoke access.':
      !owner?'Your workspace owner can invite a speaker and enable a voice once approved.':
      'A voice belongs to one business. Add that business to your clients first.'}</p>
    ${!provider?`<a class="button light" href="/voice?practice=1">${icon('mic')} Try the microphone</a>`:
      !clients.length?'<a class="button" href="/clients">Open Clients</a>':''}
    ${!provider && owner?'<details><summary>Setup</summary><p>Ask your studio operator to connect an ElevenLabs account with voice cloning enabled. Review provider permissions, consent and retention terms first.</p></details>':''}
  </div>`;
  return page('Edison Voice',`<div class="ev ev-library">
    <div class="ev-heading"><h1>Edison Voice</h1>${client?'<a href="/voices">See all clients</a>':''}</div>
    <section class="ev-header">
      <div class="ev-hero">
        <p class="eyebrow">Voice library</p>
        <h2>One familiar voice, every spot.</h2>
        <p>Invite an adult speaker to create a reusable AI voice for one client.</p>
        <ol>
          <li>They record a short reading on their phone.</li>
          <li>They listen to an AI preview and decide.</li>
          <li>The workspace owner confirms permission before use.</li>
        </ol>
        <details><summary>How permissions work</summary>
        <p>Only the speaker can authorize cloning. ElevenLabs processes the reading. The studio keeps the permission record and approved voice reference. Withdraw permission to stop new use and request model deletion. Existing recordings stay available.</p>
        <p>For one commercial, use the phone recording link in the spot editor instead.</p></details>
      </div>${controls}
    </section>
    <section class="ev-list"><h2>Voices and invitations <span>${open.length}</span></h2>
      ${open.length?`<ul>${open.map(v=>card(v,owner,canUse)).join('')}</ul>`:
      '<p>Your invitations and approved voices will appear here.</p>'}
      ${history.length?`<details><summary>Closed permissions (${history.length})</summary><ul>${history.map(v=>card(v,owner,canUse)).join('')}</ul></details>`:''}
    </section>
  </div>`,station,{library:true});
}

function needOwner(req) {
  if (req.station.role!=='owner') fail(403,'Ask the workspace owner to manage voice permissions.');
}
function requireActive(db,station,provider) {
  providerRequired(provider);
  if (isExpired(db,station)) fail(403,'Workspace access is paused.');
}

function installLibrary(app,db,origin,provider) {
  app.get('/voices',(req,res)=>{
    expire(db);
    res.send(library(db,req.station,req.query.client,provider));
  });
  app.post('/voices',(req,res)=>{
    needOwner(req);
    requireActive(db,req.station.id,provider);
    const {client,speaker,days='90'}=req.body || {};
    if (!id(client) || typeof speaker!=='string' || !speaker.trim() || speaker.length>80 ||
        /[\x00-\x1f\x7f\u2028\u2029]/.test(speaker) || !['30','90','365'].includes(days))
      fail(400,'Choose a client, a permission period and the speaker’s name.');
    const company=db.prepare('SELECT name FROM clients WHERE station=? AND id=?').get(req.station.id,client);
    if (!company) fail(404,'Client unavailable.');
    expire(db);
    const key=token(), now=Date.now();
    const inviteId=transaction(db,()=>{
      const pending=db.prepare(`SELECT client,speaker FROM edison_voices WHERE station=?
        AND (state!='revoked' OR reference IS NOT NULL)`).all(req.station.id);
      if (pending.length>=20) fail(409,'This studio has 20 open invitations or voices. Close unused ones first.');
      if (pending.some(v=>v.client===Number(client) && v.speaker.toLowerCase()===speaker.trim().toLowerCase()))
        fail(409,'This speaker already has a voice or invitation for that client.');
      const recent=db.prepare('SELECT count(*) AS n FROM edison_voices WHERE station=? AND created>?')
        .get(req.station.id,now-day);
      if (recent.n>=30) fail(429,'Try inviting more speakers tomorrow.');
      return db.prepare(`INSERT INTO edison_voices(station,client,studio,advertiser,speaker,credential,state,created,deadline,days)
        VALUES (?,?,?,?,?,?,'invited',?,?,?)`).run(req.station.id,client,req.station.name,company.name,speaker.trim(),digest(key),
          now,now+7*day,Number(days)).lastInsertRowid;
    });
    const url=origin+'/voice#'+key;
    res.send(page('Invite a speaker',`<section class="ev">
      <p class="eyebrow">Edison Voice · ${esc(company.name)}</p>
      <h2>Send only to ${esc(speaker.trim())}</h2>
      <p>This private link offers the choice to create an AI voice for ${esc(company.name)} for ${Number(days)} days. Anyone with the link can start. Share it directly with the speaker.</p>
      <label>Invitation link<input id="review-link" readonly value="${esc(url)}"></label>
      <div class="share-actions">
        <button id="copy-link" data-label="Voice invitation">Copy link</button>
        <button type="button" class="quiet" data-share-link hidden>${icon('send',16)} Share link</button>
      </div>
      <span id="copy-status" role="status"></span>
      ${qrLink(url,'Edison Voice invitation')}
      <p>Copy it before leaving. Complete enrollment within seven days. You’ll confirm permission before the voice can be used.</p>
      <a href="/voices#voice-${inviteId}">Return to Edison Voice</a>
      <script defer src="/editor-tools.js"></script></section>`,req.station));
  });
  app.post('/voices/:voice/activate',(req,res)=>{
    needOwner(req);
    requireActive(db,req.station.id,provider);
    expire(db);
    if (req.body?.confirmed!=='yes' || !id(req.params.voice)) fail(400,'Confirm the speaker’s permission first.');
    const now=Date.now();
    const changed=db.prepare(`UPDATE edison_voices SET state='active',activated=?,expires=approved+days*?
      WHERE id=? AND station=? AND state='accepted' AND approved IS NOT NULL AND consent=?
      AND remote IS NOT NULL AND deadline>? AND approved+days*?>?`)
      .run(now,day,req.params.voice,req.station.id,consent,now,day,now);
    if (!changed.changes) fail(409,'The speaker’s approval is unavailable.');
    res.redirect(303,'/voices#voice-'+req.params.voice);
  });
  app.post('/voices/:voice/revoke',route(async(req,res)=>{
    needOwner(req);
    const voice=id(req.params.voice) && db.prepare('SELECT id,state FROM edison_voices WHERE id=? AND station=?')
      .get(req.params.voice,req.station.id);
    if (!voice) fail(404,'Voice unavailable.');
    if (voice.state!=='revoked' && req.body?.confirmed!=='yes') fail(400,'Confirm withdrawal first.');
    retire(db,voice.id,'Studio withdrew');
    await removeRemote(db,provider,voice.id);
    res.redirect(303,'/voices');
  }));
  app.post('/spots/:id/edison-voice',route(async(req,res)=>{
    const {voice,version,pace='1'}=req.body || {};
    if (!id(voice) || !['0.9','1','1.1'].includes(pace)) fail(400,'Choose a voice and reading pace.');
    const station=req.station.id, spot=req.spot.id;
    const claim=token();
    function current() {
      requireActive(db,station,provider);
      const now=Date.now();
      const row=db.prepare(`SELECT s.script,s.version,v.remote FROM spots s
        JOIN clients c ON c.id=s.client JOIN stations w ON w.id=s.station
        JOIN edison_voices v ON v.client=s.client AND v.station=s.station AND v.advertiser=c.name AND v.studio=w.name
        WHERE s.id=? AND s.station=? AND v.id=? AND v.state='active' AND v.expires>?
          AND v.consent=? AND v.approved IS NOT NULL AND v.activated IS NOT NULL AND v.remote IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM takes WHERE spot=s.id)`).get(spot,station,voice,now,consent);
      if (!row?.script || version!==String(row.version)) fail(409,'Check voice permission and reopen a saved script without a take.');
      return row;
    }
    const saved=transaction(db,()=>{
      const row=current(), now=Date.now();
      const job=db.prepare(`INSERT INTO render_jobs VALUES (?,?,?) ON CONFLICT(spot) DO UPDATE
        SET claim=excluded.claim,expires=excluded.expires WHERE expires<=?`).run(spot,claim,now+300000,now);
      if (!job.changes) fail(409,'A recording is already being generated.');
      reserveUsage(db,station,'render',now);
      return row;
    });
    try {
      let audio;
      try { audio=await provider.speak(saved.remote,normalizeForSpeech(saved.script).spoken,Number(pace)); }
      catch { fail(502,'The provider could not create this recording. Try again later.'); }
      if (!Buffer.isBuffer(audio) || !audio.length || audio.length>12*1024*1024) fail(502,'The generated recording could not be saved.');
      transaction(db,()=>{
        const latest=current();
        if (latest.script!==saved.script || latest.remote!==saved.remote ||
            !db.prepare('SELECT 1 FROM render_jobs WHERE spot=? AND claim=?').get(spot,claim))
          fail(409,'The spot changed while recording. Reopen the current version.');
        requireAudioSpace(db,station,spot,audio.length);
        const take=token();
        db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES (?,?,?,'audio/mpeg',?)").run(spot,take,saved.version,audio);
        db.prepare('INSERT INTO edison_voice_takes VALUES (?,?,?)').run(take,voice,Date.now());
      });
      res.redirect(303,'/spots/'+spot+'#recording');
    } finally { db.prepare('DELETE FROM render_jobs WHERE spot=? AND claim=?').run(spot,claim); }
  }));
}
