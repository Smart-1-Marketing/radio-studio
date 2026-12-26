import { issueInvite, transaction } from './db.js';
import { approveRequest, audioLimit, dailyLimit, packSize, usageSnapshot, volumeFree } from './plans.js';
import { billingCustomer } from './billing-store.js';
import { createPairing, disconnectSuite, suiteLink } from './suite-store.js';
import { resolveTrialRequest, trialQueue } from './trial-requests.js';
import { esc, page } from './views.js';
import { registerLaunch } from './launch.js';

export function initOperator(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS station_operators(
    station INTEGER PRIMARY KEY REFERENCES stations(id) ON DELETE CASCADE,
    email TEXT NOT NULL
  )`);
}

function validId(id) {
  return (typeof id === 'number' || typeof id === 'string') &&
    /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}

// Only the service CLI can grant access. Verify both identifiers since owners
// choose their own address during signup.
export function setOperator(db, stationId, email, enabled) {
  if (!validId(stationId) || typeof email !== 'string' || !email.trim() || typeof enabled !== 'boolean')
    throw new Error('Provide a workspace ID, owner email and access setting.');
  const owner = email.trim().toLowerCase();
  transaction(db, () => {
    if (!db.prepare('SELECT 1 FROM stations WHERE id=? AND email=?').get(stationId,owner))
      throw new Error('Workspace and owner email do not match.');
    if (!enabled) {
      db.prepare('DELETE FROM station_operators WHERE station=?').run(stationId);
      return;
    }
    db.prepare('INSERT OR REPLACE INTO station_operators VALUES (?,?)').run(stationId,owner);
    // Require fresh owner authentication before exposing other workspaces.
    db.prepare(`DELETE FROM sessions WHERE station=?
      AND NOT EXISTS (SELECT 1 FROM member_sessions m WHERE m.hash=sessions.hash)`).run(stationId);
  });
}

export function isOperator(db, station) {
  return station?.role === 'owner' && Boolean(db.prepare(`SELECT 1 FROM station_operators o
    JOIN stations s ON s.id=o.station AND s.email=o.email WHERE o.station=? AND o.email=?`)
    .get(station.id,station.email));
}

function connection(db,id,requests) {
  const link = suiteLink(db,id);
  if (link) return `<details class="suite-admin connected">
    <summary>EDISON connected · Smart 1 Suite</summary>
    <p>${esc(link.email)}<small>${link.syncedAt?'Last sync · '+new Date(link.syncedAt).toUTCString():'Waiting for the first sync'}</small></p>
    <form action="/admin/suite/pair" method="post">
      <input type="hidden" name="repair" value="yes">
      <p>If sync stops after an EDISON security change, reconnect the same Suite contact. Existing payments stay linked.</p>
      <button name="station" value="${id}">Create reconnection code</button>
    </form>
    <p>Reconnecting or disconnecting ends EDISON sign-ins and clears personal links. Radio Studio passwords still work.</p>
    <p>Disconnecting stops sync and leaves past payments in place. Settle open checkouts and end any subscription in Smart 1 Suite first.</p>
    <form action="/admin/suite/disconnect" method="post">
      <label><input type="checkbox" name="confirm" value="yes" required>Disconnect workspace #${id} from EDISON and Smart 1 Suite</label>
      <button class="disconnect" name="station" value="${id}">Disconnect workspace</button>
    </form>
  </details>`;
  const blocked = billingCustomer(db,id) ? 'This workspace already has a Stripe billing account.'
    : requests.some(r => r.station===id) ? 'Resolve all pending requests before connecting.' : '';
  return `<details class="suite-admin">
    <summary>Connect EDISON and Smart 1 Suite</summary>
    ${blocked?`<small>${blocked}</small>`:`<p>Verify the owner’s identity independently before pairing. EDISON will sync billing and workspace usage with this account.</p>
      <form action="/admin/suite/pair" method="post">
        <button name="station" value="${id}">Create pairing code</button>
      </form>`}
  </details>`;
}

function dashboard(db,station,result) {
  const now = Date.now();
  const freeMiB = Math.floor(volumeFree(db)/1048576);
  const accounts = db.prepare('SELECT id,name,email FROM stations ORDER BY name COLLATE NOCASE').all();
  const totals = new Map(accounts.map(account => [account.id,usageSnapshot(db,account.id,now)]));
  const requests = db.prepare(`SELECT p.id,p.kind,p.requested,p.station,s.name,s.email
    FROM plan_requests p JOIN stations s ON s.id=p.station
    WHERE p.approved IS NULL ORDER BY p.requested,p.id`).all();
  const actions = { writing:'Add '+packSize+' script batches', render:'Add '+packSize+' voice attempts', activate:'Activate workspace' };
  const workspace = s => `<strong>${esc(s.name)}</strong> <small>${esc(s.email)}</small>`;
  const expired = ends => ends !== null && ends <= now;
  return page('Studio admin',`
    <a class="button light" href="/operator/launch">Launch dashboard</a>
    ${result==='approved'?'<p role="status" class="notice">Request approved.</p>':
      result==='dismissed'?'<p role="status" class="notice">Trial request dismissed.</p>':
      result==='disconnected'?'<p role="status" class="notice">Workspace disconnected from EDISON and Smart 1 Suite.</p>':
      result==='closed'?'<p role="status" class="notice">This request is no longer pending.</p>':''}
    ${freeMiB<160?'<p class="quota-warning" role="alert">Shared storage is low. '+freeMiB+' MiB free. Increase disk capacity soon to keep all studios recording.</p>':''}
    <section><div class="section-heading"><h2>Pending requests</h2><span class="counter">${requests.length}</span></div>
      ${requests.length ? `<p>Approvals take effect immediately. Activation removes the trial end date. No payment is collected.</p>
        <ul class="client-list">${requests.map(r => `<li id="pending-${r.id}">${workspace(r)}
          <small>Requested ${new Date(r.requested).toUTCString()}</small>
          ${r.kind !== 'activate' && expired(totals.get(r.station).trialEnds)
            ? `<p>${actions[r.kind]} · Awaiting activation</p>`
            : `<form method="post" action="/admin/approve"><button name="request" value="${r.id}">${actions[r.kind]}</button></form>`}
        </li>`).join('')}</ul>` : '<p>No requests waiting.</p>'}
    </section>
    ${trialQueue(db)}
    <section><h2>New workspace</h2>
      <p>The 15-day trial starts at signup. To invite someone to your existing workspace, use <a href="/team">Team</a>.</p>
      <form action="/admin/invite" method="post"><button>Create trial invitation</button></form>
    </section>
    <section><div class="section-heading"><h2>Workspace usage</h2><span class="counter">${accounts.length}</span></div>
      <p>Today’s totals include extra credits used. The daily allowance of ${dailyLimit} per AI tool refreshes at midnight UTC.</p>
      <ul class="client-list">${accounts.map(s => {
        const {writing,render,audioBytes,trialEnds,people,clients,spots,recordings,subscription} = totals.get(s.id);
        const plan = subscription ? 'Subscription · '+esc(subscription.status)+(subscription.periodEnd?' · Period ends '+new Date(subscription.periodEnd).toUTCString():'')
          : trialEnds === null ? 'Active' : (expired(trialEnds) ? 'Trial ended ' : 'Trial ends ')+new Date(trialEnds).toUTCString();
        return `<li id="workspace-${s.id}">${workspace(s)}<small>#${s.id} · ${plan}</small>
          <small>Team size · ${people} · Clients · ${clients} · Spots and versions · ${spots} · Recordings · ${recordings}</small>
          <small>Script batches · ${writing.used} today · ${writing.extra} extra left</small>
          <small>Voice attempts · ${render.used} today · ${render.extra} extra left</small>
          <small>Audio · ${(audioBytes/1048576).toFixed(1)} of ${audioLimit/1048576} MiB</small>
          ${connection(db,s.id,requests)}</li>`;
      }).join('')}</ul>
    </section>`,station);
}

export function registerOperator(app,db,origin='') {
  registerLaunch(app,db,isOperator);
  app.use('/admin',(req,res,next) => {
    if (!isOperator(db,req.station)) return res.sendStatus(403);
    next();
  });
  app.get('/admin',(req,res) => res.send(dashboard(db,req.station,req.query.result)));
  app.post('/admin/suite/pair',(req,res) => {
    const id = req.body?.station;
    if (!validId(id)) return res.sendStatus(400);
    const owner = db.prepare('SELECT id,name,email FROM stations WHERE id=?').get(id);
    if (!owner) return res.sendStatus(404);
    const code = createPairing(db,owner.id,req.body.repair==='yes');
    res.send(page('Connect to EDISON',`<section>
      <h2>${esc(owner.name)} · #${owner.id}</h2>
      <p>Verify the owner’s identity independently. A matching email address alone is insufficient.</p>
      <p>Open <a href="https://smart1.agency/tools/subscriptions/#radio-studio" target="_blank" rel="noopener noreferrer">EDISON subscriptions</a> and enter the owner email <strong>${esc(owner.email)}</strong> and the code below.</p>
      <p>Keep this code private. It appears once and expires in 10 minutes. Enter it only in EDISON.</p>
      <label>Pairing code<textarea id="review-link" class="suite-code" rows="3" readonly spellcheck="false" autocomplete="off">${esc(code)}</textarea></label>
      <button id="copy-link" data-label="Pairing code" type="button">Copy pairing code</button><span id="copy-status" role="status"></span>
      <script defer src="/editor-tools.js"></script>
    </section><p><a href="/admin">Back to Studio admin</a></p>`,req.station));
  });
  app.post('/admin/suite/disconnect',(req,res) => {
    const id = req.body?.station;
    if (!validId(id) || req.body.confirm!=='yes') return res.sendStatus(400);
    disconnectSuite(db,Number(id));
    res.redirect(303,'/admin?result=disconnected');
  });
  app.post('/admin/approve',(req,res) => {
    const id = req.body?.request;
    if (!validId(id)) return res.sendStatus(400);
    const approved = approveRequest(db,Number(id));
    res.redirect(303,approved?'/admin?result=approved':'/admin?result=closed');
  });
  function invitation(station,code,email) {
    return page('Trial invitation',`<section>
      ${email?`<p>This invitation works only for <strong>${esc(email)}</strong>. Share it only with that address. No email has been sent.</p>`:''}
      <p>Send both lines privately to the new workspace owner. The code works once, expires in 7 days and is only shown here.</p>
      <label>Signup link and invitation code<textarea id="review-link" rows="4" readonly>${esc(origin)}/join
${code}</textarea></label>
      <button id="copy-link" data-label="Invitation" type="button">Copy invitation</button><span id="copy-status" role="status"></span>
      <script defer src="/editor-tools.js"></script>
      </section><p><a href="/admin">Back to Studio admin</a></p>`,station);
  }
  app.post('/admin/invite',(req,res) => res.send(invitation(req.station,issueInvite(db))));
  for (const action of ['approve','dismiss']) app.post('/admin/trial/'+action,(req,res)=>{
    const id = req.body?.id;
    if (!validId(id)) return res.sendStatus(400);
    const request = resolveTrialRequest(db,Number(id),action==='approve');
    if (!request) return res.redirect(303,'/admin?result=closed');
    if (request.dismissed) return res.redirect(303,'/admin?result=dismissed');
    res.send(invitation(req.station,request.code,request.email));
  });
}
