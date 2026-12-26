import { reads } from './direction.js';
import { publicApprovals, activeBoards } from './approvals.js';
import { trackDelivery } from './launch-metrics.js';
import { publicBrand } from './branding.js';
import { loudnessPanel } from './loudness.js';
import { mixPanel } from './mix.js';
import { baseName, initHandoff, registerExports, handoffPanel, reviewPage, previousFeedback } from './handoff.js';
import { publicApprovalMail, approvalDecision, mutePanel } from './approval-mail.js';
import { savedAudioTools } from './audio-view.js';
import express from 'express';
import { readFileSync } from 'node:fs';
import { esc } from './views.js';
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
  const target = [15,30,60].includes(spot.target) ? spot.target : 30;
  return `<fieldset id="record-actions" data-target="${target}" aria-label="Record audio"${snap?' data-snap':''}>
    <div class="mic-deck">
      <div class="mic-line">
        <span id="mic-label">Ready to record</span>
        <span id="mic-target">${snap?'90 sec max':target+' sec slot'}</span>
      </div>
      ${snap?'':`<progress id="slot-progress" hidden value="0" max="${target}" aria-label="${target}-second spot progress"></progress>`}
      <details id="prompter"${snap?' open':''}><summary>Read along</summary>
        <div class="prompter-settings" hidden>
          <label><input type="checkbox" id="scroll-script"> Auto-scroll</label>
          <label>Speed <select id="scroll-pace" aria-label="Reading pace">
            <option value="130">Relaxed</option><option value="155" selected>Natural</option><option value="180">Brisk</option>
          </select></label>
        </div>
        <p tabindex="0" class="copy">${esc(spot.script)}</p>
      </details>
      ${snap?'':'<div id="count-cue" aria-hidden="true" hidden></div>'}
      <canvas id="live-levels" hidden width="780" height="56" aria-hidden="true"></canvas>
      <div class="mic-bar">
        <button type="button" id="record" class="button light" disabled>Record with microphone</button>
        ${snap?'':`<label class="count-in"><input type="checkbox" id="count-in"> 3-second countdown</label>`}
        <span class="mic-clock"><span id="record-time" role="timer" aria-label="Elapsed time">0:00</span> / 1:30</span>
      </div>
      <meter hidden aria-label="Microphone level" min="0" max="1" value="0"></meter>
      <p id="record-status" role="status" tabindex="-1">Preview or redo your take before ${snap?'sending':'saving'}.</p>
      <noscript>Turn on JavaScript to record audio.</noscript>
    </div>
    <div id="record-preview" hidden>
      <div id="audio-scope">
        <div class="mic-line"><span id="audio-format"></span><span id="audio-peak"></span></div>
        <canvas id="audio-wave" width="980" height="140" aria-hidden="true"></canvas>
        <div class="mic-line"><span id="audio-window"></span><strong id="audio-length"></strong></div>
      </div>
      <p id="audio-advice"></p>
      <audio controls preload="metadata" aria-label="Unsaved take"></audio>
      <details id="audio-edit">
        <summary>Trim &amp; adjust level</summary>
        <fieldset>
          <div class="audio-cuts">
            <label>Start <output id="audio-in"></output>
              <input type="range" aria-label="Start of recording" id="trim-start" min="0" value="0"></label>
            <label>End <output id="audio-out"></output>
              <input type="range" aria-label="End of recording" id="trim-end" min="0" value="0"></label>
          </div>
          <div class="take-actions">
            <button type="button" id="cut-quiet">Trim quiet edges</button>
            <button type="button" id="reset-trim">Reset edits</button>
          </div>
          <label class="audio-check"><input type="checkbox" id="match-peak"> Adjust peak toward −3 dBFS</label>
          <small>Up to 12 dB of boost. Preview, download and ${snap?'send':'save'} use these edits. Reset restores the original.${snap?'':' Editing a WAV removes extra metadata.'}</small>
        </fieldset>
      </details>
      ${snap ? consent : ''}
      <div class="take-actions">
        <button type="button" id="save-take" data-replace="${take?1:0}">${save}</button>
        <button type="button" id="discard-take">Discard take</button>
        <a id="download-take" download="${filename}">Download WAV</a>
      </div>
    </div>
    <details id="record-options"><summary>${snap?'Import my recording':`More options · ${!take && spot.parentAudio?'Edit previous WAV or import audio':'Import audio'}${canRender?' or use AI voice':''}`}</summary>
      ${!snap && !take && spot.parentAudio ? `<div class="parent-audio">
        <button type="button" id="load-audio" disabled data-source="/spots/${spot.parentAudio.id}/audio?take=${encodeURIComponent(spot.parentAudio.take)}">Edit previous WAV</button>
        <small>Start with the previous version’s recording. Its audio and approvals stay intact.</small>
      </div>`:''}
      ${!snap && canRender ? `<form method="post" action="${path}/render">${current}
        ${spot.stockReads?.length>1?`<label>Studio voice<select name="read">${spot.stockReads.map(read=>
          `<option value="${read}"${read===spot.direction?.voice?' selected':''}>${reads[read]}</option>`).join('')}</select></label>`:''}
        <button>${take?'Replace with AI voice':'Create AI voiceover'}</button>
        <small>Uses one AI voice attempt.</small></form>` : ''}
      <form id="upload" method="post" action="${action}">${current}
        <label>Choose ${snap?'your own voice memo':'a recording'}
          <input type="file" accept=".wav,audio/wav,.mp3,audio/mpeg,.m4a,audio/mp4,audio/x-m4a" aria-describedby="import-limits" required>
        </label>
        <small id="import-limits">MP3, M4A or PCM WAV · Up to 12 MiB${snap?' and 90 seconds.':' · 90 seconds for MP3 or M4A.'}
          Preview on this device before ${snap?'sending your voice for this spot only':'saving'}. M4A support varies by browser.</small>
        <button disabled>Preview recording</button>
      </form>
    </details>
  </fieldset><script type="module" src="/record.js"></script>`;
}

