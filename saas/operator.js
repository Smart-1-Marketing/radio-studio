import { issueInvite, transaction } from './db.js';
import { approveRequest, audioLimit, dailyLimit, packSize, usageSnapshot } from './plans.js';
import { esc, page } from './views.js';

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

function dashboard(db,station,result) {
  const now = Date.now();
  const accounts = db.prepare('SELECT id,name,email FROM stations ORDER BY name COLLATE NOCASE').all();
  const totals = new Map(accounts.map(account => [account.id,usageSnapshot(db,account.id,now)]));
  const requests = db.prepare(`SELECT p.id,p.kind,p.requested,p.station,s.name,s.email
    FROM plan_requests p JOIN stations s ON s.id=p.station
    WHERE p.approved IS NULL ORDER BY p.requested,p.id`).all();
  const actions = { writing:'Add '+packSize+' script batches', render:'Add '+packSize+' voice attempts', activate:'Activate workspace' };
  const workspace = s => `<strong>${esc(s.name)}</strong> <small>${esc(s.email)}</small>`;
  const expired = ends => ends !== null && ends <= now;
  return page('Studio admin',`
    ${result==='approved'?'<p role="status" class="notice">Request approved.</p>':
      result==='closed'?'<p role="status" class="notice">This request is no longer pending.</p>':''}
    <section><div class="section-heading"><h2>Pending requests</h2><span class="counter">${requests.length}</span></div>
      ${requests.length ? `<p>Approvals take effect immediately. Activation removes the trial end date. No payment is collected.</p>
        <ul class="client-list">${requests.map(r => `<li>${workspace(r)}
          <small>Requested ${new Date(r.requested).toUTCString()}</small>
          ${r.kind !== 'activate' && expired(totals.get(r.station).trialEnds)
            ? `<p>${actions[r.kind]} · Awaiting activation</p>`
            : `<form method="post" action="/admin/approve"><button name="request" value="${r.id}">${actions[r.kind]}</button></form>`}
        </li>`).join('')}</ul>` : '<p>No requests waiting.</p>'}
    </section>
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
        return `<li>${workspace(s)}<small>#${s.id} · ${plan}</small>
          <small>Team size · ${people} · Clients · ${clients} · Spots and versions · ${spots} · Recordings · ${recordings}</small>
          <small>Script batches · ${writing.used} today · ${writing.extra} extra left</small>
          <small>Voice attempts · ${render.used} today · ${render.extra} extra left</small>
          <small>Audio · ${(audioBytes/1048576).toFixed(1)} of ${audioLimit/1048576} MiB</small></li>`;
      }).join('')}</ul>
    </section>`,station);
}

export function registerOperator(app,db,origin='') {
  app.use('/admin',(req,res,next) => {
    if (!isOperator(db,req.station)) return res.sendStatus(403);
    next();
  });
  app.get('/admin',(req,res) => res.send(dashboard(db,req.station,req.query.result)));
  app.post('/admin/approve',(req,res) => {
    const id = req.body?.request;
    if (!validId(id)) return res.sendStatus(400);
    const approved = approveRequest(db,Number(id));
    res.redirect(303,approved?'/admin?result=approved':'/admin?result=closed');
  });
  app.post('/admin/invite',(req,res) => {
    const code = issueInvite(db);
    res.send(page('Trial invitation',`<section>
      <p>Send both lines privately to the new workspace owner. The code works once, expires in 7 days and is only shown here.</p>
      <label>Signup link and invitation code<textarea id="review-link" rows="4" readonly>${esc(origin)}/join
${code}</textarea></label>
      <button id="copy-link" data-label="Invitation" type="button">Copy invitation</button><span id="copy-status" role="status"></span>
      <script defer src="/editor-tools.js"></script>
      </section><p><a href="/admin">Back to Studio admin</a></p>`,req.station));
  });
}
