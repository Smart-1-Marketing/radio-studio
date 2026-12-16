import { rateLimit } from 'express-rate-limit';
import { digest, issueInvite, transaction } from './db.js';
import { emailTaken } from './team.js';
import { esc, page } from './views.js';

const week = 7 * 86400000;
const maxPending = 200;

export function initTrialRequests(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trial_requests(
      id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE,
      created INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS trial_invitations(
      hash TEXT NOT NULL PRIMARY KEY REFERENCES invites(hash) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE
    );
  `);
  prune(db,Date.now());
}

function prune(db,now) {
  db.prepare('DELETE FROM trial_requests WHERE expires<=?').run(now);
  db.prepare('DELETE FROM invites WHERE expires<=?').run(now);
}

export function trialAddress(value,validEmail) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!validEmail(email)) return '';
  const [local,domain] = email.split('@');
  if (!/^[a-z0-9._%+'-]{1,64}$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return '';
  return domain.split('.').every(label=>/^[a-z0-9-]{1,63}$/.test(label) && !label.startsWith('-') && !label.endsWith('-')) ? email : '';
}

export function canRegister(db,email) {
  return !emailTaken(db,email) && !db.prepare('SELECT 1 FROM team_invites WHERE email=? AND expires>?').get(email,Date.now());
}

export function registerTrialRequests(app,{db,validEmail}) {
  // Bound the anonymous queue across the service, independent of proxy headers.
  const limit = rateLimit({windowMs:60000,limit:10,keyGenerator:()=> 'trial-requests',
    standardHeaders:'draft-7',legacyHeaders:false});
  app.post('/trial/request',limit,(req,res)=>{
    const email = trialAddress(req.body?.email,validEmail);
    if (!email) return res.status(400).send(page('Check your email address',
      '<p>Enter a valid email address to <a href="/trial">request your invitation</a>.</p>'));
    const room = transaction(db,()=>{
      const now = Date.now();
      prune(db,now);
      if (db.prepare('SELECT count(*) AS n FROM trial_requests').get().n >= maxPending) return false;
      if (canRegister(db,email)) db.prepare(`INSERT INTO trial_requests(email,created,expires)
        VALUES (?,?,?) ON CONFLICT(email) DO NOTHING`).run(email,now,now+week);
      return true;
    });
    if (!room) return res.status(503).send(page('Please try again later',
      '<p>The invitation queue is full. You can still <a href="/demo">try the demo</a> or <a href="/login">sign in</a>.</p>'));
    res.send(page('Request received',`<section>
      <p>If your email is eligible for a new workspace, our team can review your request for the next 7 days.
      Your 15-day trial starts when you create the workspace.</p>
      <a class="button light" href="/demo">Try the script builder</a>
      <p>Have an invitation code? <a href="/join">Create your workspace</a></p>
      <p>Already on a team? Use your team’s invite link or <a href="/login">sign in</a>.</p>
    </section>`));
  });
}

export function trialQueue(db) {
  const pending = db.prepare('SELECT id,email,expires FROM trial_requests WHERE expires>? ORDER BY created,id')
    .all(Date.now()).filter(row=>canRegister(db,row.email));
  if (!pending.length) return '';
  return `<section><div class="section-heading"><h2>Trial requests</h2><span class="counter">${pending.length}</span></div>
    <p>These addresses are unverified. Confirm each request independently before creating a code.
    A new code replaces the previous one for that address. You’ll send it privately.</p>
    <ul class="record-list">${pending.map(row=>`<li class="library-row">
      <div class="track"><strong>${esc(row.email)}</strong><small>Expires ${new Date(row.expires).toUTCString()}</small></div>
      <details><summary aria-label="Review request for ${esc(row.email)}">Review</summary>
        <form method="post" action="/admin/trial/approve"><button name="id" value="${row.id}">Create invitation</button></form>
        <form method="post" action="/admin/trial/dismiss"><button name="id" value="${row.id}">Dismiss request</button></form>
      </details>
    </li>`).join('')}</ul></section>`;
}

export function resolveTrialRequest(db,id,approve) {
  return transaction(db,()=>{
    prune(db,Date.now());
    const row = db.prepare('DELETE FROM trial_requests WHERE id=? RETURNING email').get(id);
    if (!row || !canRegister(db,row.email)) return null;
    if (!approve) return {dismissed:true};
    db.prepare('DELETE FROM invites WHERE hash IN (SELECT hash FROM trial_invitations WHERE email=?)').run(row.email);
    const code = issueInvite(db);
    db.prepare('INSERT INTO trial_invitations(hash,email) VALUES (?,?)').run(digest(code),row.email);
    return {code,email:row.email};
  });
}
