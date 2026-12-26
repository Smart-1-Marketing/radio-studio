import { statfsSync } from 'node:fs';
import { transaction } from './db.js';
import { isPaid, openOrder, suiteLink, subscriptionFor, canSubscribe } from './billing-store.js';
import { esc, page } from './views.js';

const day = 86_400_000;
export const audioLimit = 128 * 1024 * 1024;
export const dailyLimit = 10;
export const packSize = 5;
const products = {
  writing: { title: 'AI script batches', table: 'writing_usage' },
  render: { title: 'AI voice attempts', table: 'render_usage' }
};
const utcDay = now => new Date(now).toISOString().slice(0,10);
const utcTime = now => new Date(now).toISOString().slice(0,16).replace('T',' ')+' UTC';

function fail(status, message) { throw Object.assign(new Error(message), {status}); }

export function initPlans(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trial_periods(
      station INTEGER PRIMARY KEY REFERENCES stations(id), ends INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS extra_credits(
      station INTEGER NOT NULL REFERENCES stations(id), kind TEXT NOT NULL CHECK(kind IN ('writing','render')),
      balance INTEGER NOT NULL CHECK(balance>=0), PRIMARY KEY(station,kind)
    );
    CREATE TABLE IF NOT EXISTS plan_requests(
      id INTEGER PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id),
      kind TEXT NOT NULL CHECK(kind IN ('writing','render','activate')),
      requested INTEGER NOT NULL, approved INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS open_requests ON plan_requests(station,kind) WHERE approved IS NULL;
  `);
}

// Only run on owner registration. Pre-existing workspaces remain active.
export function startTrial(db,station,now=Date.now()) {
  db.prepare('INSERT INTO trial_periods VALUES (?,?)').run(station,now+15*day);
}
export function trialEnds(db,station) {
  return db.prepare('SELECT ends FROM trial_periods WHERE station=?').get(station)?.ends ?? null;
}
export function isExpired(db,station,now=Date.now()) {
  const ends = trialEnds(db,station);
  return ends!==null && ends<=now && !isPaid(subscriptionFor(db,station),now);
}

export function audioBytes(db,station,exceptSpot=null) {
  const saved=db.prepare(`SELECT COALESCE(sum(length(audio)),0) AS used FROM takes
    JOIN spots ON spots.id=takes.spot WHERE station=? AND spot IS NOT ?`).get(station,exceptSpot).used;
  // Short private previews use the same space until approved or retired.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='edison_voices'").get()) return saved;
  return saved+db.prepare(`SELECT COALESCE(sum(length(preview)),0) AS used
    FROM edison_voices WHERE station=? AND preview IS NOT NULL`).get(station).used;
}
// One pilot volume is shared by all stations. Leave room for the SQLite
// write-ahead log, checkpoint and non-audio work even below individual limits.
export function volumeFree(db) {
  const file = db.location();
  if (!file) return Infinity;
  const {bavail,bsize} = statfsSync(file);
  return bavail*bsize;
}
export function requireAudioSpace(db,station,spot,bytes,free=volumeFree(db)) {
  if (audioBytes(db,station,spot)+bytes>audioLimit)
    fail(409,'This take exceeds the workspace storage limit. Check Usage or try a smaller recording.');
  if (free<64*1024*1024+2*bytes)
    fail(503,'Studio storage is low. Contact the studio operator and save a local copy.');
}

export function usageSnapshot(db,station,now=Date.now()) {
  const counts = db.prepare(`SELECT
    (SELECT count(*)+1 FROM members WHERE station=?) AS people,
    (SELECT count(*) FROM clients WHERE station=?) AS clients,
    (SELECT count(*) FROM spots WHERE station=?) AS spots,
    (SELECT count(*) FROM takes JOIN spots ON spots.id=takes.spot WHERE station=?) AS recordings`
  ).get(station,station,station,station);
  const subscription = subscriptionFor(db,station);
  const result = {subscription,trialEnds:isPaid(subscription,now)?null:trialEnds(db,station), audioBytes:audioBytes(db,station), ...counts};
  return {...result,...allowance(db,station,now)};
}
function allowance(db,station,now) {
  const result = {};
  for (const [kind,{table}] of Object.entries(products)) {
    const used = db.prepare('SELECT count FROM '+table+' WHERE station=? AND day=?').get(station,utcDay(now))?.count ?? 0;
    const extra = db.prepare('SELECT balance FROM extra_credits WHERE station=? AND kind=?').get(station,kind)?.balance ?? 0;
    result[kind] = {used,extra};
  }
  return result;
}

export function quotaNotice(db,station,{writing,render}) {
  if (!writing && !render) return '';
  const today = allowance(db,station,Date.now());
  const notices = [];
  for (const [kind,enabled] of Object.entries({writing,render})) {
    const {used,extra} = today[kind];
    const left = Math.max(0,dailyLimit-used) + extra;
    if (enabled && left<=2) notices.push(products[kind].title+' · '+left+' left');
  }
  return notices.length ? `<aside class="trial-ended">${notices.join(' · ')}. Refreshes at midnight UTC.
    <a href="/usage">Check usage</a></aside>` : '';
}

// Called inside the same BEGIN IMMEDIATE as the job claim. Provider failures
// count as attempts, while duplicate submissions and blocked calls do not.
export function reserveUsage(db,station,kind,now=Date.now()) {
  if (isExpired(db,station,now)) fail(403,'Workspace access is paused.');
  const {table,title} = products[kind];
  const {count} = db.prepare('INSERT INTO '+table+` VALUES (?,?,1) ON CONFLICT(station,day)
    DO UPDATE SET count=count+1 RETURNING count`).get(station,utcDay(now));
  if (count<=dailyLimit) return;
  const spent = db.prepare('UPDATE extra_credits SET balance=balance-1 WHERE station=? AND kind=? AND balance>0').run(station,kind);
  if (!spent.changes) fail(429,title+' are used up for today. The allowance refreshes at midnight UTC. The workspace owner can request more in Usage.');
}

// Called within the transaction that accepts a payment or manual request.
export function grantCredits(db,station,kind) {
  db.prepare(`INSERT INTO extra_credits VALUES (?,?,?)
    ON CONFLICT(station,kind) DO UPDATE SET balance=balance+excluded.balance`).run(station,kind,packSize);
}

export function approveRequest(db,id) {
  return transaction(db,() => {
    const request = db.prepare('SELECT station,kind FROM plan_requests WHERE id=? AND approved IS NULL').get(id);
    if (!request) return false;
    const {station,kind} = request;
    if (kind==='activate') {
      db.prepare('DELETE FROM trial_periods WHERE station=?').run(station);
    } else {
      if (isExpired(db,station)) fail(409,'Activate the workspace before approving more credits.');
      grantCredits(db,station,kind);
    }
    db.prepare('UPDATE plan_requests SET approved=? WHERE id=?').run(Date.now(),id);
    return true;
  });
}

function requestButton(kind,label,pending) {
  if (pending.has(kind)) return '<p class="notice" role="status">Request pending approval</p>';
  return `<form method="post" action="/usage/request"><button name="kind" value="${kind}">${label}</button></form>`;
}

function usagePanel(kind,{used,extra},station,pending,available,online) {
  const {title} = products[kind];
  const remaining = Math.max(dailyLimit-used,0);
  return `<article class="usage-panel">
    <h3>${title}</h3>
    <p class="usage-number">${remaining} <span>of ${dailyLimit} left today</span></p>
    <progress aria-label="${title} used today" value="${Math.min(used,dailyLimit)}" max="${dailyLimit}"></progress>
    <p>${used} used today · ${extra} extra left</p>
    ${station.expired ? '<small>Paused until activation.</small>' : !available ? '<small>AI provider is not connected.</small>' :
      !remaining && !extra ? '<p class="quota-warning">Limit reached. Manual work is still available.</p>' :
      remaining<=2 && !extra ? '<p class="quota-warning">Running low for today</p>' : ''}
    ${!station.expired && station.role==='owner' && (available || pending.has(kind))
      ? online && !pending.has(kind) ? '<a class="button" href="/billing">Buy extra credits</a>'
        : requestButton(kind,'Request '+packSize+' extra',pending) : ''}
  </article>`;
}

function planDetails(station,usage,pending,billing) {
  const sub = usage.subscription;
  const owner = station.role==='owner';
  if (sub?.status==='processing') return `<p class="notice">Renewal processing.
    ${owner?'<a href="/billing">Check payment status</a>':'Ask the workspace owner to check Billing.'}</p>`;
  if (isPaid(sub)) return `<section class="plan-info"><h2>Monthly subscription</h2>
    <p>${sub.cancelAtEnd?'Ends':'Renews'} ${utcTime(sub.periodEnd)}.</p>
    ${owner?'<a class="button light" href="/billing">Manage billing</a>':''}</section>`;
  if (usage.trialEnds===null) return '<p class="notice">Active workspace · No trial deadline</p>';
  const action = !owner ? 'Your workspace owner can manage access.'
    : pending.has('activate') || (!billing && canSubscribe(usage.trialEnds,sub))
      ? requestButton('activate','Request full access',pending)
      : '<a class="button light" href="/billing">Review billing</a>';
  return `<section class="plan-info"><h2>${sub?'Workspace access':'15-day trial'}</h2>
    <p>Trial ${station.expired?'ended':'ends'} ${utcTime(usage.trialEnds)}.
    ${sub?'Check your subscription status in Billing.':'You can still view work and download recordings after the trial. No automatic charge.'}</p>
    ${action}</section>`;
}

export function registerPlans(app,{db,writing,render,isOperator,billing:stripe}) {
  app.get('/usage',(req,res) => {
    const station = req.station;
    const now = Date.now();
    const billing = stripe || suiteLink(db,station.id);
    const usage = usageSnapshot(db,station.id,now);
    const pending = new Set(db.prepare('SELECT kind FROM plan_requests WHERE station=? AND approved IS NULL')
      .all(station.id).map(row=>row.kind));
    const owner = station.role==='owner';
    const totals = ['writing_usage','render_usage'].map(table =>
      db.prepare('SELECT COALESCE(SUM(count),0) AS count FROM '+table+' WHERE station=? AND day BETWEEN ? AND ?')
        .get(station.id,utcDay(now-29*day),utcDay(now)).count);
    const mb = 1024*1024;
    res.send(page('Usage',`
      <p class="overline">${esc(station.name)} · Workspace #${station.id}</p>
      <p>${esc(station.email)} · ${owner?'Owner':'Member'}
      ${isOperator(db,station)?' · <a href="/admin">Manage workspaces</a>':''}</p>
      ${planDetails(station,usage,pending,billing)}
      <dl class="studio-counts">
        <div><dt>Team size</dt><dd>${usage.people}</dd></div>
        <div><dt>Clients</dt><dd>${usage.clients}</dd></div>
        <div><dt>Spots &amp; versions</dt><dd>${usage.spots}</dd></div>
        <div><dt>Recordings</dt><dd>${usage.recordings}</dd></div>
      </dl>
      <section><h2>Daily allowance</h2>
        <p>Shared by the team. Refreshes at midnight UTC. Next refresh on ${utcDay(now+day)}.</p>
        <div class="usage-grid">${usagePanel('writing',usage.writing,station,pending,writing,billing)}
          ${usagePanel('render',usage.render,station,pending,render,billing)}</div>
        <p>One batch writes three script options. Each AI attempt counts, even if the provider fails. Manual scripts, recordings and uploads use no AI credits.</p>
        ${writing || render ? `<p>${billing?'Owners can buy five extra credits at a time in Billing.':owner?'Requests go to the studio operator for approval.':'Ask your workspace owner to request extras.'} Extras are used after the daily allowance and carry over until used.</p>` : ''}
        <small>Last 30 days including today · ${totals[0]} script batches · ${totals[1]} voice attempts</small>
      </section>
      <section><h2>Audio storage</h2>
        <p>${(usage.audioBytes/mb).toFixed(2)} of ${audioLimit/mb} MiB used</p>
        <progress aria-label="Audio storage used" value="${usage.audioBytes}" max="${audioLimit}"></progress>
        <p>Saved versions count toward storage. Storage does not reset daily. At capacity, new audio must fit within the remaining space.</p>
      </section>`,station));
  });
  app.post('/usage/request',(req,res) => {
    const {id,role} = req.station;
    if (role!=='owner') fail(403,'Only the workspace owner can request changes.');
    const kind = req.body?.kind;
    if (!['writing','render','activate'].includes(kind)) fail(400,'Choose a valid request.');
    transaction(db,() => {
      if (stripe || suiteLink(db,id) || openOrder(db,id,kind==='activate'?'subscription':kind))
        fail(409,'Use Billing to manage online payments.');
      if (kind==='activate' && !canSubscribe(trialEnds(db,id),subscriptionFor(db,id)))
        fail(409,'Check your existing workspace plan.');
      if (kind!=='activate' && isExpired(db,id)) fail(403,'Request full access before requesting more credits.');
      if ((kind==='writing' && !writing) || (kind==='render' && !render)) fail(503,'This AI provider is not connected.');
      db.prepare(`INSERT INTO plan_requests(station,kind,requested) VALUES (?,?,?)
        ON CONFLICT(station,kind) WHERE approved IS NULL DO NOTHING`).run(id,kind,Date.now());
    });
    res.redirect(303,'/usage');
  });
}
