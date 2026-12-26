import { slug, approvalReceipt } from './approval-export.js';
import { zipSync, strToU8 } from 'fflate';
import QRCode from 'qrcode';
import { rateLimit } from 'express-rate-limit';
import { esc, page } from './views.js';
import { versionFields } from './revisions.js';
import { icon } from './icons.js';
import { approvalMailPanel } from './approval-mail.js';

export function qrLink(url,label) {
  // Encode locally. A private review or recording URL never goes to a QR service.
  const {size,data} = QRCode.create(url,{errorCorrectionLevel:'M'}).modules;
  let cells = '';
  for (let y=0;y<size;y++) {
    for (let x=0;x<size;x++) {
      if (data[y*size+x]) cells+='M'+x+' '+y+'h1v1h-1z';
    }
  }
  return `<details class="qr-pair"><summary>Scan with a phone</summary>
    <svg role="img" aria-label="${esc(label)}" viewBox="-4 -4 ${size+8} ${size+8}" width="232" height="232" shape-rendering="crispEdges">
      <rect x="-4" y="-4" width="${size+8}" height="${size+8}" fill="white"/><path fill="#0b1827" d="${cells}"/>
    </svg><small>Keep this code private. Scanning it opens the link.</small></details>`;
}

export function initHandoff(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS review_signoffs(
    take TEXT PRIMARY KEY REFERENCES takes(id) ON DELETE CASCADE,
    reviewer TEXT NOT NULL, decided INTEGER NOT NULL
  )`);
}

const txt = ms => new Date(ms).toUTCString();
const local = ms=>`<time data-local datetime="${new Date(ms).toISOString()}">${txt(ms)}</time>`;
export function baseName(row) {
  return slug(row.title)+'-V'+row.edition+'-'+row.target+'s-'+row.id.slice(0,8);
}

export function registerExports(app,db) {
  const limit = rateLimit({windowMs:60000,limit:24,keyGenerator:req=>String(req.station.id),standardHeaders:'draft-7',legacyHeaders:false});
  app.get('/spots/:id/package',limit,(req,res)=>{
    // Select and export one exact, approved recording. No brief, account, private notes or tokens.
    const row = db.prepare(`SELECT t.id,t.mime,t.audio,s.title,s.target,s.script,
      COALESCE(v.edition,1) AS edition,r.reviewer,r.decided
      FROM spots s JOIN takes t ON t.spot=s.id AND t.version=s.version
      LEFT JOIN spot_versions v ON v.spot=s.id LEFT JOIN review_signoffs r ON r.take=t.id
      WHERE s.station=? AND s.id=? AND t.decision='approved' AND t.id=?`)
      .get(req.station.id,req.spot.id,typeof req.query.take==='string'?req.query.take:'');
    if (!row) return res.status(409).send(page('Delivery unavailable','<p>Reopen the approved version to download its files.</p>',req.station));
    const name = baseName(row);
    const file = name+(row.mime==='audio/wav'?'.wav':'.mp3');
    const receipt = approvalReceipt(row,file);
    const zip = zipSync({[file]:row.audio,'Script.txt':strToU8(row.script),'Approval.txt':strToU8(receipt)},{level:0});
    res.attachment(name+'.zip').type('application/zip').send(Buffer.from(zip));
  });
  app.get('/spots/:id/script.txt',(req,res)=>{
    res.attachment(slug(req.spot.title)+'-script.txt').type('text/plain').send(req.spot.script);
  });
}

// Only prepare a draft. Review recipients, edit and send in the user's mail app.
export function shareDraft(url,title,mode,contact='') {
  const recipient = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(contact) ? contact : '';
  const [subject,action] = {
    speaker:['Your recording invitation','Please read the script and send your recording using this one-time link.'],
    board:['Your commercials are ready','Listen to each spot and approve it for download or tell us what to change. Check the expiry date on your private review page.'],
    review:['Your commercial is ready to review','Listen to this version, then approve it for download or tell us what to change.'],
    approved:['Your approved commercial','Download your approved recording using this private link.']
  }[mode];
  const text = action+'\r\n\r\n'+url+'\r\n\r\nPlease keep this link private.';
  const mail = 'mailto:'+recipient+'?subject='+encodeURIComponent(subject+' — '+title.replace(/[\r\n\u2028\u2029]/g,' '))+'&body='+encodeURIComponent(text);
  return `<a class="button quiet" href="${esc(mail)}">Draft email</a>
    <button type="button" class="quiet" data-share-link hidden>${icon('send',16)} Share link</button>`;
}

// Notes belong to the reviewed take. Never put them into a new script or an
// outgoing review. A revision can refer back to its source while it is edited.
export function previousFeedback(db,spot) {
  const source = db.prepare(`SELECT s.id,COALESCE(sv.edition,1) edition,t.note,t.id AS take
    FROM spot_versions v JOIN spots s ON s.id=v.source
    LEFT JOIN spot_versions sv ON sv.spot=s.id
    JOIN takes t ON t.spot=s.id AND t.version=s.version
    WHERE v.spot=? AND s.station=? AND s.client IS ? AND t.decision='changes'`)
    .get(spot.id,spot.station,spot.client);
  if (!source) return '';
  return `<details class="revision-feedback" open>
    <summary>${icon('message',17)} Client feedback on version ${source.edition}</summary>
    <p class="copy">${esc(source.note)}</p>
    <audio controls preload="${/\[\d{1,2}:[0-5]\d\]/.test(source.note)?'metadata':'none'}" aria-label="Listen to version ${source.edition}" src="/spots/${source.id}/audio?take=${encodeURIComponent(source.take)}"></audio>
    <small class="cue-status" role="status"></small>
    <a href="/spots/${source.id}#client-review">Open previous review</a>
    </details>`;
}

export function handoffPanel(db,spot,take,origin,current,expired,mailEnabled=false) {
  const path = '/spots/'+spot.id;
  const active = Boolean(take.review && take.expires>Date.now());
  const url = active ? origin+'/review/'+take.review : '';
  const decision = take.decision;
  const contact = (active || mailEnabled) && decision!=='changes'
    ? db.prepare('SELECT contact FROM client_profiles WHERE station=? AND client=?').get(spot.station,spot.client)?.contact : '';
  const receipt = decision && db.prepare('SELECT decided,reviewer FROM review_signoffs WHERE take=?').get(take.id);
  const approved = decision==='approved';
  const title = approved?'Approved for download':decision==='changes'?'Changes requested':active || take.boards?.length?'Awaiting client review':'Ready for client review';
  const note = decision==='changes' ? `<blockquote class="copy">${esc(take.note)}</blockquote>
    <small class="cue-status" role="status"></small>
    <small>Start a new version to keep the feedback and recording together.</small>
    ${expired?'':`<form method="post" action="${path}/versions">${versionFields(spot)}
      <button class="button light">Revise with feedback ${icon('arrow',17)}</button></form>`}`:'';
  return `<section id="client-review">
    <p class="overline">Client review</p><h2>${title}</h2>
    ${receipt?`<p class="decision-date">${receipt.reviewer?'Submitted as '+esc(receipt.reviewer)+' · ':''}${local(receipt.decided)}</p>`:''}
    ${note}
    ${take.boards?.length?`<p class="notice">Included in ${take.boards.length} shared ${take.boards.length===1?'collection':'collections'}.
      <a href="/approvals?client=${spot.client}&amp;board=${take.boards[0].id}">Manage collection links</a>
      <small>Individual and collection links close separately.</small></p>`:''}
    ${approved?`<a class="button light" href="${path}/package?take=${encodeURIComponent(take.id)}" download>${icon('download')} Download delivery ZIP</a>
      <small>Original audio, script and approval record</small>`:''}
    ${expired?'':approvalMailPanel(db,spot,take,current,mailEnabled,contact)}
    ${active?`<label>Private link · expires ${local(take.expires)}
      <input id="review-link" readonly value="${esc(url)}"></label>
      <div class="share-actions"><button type="button" id="copy-link">${icon('copy',16)} Copy review link</button>
        <a class="button quiet" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open client review</a>
        ${decision==='changes' || expired?'':shareDraft(url,spot.title,approved?'approved':'review',contact)}</div>
      <p id="copy-status" role="status"></p>
      ${qrLink(url,'Review link')}
      <form method="post" action="${path}/revoke">${current}<input type="hidden" name="review" value="${esc(take.review)}"><button class="link">Close review link</button></form>`:
      expired?'':decision==='changes'?`<details class="restart-review">
        <summary>Review the same recording again</summary>
        <p>Restarting clears this feedback and removes this recording from shared collections. Revise instead to keep the original request.</p>
        <form method="post" action="${path}/share">${current}
          <button class="quiet">Restart review</button>
        </form>
      </details>`:`<p>${approved?'Give the client a fresh download link. The approval stays with this take.':
        'Anyone with the private link can listen, request changes or approve and download this take. The link lasts seven days.'}</p>
        <form method="post" action="${path}/share">${current}
          <button class="button ${mailEnabled && !approved?'quiet':'light'}">${icon('send',17)} ${approved?'Create download link':'Create review link'}</button>
        </form>`}
  </section>`;
}

export function reviewPage(row,{brand='',path='/review/'+encodeURIComponent(row.review),back='',onward=''}={}) {
  const ext = row.mime==='audio/wav'?'WAV':'MP3';
  return page(row.title,`<div class="review-stage">${back}
    <div class="review-meta"><span>${icon('sound')} ${brand?'Commercial review':esc(row.studio)}</span><span>Private review</span></div>
    <div class="review-console dark">
      <p class="eyebrow">Version ${row.edition} · ${row.target} sec target · ${ext}</p>
      <h1>${esc(row.title)}</h1>
      <div class="review-deck" hidden>
        <button id="review-play" title="Play" aria-label="Play recording">${icon('play',25)}${icon('pause',25)}</button>
        <div class="review-trace"><canvas height="150" width="1200" aria-hidden="true"></canvas>
          <input type="range" min="0" max="1000" value="0" aria-label="Playback position"></div>
        <output id="review-time">0:00</output>
      </div>
      <audio controls preload="metadata" aria-label="Listen to your commercial" src="${path}/audio"></audio>
      <small id="player-error" role="status"></small>
      <details><summary>Read script</summary><p class="copy">${esc(row.script)}</p></details>
    </div>
    <section class="review-choice">${row.decision==='approved'?`
      <h2>${icon('circle',23)} Approved</h2><p>Thanks for reviewing. Your approved recording is ready.</p>
      <a class="button light" href="${path}/download">${icon('download')} Download approved audio</a>`
    :row.decision==='changes'?`
      <h2>Changes requested</h2><p>The studio can now see your feedback.</p><blockquote class="copy">${esc(row.note)}</blockquote>`
    :`<h2>How does it sound?</h2>
      <p>Approve to download this version, or tell the studio what to adjust.</p>
      <form method="post" action="${path}" id="review-response">
        <label>Your name <small>Optional · included in the review record</small><input name="reviewer" maxlength="90" autocomplete="name"></label>
        <div class="share-actions"><button class="button light" name="decision" value="approved">${icon('tick')} Approve this recording</button>
          <button type="button" hidden id="feedback" class="quiet">${icon('message')} Request changes</button></div>
        <details id="feedback-panel"><summary>Request changes</summary>
          <label>What should change?<textarea name="note" rows="4" maxlength="2000" placeholder="For example, slow down the phone number."></textarea></label>
          <div class="share-actions"><button name="decision" value="changes">Send changes</button>
            <button type="button" class="quiet" hidden id="timestamp">Add playback time</button>
            <button type="button" class="link" hidden id="cancel-feedback">Cancel</button></div>
        </details>
      </form>`}
    </section>${onward}<p class="review-expiry">${icon('clock',16)} This link expires ${local(row.expires)}.</p>
    <script defer src="/review-tools.js"></script></div>`,null,{library:true,brand});
}
