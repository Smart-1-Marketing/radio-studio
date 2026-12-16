import express from 'express';
import { readFileSync } from 'node:fs';
import { esc, page } from './views.js';
import { versionFields } from './revisions.js';
import { reserveUsage, requireAudioSpace, isExpired } from './plans.js';
import { transaction, token } from './db.js';

const limit = 12 * 1024 * 1024;
const week = 7 * 86400000;
const clientJs = readFileSync(new URL('./record.js', import.meta.url), 'utf8');
function fail(status, message) { throw Object.assign(new Error(message), {status}); }

// Restrict uploads to uncompressed PCM WAV, including files with extra RIFF chunks.
export function validWav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('ascii',0,4)!=='RIFF' ||
      bytes.readUInt32LE(4)!==bytes.length-8 || bytes.toString('ascii',8,12)!=='WAVE') return false;
  let align = 0;
  let samples = 0;
  for (let offset=12; offset+8<=bytes.length;) {
    const type = bytes.toString('ascii',offset,offset+4);
    const size = bytes.readUInt32LE(offset+4);
    const start = offset+8;
    if (start+size>bytes.length) return false;
    if (type==='fmt ') {
      if (size<16 || bytes.readUInt16LE(start)!==1) return false;
      const channels = bytes.readUInt16LE(start+2);
      const rate = bytes.readUInt32LE(start+4);
      const bits = bytes.readUInt16LE(start+14);
      align = channels*bits/8;
      if (![1,2].includes(channels) || ![8,16,24,32].includes(bits) || rate<8000 || rate>192000 ||
          bytes.readUInt16LE(start+12)!==align || bytes.readUInt32LE(start+8)!==rate*align) return false;
    }
    if (type==='data') samples = size;
    offset=start+size+(size%2);
  }
  return align>0 && samples>0 && samples%align===0;
}

function controls(spot, take) {
  return `<input type="hidden" name="version" value="${spot.version}"><input type="hidden" name="take" value="${take?.id || ''}">`;
}
export function recorder(spot,path,current,canRender,take,snap=false,consent='') {
  const action = esc(path+'/audio');
  const save = snap ? 'Send recording' : take ? 'Replace saved recording' : 'Save microphone take';
  const filename = snap ? 'my-recording.wav' : 'spot-'+spot.id+'-take.wav';
  return `<fieldset id="record-actions" aria-label="Record audio"${snap?' data-snap':''}>
    <div class="mic-deck">
      <details id="prompter"${snap?' open':''}><summary>Read along</summary>
        <p tabindex="0" class="copy">${esc(spot.script)}</p>
      </details>
      <div class="mic-bar">
        <button type="button" id="record" class="button light" disabled>Record with microphone</button>
        <span class="mic-clock"><span id="record-time" role="timer" aria-label="Elapsed time">0:00</span> / 1:30</span>
      </div>
      <meter hidden aria-label="Microphone level" min="0" max="1" value="0"></meter>
      <p id="record-status" role="status">Preview or redo your take before ${snap?'sending':'saving'}.</p>
      <noscript>Turn on JavaScript to record audio.</noscript>
    </div>
    <div id="record-preview" hidden>
      <h3>Listen to your take</h3>
      <audio controls preload="metadata" aria-label="Unsaved microphone take"></audio>
      ${snap ? consent : ''}
      <div class="take-actions">
        <button type="button" id="save-take">${save}</button>
        <button type="button" id="discard-take">Discard take</button>
        <a id="download-take" download="${filename}">Download WAV</a>
      </div>
    </div>
    ${snap ? `<form id="upload" method="post" action="${action}" hidden>${current}</form>` :
    `<details id="record-options"><summary>More options · Upload WAV${canRender?' or use AI voice':''}</summary>
      ${canRender ? `<form method="post" action="${path}/render">${current}
        <button>${take?'Replace with AI voice':'Create AI voiceover'}</button>
        <small>Uses one AI voice attempt.</small></form>` : ''}
      <form id="upload" method="post" action="${action}">${current}
        <label>Upload a PCM WAV (up to 12 MiB)<input type="file" accept=".wav,audio/wav" required></label>
        <button disabled>${take?'Replace with uploaded take':'Save uploaded take'}</button>
      </form>
    </details>`}
  </fieldset><script defer src="/record.js"></script>`;
}

function protectedTake(take) {
  return take?.decision==='approved' || (take?.review && take.expires>Date.now());
}

