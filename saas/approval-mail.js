import { token,digest,transaction } from './db.js';
import { isExpired } from './plans.js';
import { approvalMessage } from './approval-mail-templates.js';
import { esc } from './views.js';
import { icon } from './icons.js';

const day=86400000;
const week=7*day;
const key=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const fail=(status,message)=>{ throw Object.assign(new Error(message),{status}); };

function address(value) {
  if (typeof value!=='string' || value.length>254 || /[\r\n]/.test(value)) return '';
  const parts=value.trim().toLowerCase().split('@');
  const [local,domain]=parts;
  if (parts.length!==2 || !/^[a-z\d_+.-]{1,64}$/.test(local) || /(^\.|\.\.|\.$)/.test(local)) return '';
  const labels=domain.split('.');
  return labels.length>=2 && /^[a-z]{2,63}$/.test(labels.at(-1)) &&
    labels.every(p=>/^[a-z\d-]{1,63}$/.test(p) && !p.startsWith('-') && !p.endsWith('-')) ? parts.join('@') : '';
}

// Opt in separately from password recovery. A deployment with just a reset
// sender must never start sending client emails.
export function createApprovalSender({RESEND_API_KEY:secret,RADIO_APPROVAL_FROM:from}=process.env,request=fetch) {
  if (!secret || !from) return;
  return async ({to,subject,text,html,idempotencyKey})=>{
    const response=await request('https://api.resend.com/emails',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json','Idempotency-Key':idempotencyKey},
      body:JSON.stringify({from,to:[to],subject,text,html})
    });
    if (!response.ok) {
      const temporary=[408,409,429].includes(response.status) || response.status>=500;
      throw Object.assign(new Error('Review email failed.'),{temporary});
    }
  };
}

function initMail(db) {
  // Keep a short independent ledger so replacing takes cannot reset the
  // daily send limits. Never copy a private link or an audio blob into it.
  db.exec(`CREATE TABLE IF NOT EXISTS approval_mail(
    id TEXT PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id),
    member INTEGER, producer TEXT NOT NULL, recipient TEXT NOT NULL,
    spot INTEGER NOT NULL, take TEXT NOT NULL, link TEXT NOT NULL UNIQUE,
    origin TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
    title TEXT NOT NULL, brand TEXT NOT NULL, slogan TEXT NOT NULL, theme TEXT NOT NULL,
    reminder INTEGER NOT NULL, notify INTEGER NOT NULL, delivery INTEGER NOT NULL,
    stopped INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0,
    fingerprint TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS approval_mail_owner ON approval_mail(station,created);
  CREATE INDEX IF NOT EXISTS approval_mail_to ON approval_mail(recipient,created);
  CREATE TABLE IF NOT EXISTS approval_mail_jobs(
    run TEXT NOT NULL REFERENCES approval_mail(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, due INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0, started INTEGER, claim TEXT, sent INTEGER,
    PRIMARY KEY(run,kind)
  );
  CREATE INDEX IF NOT EXISTS approval_mail_due ON approval_mail_jobs(status,due);`);
  // Preserve the channel the producer selected. Never forward existing
  // Resend recipients to Suite if the service configuration changes.
  if (!db.prepare('PRAGMA table_info(approval_mail)').all().some(c=>c.name==='channel'))
    db.exec("ALTER TABLE approval_mail ADD COLUMN channel TEXT NOT NULL DEFAULT 'resend'");
}

function enqueue(db,run,kind,due) {
  db.prepare('INSERT OR IGNORE INTO approval_mail_jobs(run,kind,due) VALUES(?,?,?)').run(run,kind,due);
}

function stop(db,id,clientOnly=false) {
  db.prepare(clientOnly?'UPDATE approval_mail SET muted=1 WHERE id=?':'UPDATE approval_mail SET stopped=1 WHERE id=?').run(id);
  db.prepare(`UPDATE approval_mail_jobs SET status='stopped' WHERE run=? AND status='queued'
    ${clientOnly?"AND kind IN ('invite','reminder','delivery')":''}`).run(id);
}