function protectedTake(db,take) {
  return take?.decision==='approved' || (take?.review && take.expires>Date.now()) || (take && (take.boards ?? activeBoards(db,take.id)).length>0);
}

export function audioPanel(db,spot,origin,canRender,expired=false,mailEnabled=false) {
  if (expired && !spot.script) return {audio:'',clientPanel:''};
  if (!spot.script) return {audio:'<section id="recording"><h2>Audio</h2><p>Save your script to record a take.</p></section>',clientPanel:''};
  const take = db.prepare('SELECT id,review,expires,decision,note FROM takes WHERE spot=?').get(spot.id);
  if (take) take.boards = activeBoards(db,take.id);
  const current = controls(spot,take);
  const path = '/spots/'+spot.id;
  const blend = take && db.prepare('SELECT s.id FROM mixed_recordings m LEFT JOIN takes t ON t.id=m.source LEFT JOIN spots s ON s.id=t.spot AND s.station=? WHERE m.take=?').get(spot.station,take.id);
  const panel = take ? handoffPanel(db,spot,take,origin,current,expired,mailEnabled) : '';
  const player = take ? `<audio aria-label="Saved recording" controls preload="metadata" src="${path}/audio?take=${encodeURIComponent(take.id)}"></audio>
    <a href="${path}/audio?download=1&amp;take=${encodeURIComponent(take.id)}" download>Download recording</a>${savedAudioTools(spot,take)}${loudnessPanel(spot,take)}` : '';
  if (expired) return {feedback:take,audio:take ? `<section id="recording"><h2>Recording</h2>${player}</section>` : '',clientPanel:panel};
  return {sourceNote:take?.decision?'':previousFeedback(db,spot),feedback:take,clientPanel:panel,audio:`<section id="recording"><h2>${take?'Saved recording':'Record your spot'}</h2>
    ${player}
    ${blend?`<p class="notice">Music mix${blend.id?` · <a href="/spots/${blend.id}#recording">Open original voice</a>`:''}</p>`:''}
    ${take && !blend && !db.prepare('SELECT 1 FROM snap_receipts WHERE take=?').get(take.id) ? mixPanel(spot,take) : ''}
    ${take ? `<form method="post" action="${path}/versions">${versionFields(spot)}
      <button>Record a new version</button>
      <small>Keep this take and record another with the same script.</small></form>` : ''}
    ${protectedTake(db,take) ? '' : take ? `<details><summary>Replace this recording</summary>
      <p>Saving another take here will replace the current recording.</p>
      ${recorder(spot,path,current,canRender,take)}</details>` : recorder(spot,path,current,canRender,take)}</section>`};
}