export function audioPanel(db,spot,origin,canRender,expired=false) {
  if (expired && !spot.script) return '';
  if (!spot.script) return '<section id="recording"><h2>Audio</h2><p>Save your script to record a take.</p></section>';
  const take = db.prepare('SELECT id,review,expires,decision,note FROM takes WHERE spot=?').get(spot.id);
  const current = controls(spot,take);
  const path = '/spots/'+spot.id;
  const shared = take?.review && take.expires>Date.now();
  const link = shared ? esc(origin+'/review/'+take.review) : '';
  const player = take ? `<audio aria-label="Saved recording" controls preload="metadata" src="${path}/audio"></audio>
    <a href="${path}/audio?download=1" download>Download recording</a>` : '';
  if (expired) return take ? `<section id="recording"><h2>Recording</h2>
    ${player}
    ${shared ? `<p>Review link open until ${new Date(take.expires).toUTCString()}.</p>
      <a href="${link}">Open client review</a>
      <form method="post" action="${path}/revoke">${current}<input type="hidden" name="review" value="${take.review}"><button>Close review link</button></form>` : ''}
    </section>` : '';
  return `<section id="recording"><h2>${take?'Saved recording':'Record your spot'}</h2>
    ${player}
    ${take ? `<form method="post" action="${path}/versions">${versionFields(spot)}
      <button>Record a new version</button>
      <small>Keep this take and record another with the same script.</small></form>` : ''}
    ${protectedTake(take) ? '' : take ? `<details><summary>Replace this recording</summary>
      <p>Saving another take here will replace the current recording.</p>
      ${recorder(spot,path,current,canRender,take)}</details>` : recorder(spot,path,current,canRender,take)}</section>
    ${take ? `<section id="client-review"><h2>Client review</h2>${shared ? `
      <p>${take.decision==='approved'?'Approved for download':take.decision==='changes'?'Changes requested':'Awaiting client review'}</p>
      ${take.note?`<p class="copy">${esc(take.note)}</p>`:''}
      <label>Share this review link<input id="review-link" readonly value="${link}"></label>
      <button type="button" id="copy-link">Copy review link</button><span id="copy-status" role="status"></span>
      <a href="${link}">Open client review</a>
      <form method="post" action="${path}/revoke">${current}<input type="hidden" name="review" value="${take.review}"><button>Close review link</button></form>`
      : `<form method="post" action="${path}/share">${current}<button>Create review link</button></form>`}</section>` : ''}`;
}

function sendAudio(req,res,row,download=false) {
  const bytes = Buffer.from(row.audio);
  const ext = row.mime==='audio/wav'?'wav':'mp3';
  if (download) res.attachment('spot-'+row.spot+'-'+row.id.slice(0,8)+'.'+ext);
  res.type(row.mime).set('Accept-Ranges','bytes');
  if (req.headers.range) {
    const ranges = req.range(bytes.length);
    if (!Array.isArray(ranges) || ranges.type!=='bytes' || ranges.length!==1)
      return res.status(416).set('Content-Range','bytes */'+bytes.length).end();
    const {start,end} = ranges[0];
    return res.status(206).set('Content-Range',`bytes ${start}-${end}/${bytes.length}`).send(bytes.subarray(start,end+1));
  }
  return res.send(bytes);
}

export function publicReviews(app,db) {
  function lookup(key,fields) {
    if (!/^[0-9a-f]{64}$/.test(key)) fail(404,'This review link is closed.');
    const row = db.prepare('SELECT '+fields+' FROM takes JOIN spots ON takes.spot=spots.id AND takes.version=spots.version WHERE review=? AND expires>?').get(key,Date.now());
    if (!row) fail(404,'This review link is closed.');
    return row;
  }
  app.get('/review/:key',(req,res) => {
    const row = lookup(req.params.key,'review,title,script,decision,note');
    const path = '/review/'+encodeURIComponent(row.review);
    res.set('X-Robots-Tag','noindex, nofollow').send(page(row.title,`<section><h2>Listen to your commercial</h2>
      <audio controls preload="metadata" src="${path}/audio"></audio><details><summary>Read script</summary><p class="copy">${esc(row.script)}</p></details></section>
      <section>${row.decision==='approved'?`<h2>Approved</h2><a href="${path}/download">Download approved audio</a>`
      : row.decision==='changes'?`<h2>Changes requested</h2><p class="copy">${esc(row.note)}</p>`
      : `<form method="post" action="${path}"><button name="decision" value="approved">Approve this recording</button></form>
      <details><summary>Request changes</summary><form method="post" action="${path}"><label>What should change?<textarea name="note" required maxlength="2000"></textarea></label>
      <button name="decision" value="changes">Send changes</button></form></details>`}</section>`));
  });
  for (const action of ['audio','download']) app.get('/review/:key/'+action,(req,res) => {
    const row = lookup(req.params.key,'takes.id,spot,audio,mime,decision');
    if (action==='download' && row.decision!=='approved') fail(403,'Approve this recording to download it.');
    sendAudio(req,res,row,action==='download');
  });
  app.post('/review/:key',(req,res) => {
    lookup(req.params.key,'spot');
    const decision = req.body.decision;
    const note = typeof req.body.note==='string' ? req.body.note.trim() : '';
    if (!['approved','changes'].includes(decision) || (decision==='changes' && (!note || note.length>2000))) fail(400,'Add a change request of up to 2000 characters.');
    const saved = db.prepare('UPDATE takes SET decision=?,note=? WHERE review=? AND expires>? AND decision IS NULL').run(decision,decision==='changes'?note:null,req.params.key,Date.now());
    if (!saved.changes) fail(409,'This review has already closed. Refresh the review page.');
    res.redirect(303,'/review/'+req.params.key);
  });
}