function find(db,review) {
  return key(review) && db.prepare('SELECT * FROM approval_mail WHERE link=?').get(digest(review));
}

// Called inside decideReview's write lock for both individual and collection
// links. A decision on the recording retires all its outstanding reminders.
export function approvalDecision(db,take,decision) {
  const row=db.prepare('SELECT review FROM takes WHERE id=?').get(take);
  const run=find(db,row?.review);
  const now=Date.now();
  if (!run || run.take!==take || run.stopped || run.expires<=now) return;
  db.prepare("UPDATE approval_mail_jobs SET status='stopped' WHERE run=? AND kind IN ('invite','reminder') AND status='queued'").run(run.id);
  if (run.notify) enqueue(db,run.id,decision,now);
  if (decision==='approved' && run.delivery && !run.muted &&
      db.prepare("SELECT 1 FROM approval_mail_jobs WHERE run=? AND kind='invite' AND status='sent'").get(run.id))
    enqueue(db,run.id,'delivery',now);
}

export function publicApprovalMail(app,db) {
  initMail(db);
  app.post('/review/:key/mute',(req,res)=>{
    const review=req.params.key;
    transaction(db,()=>{
      const run=find(db,review);
      const open=run && db.prepare('SELECT 1 FROM takes WHERE id=? AND review=? AND expires>?').get(run.take,review,Date.now());
      if (!open) fail(404,'This review link is closed.');
      stop(db,run.id,true);
    });
    res.redirect(303,'/review/'+review);
  });
}

export function mutePanel(db,review) {
  const run=find(db,review);
  if (!run || run.stopped || (!run.delivery && !run.reminder)) return '';
  if (run.muted) return '<small role="status" class="mail-mute">Follow-up emails stopped for this review.</small>';
  return `<form method="post" action="/review/${review}/mute" class="mail-mute">
    <button class="link">Stop follow-up emails for this review</button></form>`;
}

