import { digest, token, transaction } from './db.js';
import { isExpired } from './plans.js';
import { esc, page } from './views.js';

export function initTeam(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS members(
      id INTEGER PRIMARY KEY AUTOINCREMENT, station INTEGER NOT NULL REFERENCES stations(id),
      email TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, verifier TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_sessions(
      hash TEXT NOT NULL PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
      member INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE
    );
    -- An unmapped session is an owner session. Never leave one behind on removal.
    CREATE TRIGGER IF NOT EXISTS retire_member_session AFTER DELETE ON member_sessions BEGIN
      DELETE FROM sessions WHERE hash=OLD.hash;
    END;
    CREATE TABLE IF NOT EXISTS team_invites(
      id INTEGER PRIMARY KEY AUTOINCREMENT, station INTEGER NOT NULL REFERENCES stations(id),
      email TEXT NOT NULL COLLATE NOCASE, hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL,
      UNIQUE(station,email)
    );
  `);
}

export function emailTaken(db, email) {
  return Boolean(db.prepare('SELECT 1 FROM stations WHERE email=? COLLATE NOCASE UNION ALL SELECT 1 FROM members WHERE email=?').get(email,email));
}

function reject(status, message) { throw Object.assign(new Error(message), { status }); }
function normalize(email) { return typeof email === 'string' ? email.trim().toLowerCase() : ''; }
function requireActive(db, station) {
  if (isExpired(db,station)) reject(403,'The workspace trial has ended. The owner can renew access before adding teammates.');
}
function requireOwner(req,res,next) {
  if (req.station.role !== 'owner') reject(403,'Only the workspace owner can manage access.');
  next();
}

function memberRow(person, station) {
  const owner = !person.id;
  const you = person.email === station.email ? ' (you)' : '';
  return `<li class="library-row">
    <div class="track"><strong>${esc(person.email)}${you}</strong><small>${owner?'Owner':'Member'}</small></div>
    ${!owner && station.role === 'owner' ? `<details><summary aria-label="Manage access for ${esc(person.email)}">Manage access</summary>
      <a href="/security/member?member=${person.id}">Create reset code</a>
      <form method="post" action="/team/remove">
        <input type="hidden" name="member" value="${person.id}">
        <small>Removal signs them out on all devices.</small>
        <button aria-label="Remove member ${esc(person.email)}">Remove member</button>
      </form></details>` : ''}
  </li>`;
}

export function registerTeam(app, {db,origin,validEmail}) {
  app.get('/team', (req,res) => {
    const station = req.station;
    const owner = station.role === 'owner';
    const people = [db.prepare('SELECT email FROM stations WHERE id=?').get(station.id),
      ...db.prepare('SELECT id,email FROM members WHERE station=? ORDER BY email').all(station.id)];
    const pending = owner ? db.prepare('SELECT id,email,expires FROM team_invites WHERE station=? AND expires>? ORDER BY expires').all(station.id,Date.now()) : [];
    res.send(page('Team',`
      <p>Everyone at <strong>${esc(station.name)}</strong> shares clients, spots and the workspace allowance. Send clients a review link if they only need to approve a spot.</p>
      ${owner && !station.expired ? `<section><h2>Invite a teammate</h2>
        <form method="post" action="/team/invite">
        <label>Teammate’s email<input type="email" name="email" maxlength="254" required></label>
        <button>Create invite link</button></form>
        <p>Share the link yourself. Creating another link for the same email cancels the previous one.</p>
      </section>` : ''}
      <section><div class="section-heading"><h2>People with access</h2><span class="counter">${people.length}</span></div>
        <ul class="record-list">${people.map(person => memberRow(person,station)).join('')}</ul>
      </section>
      ${pending.length ? `<section><h2>Pending invites</h2><ul class="record-list">
        ${pending.map(invite => `<li class="library-row">
          <div class="track"><strong>${esc(invite.email)}</strong><small>Expires ${new Date(invite.expires).toUTCString()}</small></div>
          <form method="post" action="/team/revoke"><input type="hidden" name="invite" value="${invite.id}"><button aria-label="Revoke link for ${esc(invite.email)}">Revoke link</button></form>
        </li>`).join('')}
      </ul></section>` : ''}`, station));
  });

  app.post('/team/invite', requireOwner, (req,res) => {
    const email = normalize(req.body?.email);
    const code = token();
    transaction(db, () => {
      requireActive(db,req.station.id);
      if (!validEmail(email)) reject(400,'Enter a valid email address.');
      if (emailTaken(db,email)) reject(409,'This email already belongs to a workspace.');
      db.prepare('DELETE FROM team_invites WHERE expires<=? OR (station=? AND email=?)').run(Date.now(),req.station.id,email);
      db.prepare('INSERT INTO team_invites(station,email,hash,expires) VALUES (?,?,?,?)')
        .run(req.station.id,email,digest(code),Date.now()+7*86400000);
    });
    res.send(page('Invite link ready',`<section>
      <p>Copy and send this private link to <strong>${esc(email)}</strong>. It works once, expires in 7 days and is only shown here.</p>
      <label>Invite link<input id="review-link" readonly value="${esc(origin)}/accept/${code}"></label>
      <button id="copy-link" type="button">Copy invite link</button><span id="copy-status" role="status"></span>
      <script defer src="/editor-tools.js"></script>
      </section><p><a href="/team">Back to team</a></p>`,req.station));
  });

  app.post('/team/revoke', requireOwner, (req,res) => {
    const invite = req.body?.invite;
    if (typeof invite !== 'string' || !db.prepare('DELETE FROM team_invites WHERE id=? AND station=?').run(invite,req.station.id).changes)
      reject(404,'Invitation not found.');
    res.redirect(303,'/team');
  });
  app.post('/team/remove', requireOwner, (req,res) => {
    const member = req.body?.member;
    if (typeof member !== 'string' || !db.prepare('DELETE FROM members WHERE id=? AND station=?').run(member,req.station.id).changes)
      reject(404,'Member not found.');
    res.redirect(303,'/team');
  });
}

export function registerAcceptance(app, {db,signIn,hashPassword,asyncRoute}) {
  function invitation(code) {
    const invite = typeof code === 'string' && db.prepare(`SELECT i.station,i.email,s.name
      FROM team_invites i JOIN stations s ON s.id=i.station WHERE i.hash=? AND i.expires>?`).get(digest(code),Date.now());
    if (!invite) reject(403,'This invitation is no longer valid. Ask the workspace owner for a new link.');
    requireActive(db,invite.station);
    return invite;
  }

  app.get('/accept/:code', (req,res) => {
    const invite = invitation(req.params.code);
    res.send(page('Join '+invite.name,`<section>
      <p>Create your own sign-in to work with this team’s clients and commercials.</p>
      <form method="post" action="/accept">
        <input type="hidden" name="code" value="${esc(req.params.code)}">
        <label>Invited email<input name="email" type="email" required maxlength="254" autocomplete="username"></label>
        <label>Password (12 characters or more)<input name="password" type="password" minlength="12" maxlength="256" required autocomplete="new-password"></label>
        <button>Join workspace</button>
      </form></section>`));
  });
  app.post('/accept', asyncRoute(async (req,res) => {
    const {code,password} = req.body || {};
    const email = normalize(req.body?.email);
    if (invitation(code).email !== email) reject(403,'Enter the email address your invitation was created for.');
    const {salt,verifier} = await hashPassword(password);
    const {station,member} = transaction(db, () => {
      // Recheck after hashing in case the link was used, replaced or revoked.
      const {station} = invitation(code);
      if (emailTaken(db,email)) reject(409,'This email already belongs to a workspace.');
      const member = db.prepare('INSERT INTO members(station,email,salt,verifier) VALUES (?,?,?,?)')
        .run(station,email,salt,verifier).lastInsertRowid;
      db.prepare('DELETE FROM team_invites WHERE email=?').run(email);
      return {station,member};
    });
    signIn(res,station,member);
  }));
}