const workletJs = readFileSync(new URL('./microphone.js', import.meta.url),'utf8');
export function registerMicrophone(app) {
  app.get('/record.js',(req,res)=>res.type('js').send(clientJs));
  app.get('/microphone.js',(req,res)=>res.type('js').send(workletJs));
}

export function stationAudio(app,db,renderVoice) {
  function current(req,form,replacing=false) {
    const spot = db.prepare('SELECT script,version FROM spots WHERE station=? AND id=?').get(req.station.id,req.spot.id);
    const take = db.prepare('SELECT id,review,expires,decision FROM takes WHERE spot=?').get(req.spot.id);
    if (!spot?.script || String(spot.version)!==form.version || (take?.id || '')!==form.take)
      fail(409,'The script or recording has changed. Reopen the spot before continuing.');
    if (replacing && protectedTake(take))
      fail(409,'This recording is shared or approved. Start a new version to keep both takes.');
    return spot;
  }
  function save(req,form,bytes,mime) {
    current(req,form,true);
    if (isExpired(db,req.station.id)) fail(403,'Workspace access is paused.');
    requireAudioSpace(db,req.station.id,req.spot.id,bytes.length);
    db.prepare('INSERT OR REPLACE INTO takes(spot,id,version,mime,audio) VALUES (?,?,?,?,?)').run(req.spot.id,token(),req.spot.version,mime,bytes);
    db.prepare('DELETE FROM render_jobs WHERE spot=?').run(req.spot.id);
  }
  app.get('/spots/:id/audio',(req,res) => {
    const row = db.prepare('SELECT spot,id,audio,mime FROM takes WHERE spot=?').get(req.spot.id);
    if (!row) fail(404,'No recording is available.');
    sendAudio(req,res,row,req.query.download==='1');
  });
  app.post('/spots/:id/audio',express.raw({type:'audio/wav',limit,inflate:false}),(req,res) => {
    if (!validWav(req.body)) fail(400,'Choose an uncompressed PCM WAV file.');
    transaction(db,()=>save(req,req.query,req.body,'audio/wav'));
    res.status(201).end();
  });
  app.post('/spots/:id/render',async (req,res,next) => {
    const claim = token();
    try {
      if (!renderVoice) fail(503,'AI voice is unavailable. Record or upload a take.');
      const spot = transaction(db,() => {
        const saved = current(req,req.body,true);
        const now = Date.now();
        const job = db.prepare('INSERT INTO render_jobs VALUES (?,?,?) ON CONFLICT(spot) DO UPDATE SET claim=excluded.claim,expires=excluded.expires WHERE expires<=?').run(req.spot.id,claim,now+300000,now);
        if (!job.changes) fail(409,'A recording is already being generated.');
        reserveUsage(db,req.station.id,'render',now);
        return saved;
      });
      let bytes;
      try { bytes = await renderVoice(spot.script); }
      catch { fail(502,'The voice provider could not finish this take. Try again or upload a recording.'); }
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>limit) fail(502,'The recording was empty or too large.');
      transaction(db,() => {
        if (!db.prepare('SELECT 1 FROM render_jobs WHERE spot=? AND claim=?').get(req.spot.id,claim))
          fail(409,'The spot changed while the voice was recording. Reopen it to see the current take.');
        save(req,req.body,bytes,'audio/mpeg');
      });
      res.redirect(303,'/spots/'+req.spot.id);
    } catch (error) { next(error); }
    finally { db.prepare('DELETE FROM render_jobs WHERE spot=? AND claim=?').run(req.spot.id,claim); }
  });
  app.post('/spots/:id/share',(req,res) => {
    transaction(db,() => {
      current(req,req.body);
      if (!req.body.take) fail(409,'Save a recording first.');
      db.prepare('UPDATE takes SET review=?,expires=?,decision=NULL,note=NULL WHERE spot=? AND (review IS NULL OR expires<=?)').run(token(),Date.now()+week,req.spot.id,Date.now());
    });
    res.redirect(303,'/spots/'+req.spot.id);
  });
  app.post('/spots/:id/revoke',(req,res) => {
    transaction(db,() => {
      current(req,req.body);
      db.prepare('UPDATE takes SET review=NULL,expires=NULL,decision=NULL,note=NULL WHERE spot=? AND review=?').run(req.spot.id,req.body.review || '');
    });
    res.redirect(303,'/spots/'+req.spot.id);
  });
}