function createRun(db,req,origin,channel) {
  const now=Date.now();
  const station=req.station.id;
  const body=req.body || {};
  const {request_id:id,take,version,review='',reminder='0',notify='0',delivery='0'}=body;
  const recipient=address(body.email),producer=address(req.station.email);
  if (!recipient || !producer) fail(400,'Use one valid client email address and a valid workspace email.');
  if (!key(id) || !key(take) || (review!=='' && !key(review)) || !['0','1','2','3'].includes(reminder)
    || !['0','1'].includes(notify) || !['0','1'].includes(delivery)) fail(400,'Check the review settings and try again.');
  if (isExpired(db,station,now)) fail(403,'Workspace access is paused.');
  const spot=req.spot.id;
  const fingerprint=digest(JSON.stringify({station,producer,recipient,spot,take,version,review,reminder,notify,delivery}));
  const earlier=db.prepare('SELECT fingerprint FROM approval_mail WHERE id=?').get(id);
  if (earlier) {
    if (fingerprint!==earlier.fingerprint) fail(409,'Reopen this spot to check the recipient and link.');
    return;
  }
  const t=db.prepare(`SELECT t.review,t.expires,t.version,t.decision,s.title,coalesce(b.display_name,a.name) AS brand,
      coalesce(b.slogan,'') AS slogan,coalesce(b.theme,'coral') AS theme
    FROM takes t JOIN spots s ON s.id=t.spot AND s.version=t.version
    JOIN stations a ON a.id=s.station LEFT JOIN station_branding b ON b.station=s.station
    WHERE s.station=? AND s.id=? AND t.id=?`).get(station,spot,take);
  if (!t || String(t.version)!==version || t.decision || (t.expires>now?t.review:'')!==review)
    fail(409,'The recording or review changed. Reopen the spot.');
  if (review && find(db,review)) fail(409,'Email is already set up for this review. Close its link to change recipients.');
  const expires=review?t.expires:now+week;
  if (expires<=now+Number(reminder)*day+60000)
    fail(409,'Choose a shorter reminder or create a fresh link before sending.');
  const daily=db.prepare('SELECT count(*) AS n FROM approval_mail WHERE station=? AND created>?').get(station,now-day);
  const same=db.prepare('SELECT count(*) AS n FROM approval_mail WHERE station=? AND recipient=? AND created>?')
    .get(station,recipient,now-day);
  if (daily.n>=50 || same.n>=10) fail(429,'This workspace reached its email limit. Share a private link manually.');
  const link=review || token();
  if (!review) db.prepare('UPDATE takes SET review=?,expires=? WHERE id=?').run(link,expires,take);
  db.prepare(`INSERT INTO approval_mail(id,station,member,producer,recipient,spot,take,link,origin,created,expires,
    title,brand,slogan,theme,reminder,notify,delivery,fingerprint,channel) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id,station,req.station.memberId,producer,recipient,spot,take,digest(link),origin,now,expires,
      t.title,t.brand,t.slogan,t.theme,Number(reminder),Number(notify),Number(delivery),fingerprint,channel);
  enqueue(db,id,'invite',now);
  return id;
}

export function registerApprovalMail(app,{db,origin,sendApprovalMail,sessionStation}) {
  app.post('/spots/:id/approval-mail',async(req,res,next)=>{
    try {
      if (!sendApprovalMail || (sendApprovalMail.ready && !await sendApprovalMail.ready())) fail(503,'Studio email is unavailable. Create a review link and share it manually.');
      const station=sessionStation(req.sessionHash);
      if (station?.id!==req.station.id || station.memberId!==req.station.memberId)
        fail(403,'Sign in again to send this review.');
      const channel=sendApprovalMail.channel || 'resend';
      if ((req.body?.channel || 'resend')!==channel) fail(409,'Email settings changed. Reopen the recording and confirm the recipient.');
      const only=transaction(db,()=>createRun(db,req,origin,channel));
      if (only) await dispatchApprovalMail({db,origin,sendApprovalMail,only});
      res.redirect(303,'/spots/'+req.spot.id+'#client-review');
    } catch (err) {next(err);}
  });
  app.post('/spots/:id/approval-mail/stop',(req,res)=>{
    transaction(db,()=>{
      const run=key(req.body?.request_id) && db.prepare('SELECT id FROM approval_mail WHERE id=? AND station=? AND spot=?')
        .get(req.body.request_id,req.station.id,req.spot.id);
      if (!run) fail(404,'Review email is unavailable.');
      stop(db,run.id);
    });
    res.redirect(303,'/spots/'+req.spot.id+'#client-review');
  });
}

// A bounded lease lets another worker resume a request after a restart.
// Provider retries use one stable key and identical payload for at most 12 h.
function claimJob(db,now,origin,only,channel) {
  const job=db.prepare(`SELECT * FROM approval_mail_jobs WHERE status='queued' AND due<=?
    AND (? IS NULL OR run=?) AND run IN (SELECT id FROM approval_mail WHERE channel=?)
    ORDER BY due,run,kind LIMIT 1`).get(now,only,only,channel);
  if (!job) return;
  const run=db.prepare('SELECT * FROM approval_mail WHERE id=?').get(job.run);
  const current=liveTake(db,run,now);
  if (!current || run.origin!==origin) {
    stop(db,run.id);
    return {skip:true};
  }
  const customer=['invite','reminder','delivery'].includes(job.kind);
  const required=job.kind==='delivery'?'approved':customer?null:job.kind;
  if (current.decision!==required || (customer && run.muted)) {
    db.prepare("UPDATE approval_mail_jobs SET status='stopped' WHERE run=? AND kind=?").run(run.id,job.kind);
    return {skip:true};
  }
  if (job.attempts>=4 || (job.started && now-job.started>day/2)) {
    db.prepare("UPDATE approval_mail_jobs SET status='failed' WHERE run=? AND kind=?").run(run.id,job.kind);
    return {skip:true};
  }
  const claim=token();
  db.prepare(`UPDATE approval_mail_jobs SET due=?,claim=?,started=coalesce(started,?),attempts=attempts+1
     WHERE run=? AND kind=?`).run(now+60000,claim,now,run.id,job.kind);
  return {run,job,claim,review:current.review,required,customer};
}

function liveTake(db,run,now=Date.now()) {
  const current=db.prepare(`SELECT t.review,t.expires,t.decision,CASE WHEN ? IS NULL THEN a.email ELSE m.email END AS email
    FROM takes t JOIN spots s ON s.id=t.spot AND s.version=t.version JOIN stations a ON a.id=s.station
    LEFT JOIN members m ON m.id=? AND m.station=s.station WHERE t.id=? AND s.station=? AND s.id=?`)
    .get(run.member,run.member,run.take,run.station,run.spot);
  if (run.stopped || run.expires<=now || !current?.review || digest(current.review)!==run.link ||
    current.expires!==run.expires || address(current.email)!==run.producer || isExpired(db,run.station,now)) return;
  return current;
}

function redeem(db,work) {
  const {run,job,claim,customer,required}=work;
  // Recheck the operator and link before releasing the address. Marking
  // redemption durably prevents duplicate delivery on service restart.
  const fresh=db.prepare('SELECT * FROM approval_mail WHERE id=?').get(run.id);
  if (!fresh || (customer && fresh.muted) || liveTake(db,fresh)?.decision!==required) return false;
  return db.prepare(`UPDATE approval_mail_jobs SET status='unconfirmed'
    WHERE run=? AND kind=? AND claim=? AND status='queued'`).run(run.id,job.kind,claim).changes===1;
}

export async function dispatchApprovalMail({db,origin,sendApprovalMail,only=null,now=Date.now()}) {
  if (!sendApprovalMail || (sendApprovalMail.ready && !await sendApprovalMail.ready())) return false;
  const work=transaction(db,()=>claimJob(db,now,origin,only,sendApprovalMail.channel || 'resend'));
  if (!work) return false;
  if (work.skip) return true;
  const {run,job,claim,review}=work;
  let status='sent';
  try {
    if (run.channel==='suite') {
      const {brand,title,slogan,theme,expires,spot}=run;
      const delivery={brand,title,slogan,theme,expires,spot,kind:job.kind,
        to:work.customer?run.recipient:run.producer,review:work.customer?review:''};
      await sendApprovalMail(delivery,()=>transaction(db,()=>redeem(db,work)));
    } else {
      await sendApprovalMail({...approvalMessage(run,job.kind,review),idempotencyKey:'radio-'+run.id+'-'+job.kind});
    }
  } catch (err) {
    status=err?.uncertain?'unconfirmed':err?.temporary===false || job.attempts>=3 ? 'failed':'queued';
  }
  transaction(db,()=>{
    const retry=now+([1,5,30][job.attempts] || 30)*60000;
    const success=db.prepare(`UPDATE approval_mail_jobs SET status=?,due=?,sent=?,claim=NULL
      WHERE run=? AND kind=? AND claim=? AND status IN ('queued','unconfirmed')`)
      .run(status,retry,status==='sent'?now:null,run.id,job.kind,claim);
    if (!success.changes || job.kind!=='invite' || status!=='sent') return;
    // The client may have decided, unsubscribed or had the link revoked
    // between Suite receiving the ticket and confirming acceptance.
    const fresh=db.prepare('SELECT * FROM approval_mail WHERE id=?').get(run.id);
    if (!fresh || fresh.muted) return;
    const current=liveTake(db,fresh,now);
    if (!current) return;
    if (current.decision==='approved' && fresh.delivery) enqueue(db,run.id,'delivery',now);
    else if (!current.decision && run.reminder) {
      const due=now+run.reminder*day;
      if (due<run.expires) enqueue(db,run.id,'reminder',due);
    }
  });
  return true;
}

export function startApprovalWorker({db,origin,sendApprovalMail}) {
  let busy=false,cleanup=0;
  async function tick() {
    if (busy) return;
    busy=true;
    try {
      const now=Date.now();
      if (cleanup<=now) {
        db.prepare('DELETE FROM approval_mail WHERE expires<=? AND created<=?').run(now,now-day);
        cleanup=now+3600000;
      }
      if (!sendApprovalMail) return;
      for (let n=0;n<25;n++) {
        if (!await dispatchApprovalMail({db,origin,sendApprovalMail})) break;
      }
    } catch {
      console.error('Review mail processing paused. Retrying on the next interval.');
    } finally {busy=false;}
  }
  const timer=setInterval(tick,30000);
  timer.unref();
  void tick();
  return timer;
}

function local(ms) {
  const time=new Date(ms);
  return `<time data-local datetime="${time.toISOString()}">${time.toUTCString()}</time>`;
}

export function approvalMailPanel(db,spot,take,current,enabled,contact) {
  const active=take.review && take.expires>Date.now()?take.review:'';
  const path='/spots/'+spot.id+'/approval-mail';
  const run=find(db,active);
  if (run) {
    const jobs=db.prepare('SELECT * FROM approval_mail_jobs WHERE run=? ORDER BY rowid').all(run.id);
    const label={invite:'Review',reminder:'Reminder',approved:'Producer update',changes:'Producer update',delivery:'Download link'};
    const log=jobs.filter(j=>j.status!=='stopped').map(j=>{
      const state=j.status==='sent'?'sent · '+local(j.sent):j.status==='failed'?'could not be sent':
        j.status==='unconfirmed'?'delivery unconfirmed · check before resending':j.attempts?'waiting to retry':j.kind==='reminder'?'scheduled for '+local(j.due):'queued';
      return `<li>${label[j.kind]} ${state}</li>`;
    }).join('');
    const paused=!enabled || (enabled==='suite')!==(run.channel==='suite');
    const note=run.stopped?'Emails stopped for this review.':paused?'Studio email is paused. Share the link manually.':
      jobs.some(j=>j.status==='failed')?'Check the status above. You can share the private link manually.':
      run.muted?'The client turned off follow-up emails.':'';
    const stopButton=!run.stopped && (jobs.some(j=>j.status==='queued') ||
      (!take.decision && (run.notify || (run.delivery && !run.muted))));
    return `<div class="mail-status" role="status">
      <strong>${icon('send',16)} ${esc(run.recipient)}</strong><ul>${log}</ul>
      ${note?`<small>${note}</small>`:''}
      ${stopButton?`<form method="post" action="${path}/stop">
        <input type="hidden" name="request_id" value="${run.id}">
        <button class="link">Stop scheduled emails</button>
      </form>`:''}
    </div>`;
  }
  if (take.decision) return '';
  if (!enabled) return `<details class="mail-help">
    <summary>Automated emails</summary>
    <small>Ask your studio administrator to connect a verified sender for review emails, reminders and automatic delivery after approval. For now, ${active?'use Draft email to share this link.':'create a review link and choose Draft email.'}</small>
  </details>`;
  return `<form class="mail-invite" method="post" action="${path}">
    ${current}<input type="hidden" name="request_id" value="${token()}">
    <input type="hidden" name="review" value="${active}">
    ${enabled==='suite'?'<input type="hidden" name="channel" value="suite"><small>Smart 1 Suite sends these emails through EDISON and may create a contact for each recipient.</small>':''}
    <label>Client email<input type="email" name="email" autocomplete="off" placeholder="client@example.com"
      value="${esc(address(contact))}" maxlength="254" required></label>
    <small>By default, you’ll get their decision and they’ll get a download link after approval.</small>
    <details>
      <summary>Advanced options</summary>
      <label>Remind if still waiting<select name="reminder">
        <option value="0">No reminder</option>
        ${[1,2,3].filter(n=>!active || take.expires>Date.now()+n*day+60000).map(n=>
          `<option value="${n}">Once after ${n} day${n===1?'':'s'}</option>`).join('')}
      </select></label>
      <label class="mail-check"><input type="checkbox" name="notify" value="1" checked>Email me their decision</label>
      <label class="mail-check"><input type="checkbox" name="delivery" value="1" checked>Send the approved download</label>
    </details>
    <button class="button light">${icon('send',17)} Send review</button>
  </form>`;
}