function sendAudio(req,res,row,download=false) {
  const bytes = Buffer.from(row.audio);
  const ext = row.mime==='audio/wav'?'wav':'mp3';
  if (download) res.attachment(baseName(row)+'.'+ext);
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

// Revalidate the link under the same write lock as the decision. The first
// response wins even when a recording was shared by multiple routes.
function decideReview(db,body,lookup) {
  const reviewer = body?.reviewer ?? '';
  if (typeof reviewer!=='string' || reviewer.length>90 || /[\x00-\x1F\x7F]/.test(reviewer))
    fail(400,'Use a single name up to 90 characters.');
  const decision = body?.decision;
  const note = typeof body?.note==='string' ? body.note.trim() : '';
  if (!['approved','changes'].includes(decision) || (decision==='changes' && (!note || note.length>2000))) fail(400,'Add a change request of up to 2000 characters.');
  transaction(db,()=>{
    const {id}=lookup();
    const saved = db.prepare('UPDATE takes SET decision=?,note=? WHERE id=? AND decision IS NULL')
      .run(decision,decision==='changes'?note:null,id);
    if (!saved.changes) fail(409,'This review has already closed. Refresh the review page.');
    db.prepare('INSERT OR REPLACE INTO review_signoffs(take,reviewer,decided) VALUES (?,?,?)').run(id,reviewer.trim(),Date.now());
    approvalDecision(db,id,decision);
  });
}

export function publicReviews(app,db) {
  initHandoff(db);
  publicApprovalMail(app,db);
  publicApprovals(app,db,{sendAudio,decideReview});
  function lookup(key,fields) {
    if (!/^[0-9a-f]{64}$/.test(key)) fail(404,'This review link is closed.');
    const row = db.prepare('SELECT '+fields+' FROM takes JOIN spots ON takes.spot=spots.id AND takes.version=spots.version LEFT JOIN spot_versions v ON v.spot=spots.id WHERE review=? AND expires>?').get(key,Date.now());
    if (!row) fail(404,'This review link is closed.');
    return row;
  }
  app.get('/review/:key',(req,res) => {
    const row = lookup(req.params.key,`review,title,script,decision,note,mime,expires,target,spots.station,
      COALESCE(v.edition,1) AS edition,(SELECT name FROM stations WHERE id=spots.station) AS studio`);
    res.set('X-Robots-Tag','noindex, nofollow').send(reviewPage(row,{brand:publicBrand(db,row.station),onward:mutePanel(db,row.review)}));
  });
  for (const action of ['audio','download']) app.get('/review/:key/'+action,(req,res) => {
    const row = lookup(req.params.key,'takes.id,takes.spot,audio,mime,decision,title,target,COALESCE(v.edition,1) AS edition');
    if (action==='download' && row.decision!=='approved') fail(403,'Approve this recording to download it.');
    if (action==='download') trackDelivery(db,req,res,[row.id]);
    sendAudio(req,res,row,action==='download');
  });
  app.post('/review/:key',(req,res) => {
    decideReview(db,req.body,()=>lookup(req.params.key,'takes.id'));
    res.redirect(303,'/review/'+req.params.key);
  });
}

const workletJs = readFileSync(new URL('./microphone.js', import.meta.url),'utf8');
export function registerMicrophone(app) {
  app.get('/record.js',(req,res)=>res.type('js').send(clientJs));
  app.get('/microphone.js',(req,res)=>res.type('js').send(workletJs));
}

export function stationAudio(app,db,renderVoice,stockReads=['natural']) {
  registerExports(app,db);
  function current(req,form,replacing=false) {
    const spot = db.prepare('SELECT script,version FROM spots WHERE station=? AND id=?').get(req.station.id,req.spot.id);
    const take = db.prepare('SELECT id,review,expires,decision FROM takes WHERE spot=?').get(req.spot.id);
    if (!spot?.script || String(spot.version)!==form.version || (take?.id || '')!==form.take)
      fail(409,'The script or recording has changed. Reopen the spot before continuing.');
    if (replacing && protectedTake(db,take))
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
    const row = db.prepare('SELECT t.spot,t.id,t.audio,t.mime,s.title,s.target,COALESCE(v.edition,1) AS edition FROM takes t JOIN spots s ON t.spot=s.id LEFT JOIN spot_versions v ON v.spot=t.spot WHERE t.spot=?').get(req.spot.id);
    if (!row) fail(404,'No recording is available.');
    if (req.query.take!==undefined && req.query.take!==row.id) fail(409,'Reopen the spot to load the latest recording.');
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
      const read=req.body?.read || 'natural';
      if (!stockReads.includes(read) || !Object.hasOwn(reads,read)) fail(400,'Choose an available studio voice.');
      const spot = transaction(db,() => {
        const saved = current(req,req.body,true);
        const now = Date.now();
        const job = db.prepare('INSERT INTO render_jobs VALUES (?,?,?) ON CONFLICT(spot) DO UPDATE SET claim=excluded.claim,expires=excluded.expires WHERE expires<=?').run(req.spot.id,claim,now+300000,now);
        if (!job.changes) fail(409,'A recording is already being generated.');
        reserveUsage(db,req.station.id,'render',now);
        return saved;
      });
      let bytes;
      try { bytes = await renderVoice(spot.script,read); }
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
      const shared = db.prepare(`UPDATE takes SET review=?,expires=?,
        decision=CASE WHEN decision='approved' THEN decision END,note=NULL
        WHERE spot=? AND (review IS NULL OR expires<=?)`).run(token(),Date.now()+week,req.spot.id,Date.now());
      if (shared.changes) db.prepare("DELETE FROM review_signoffs WHERE take=? AND NOT EXISTS(SELECT 1 FROM takes WHERE id=? AND decision='approved')").run(req.body.take,req.body.take);
    });
    res.redirect(303,'/spots/'+req.spot.id+'#client-review');
  });
  app.post('/spots/:id/revoke',(req,res) => {
    transaction(db,() => {
      current(req,req.body);
      db.prepare('UPDATE takes SET review=NULL,expires=NULL WHERE spot=? AND review=?').run(req.spot.id,req.body.review || '');
    });
    res.redirect(303,'/spots/'+req.spot.id);
  });
}
