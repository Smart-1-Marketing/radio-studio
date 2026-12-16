import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { digest, transaction } from './db.js';
import { esc, page } from './views.js';

const derive = promisify(scrypt);
const minute = 60_000;
const clean = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const codeHash = code => digest(clean(code).replace(/[-\s]/g, ''));

export function createResetSender({ RESEND_API_KEY, RADIO_RESET_FROM } = process.env) {
  if (!RESEND_API_KEY || !RADIO_RESET_FROM) return;
  return async ({ to, code, url }) => {
    const response = await fetch('https://api.resend.com/emails', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10_000),
      headers:{Authorization:'Bearer '+RESEND_API_KEY, 'Content-Type':'application/json'},
      body:JSON.stringify({
        from:RADIO_RESET_FROM, to:[to], subject:'Your Radio Studio password reset code',
        text:`Enter this code at ${url} within 15 minutes to reset your Radio Studio password.\n\n${code}\n\nKeep this code private. If you didn't request a reset, ignore this email.`
      })
    });
    if (!response.ok) throw new Error('Reset email delivery failed.');
  };
}

export function account(db, email) {
  return db.prepare(`SELECT id AS station, NULL AS member, email, salt, verifier FROM stations WHERE email=?
    UNION ALL SELECT station, id, email, salt, verifier FROM members WHERE email=?`).get(email,email);
}

export function hasRecoveryCode(db, station) {
  return Boolean(db.prepare(`SELECT 1 FROM recovery_codes WHERE station=? AND member IS ? AND kind='backup'`)
    .get(station.id,station.memberId ?? null));
}

function issue(db, user, kind) {
  const now = Date.now();
  db.prepare('DELETE FROM recovery_codes WHERE expires<=?').run(now);
  const {station,member} = user;
  if (kind === 'email') {
    // An unsolicited email request must not invalidate a code the user is entering.
    const recent = db.prepare(`SELECT max(issued) AS latest, count(*) AS total FROM recovery_codes
      WHERE station=? AND member IS ? AND kind='email'`).get(station,member);
    if (recent.latest > now-minute || recent.total >= 3) return;
  } else {
    db.prepare('DELETE FROM recovery_codes WHERE station=? AND member IS ? AND kind=?').run(station,member,kind);
  }
  const code = randomBytes(16).toString('hex').match(/.{8}/g).join('-');
  db.prepare('INSERT INTO recovery_codes(hash,station,member,kind,issued,expires) VALUES (?,?,?,?,?,?)')
    .run(codeHash(code),station,member,kind,now,kind === 'backup' ? null : now+15*minute);
  return code;
}

// Shell access only. Verify the owner independently before sharing the code.
export function ownerRescue(db,station,email) {
  return transaction(db,() => {
    const user = account(db,clean(email));
    if (!user || user.member!==null || String(user.station)!==station)
      throw new Error('Workspace and owner email do not match.');
    return issue(db,user,'support');
  });
}

export async function passwordMatches(user,password) {
  return Boolean(user && typeof password==='string' && password.length<=256 && /^[0-9a-f]{128}$/.test(user.verifier) &&
    timingSafeEqual(await derive(password,user.salt,64),Buffer.from(user.verifier,'hex')));
}

function throttle(limit) {
  const attempts = new Map();
  return (req,res,next) => {
    const now = Date.now();
    for (const [key,record] of attempts) if (record.until <= now) attempts.delete(key);
    const key = req.station?.email || req.socket.remoteAddress;
    const record = attempts.get(key) || {count:0, until:now+minute};
    attempts.set(key,record);
    if (++record.count > limit) return res.status(429).send(page('Try again soon','<p>Too many requests. Please wait a minute.</p>'));
    next();
  };
}

function forgot(emailEnabled, message='', email='') {
  const field = `<label>Email<input type="email" name="email" maxlength="254" required autocomplete="username" value="${esc(email)}"></label>`;
  return page('Reset your password', `
    ${message ? `<p role="status">${esc(message)}</p>` : ''}
    ${emailEnabled && !message ? `<section><form method="post" action="/forgot-password">
      ${field}<button>Email me a reset code</button></form></section>` : ''}
    <section><h2>Use a recovery code</h2>
      <p>Use your saved backup code${emailEnabled ? ', a code from your email' : ''} or a one-time code from your workspace owner.</p>
      <p>If you own the workspace and have no code, contact your studio administrator for help.</p>
      <form method="post" action="/reset-password">${field}
      <label>Recovery code<input name="code" required autocomplete="one-time-code" spellcheck="false" maxlength="64"></label>
      <label>New password (12 characters or more)<input type="password" name="password" required minlength="12" maxlength="256" autocomplete="new-password"></label>
      <button>Reset password</button></form></section>
    ${emailEnabled && message ? '<p><a href="/forgot-password">Request another code</a></p>' : ''}
    <a href="/login">Back to sign in</a>`);
}

export function initRecovery(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_codes(
    hash TEXT PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    member INTEGER REFERENCES members(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER
  );
  CREATE INDEX IF NOT EXISTS recovery_user ON recovery_codes(station,member,kind);`);
}
export function registerRecovery(app, {db, origin, hashPassword, validEmail, asyncRoute, sendReset}) {
  initRecovery(db);
  app.get('/forgot-password',(req,res) => res.send(forgot(sendReset)));
  if (sendReset) app.post('/forgot-password',throttle(20),(req,res) => {
    const email = clean(req.body?.email);
    const user = validEmail(email) && account(db,email);
    const code = user && transaction(db,() => issue(db,user,'email'));
    if (code) {
      // Do not expose account existence via provider latency, errors or a secret URL.
      Promise.resolve().then(() => sendReset({to:user.email,code,url:origin+'/forgot-password'}))
        .catch(() => db.prepare('DELETE FROM recovery_codes WHERE hash=?').run(codeHash(code)))
        .catch(() => console.warn('Could not revoke an undelivered password reset code.'));
    }
    res.send(forgot(true,'If that email is registered, look for a code that expires in 15 minutes.',email));
  });

  app.post('/reset-password',throttle(30),asyncRoute(async (req,res) => {
    const email = clean(req.body?.email);
    const invalid = () => res.status(400).send(forgot(sendReset,'This email and code combination is invalid or expired.',email));
    const user = validEmail(email) && account(db,email);
    const hash = codeHash(req.body?.code);
    const eligible = () => db.prepare(`SELECT 1 FROM recovery_codes WHERE hash=? AND station=? AND member IS ?
      AND (expires IS NULL OR expires>?)`).get(hash,user.station,user.member,Date.now());
    if (!user || !eligible()) return invalid();
    const {salt,verifier} = await hashPassword(req.body?.password);
    const changed = transaction(db,() => {
      if (!eligible()) return false;
      const {station,member} = user;
      const result = member === null
        ? db.prepare('UPDATE stations SET salt=?,verifier=? WHERE id=? AND email=?').run(salt,verifier,station,email)
        : db.prepare('UPDATE members SET salt=?,verifier=? WHERE station=? AND id=? AND email=?').run(salt,verifier,station,member,email);
      if (!result.changes) return false;
      db.prepare('DELETE FROM recovery_codes WHERE station=? AND member IS ?').run(station,member);
      db.prepare(`DELETE FROM sessions WHERE hash IN (
        SELECT s.hash FROM sessions s LEFT JOIN member_sessions m ON s.hash=m.hash
        WHERE s.station=? AND m.member IS ?)`).run(station,member);
      return true;
    });
    if (!changed) return invalid();
    res.send(page('Password updated',`<section><p>All your sessions have ended. Sign in again and save a new backup code in Security.</p>
      <a class="button" href="/login">Sign in</a></section>`));
  }));
}

function edisonPanel(station,status,result) {
  if (!status) return '';
  const linked = status==='linked';
  const feedback = result==='failed'
    ? '<p role="alert" class="sign-in-error">We couldn’t complete that change. Check your Radio Studio password and use the same email in EDISON.</p>'
    : result==='unlinked' && !linked ? '<p role="status" class="notice">EDISON disconnected. Your password still works.</p>'
    : result==='linked' && linked ? '<p role="status" class="notice">Account linked. Next time, choose Continue with EDISON.</p>' : '';
  return `<section id="edison">
    <h2>EDISON sign-in</h2>${feedback}
    <p>${linked ? 'Linked to' : 'Use a personal EDISON account with the same email as'} <strong>${esc(station.email)}</strong>.</p>
    <p>${linked ? 'Disconnecting ends your EDISON sessions in Radio Studio. Your password and workspace access stay the same.' :
      'Confirm your Radio Studio password here. You’ll approve the link in EDISON. You can still use your password anytime.'}</p>
    <form method="post" action="/sso/edison/${linked?'unlink':'link'}">
      <input type="hidden" name="username" autocomplete="username" value="${esc(station.email)}">
      <label>Radio Studio password<input type="password" name="password" required autocomplete="current-password" maxlength="256"></label>
      <button>${linked?'Disconnect EDISON':'Link EDISON account'}</button>
    </form></section>`;
}

function securityPage(station, member, hasCode, error='', edison='') {
  return page(member ? 'Help a teammate sign in' : 'Account security', `
    <section><h2>${member ? 'Temporary reset code' : 'Backup recovery code'}</h2>
    ${error ? `<p role="alert">${esc(error)}</p>` : ''}
    ${member ? `<p>Confirm the identity of <strong>${esc(member.email)}</strong> before sharing a code.
      They’ll have 15 minutes to set a new password.</p>` : `
      <p>${hasCode ? 'You have a backup code. Creating a new one cancels your old code.' :
        'Save a one-time code so you can reset your password even without email access.'}</p>`}
    <form method="post" action="/security${member ? '/member' : ''}">
      ${member ? `<input type="hidden" name="member" value="${member.id}"><input type="hidden" name="recipient" value="${esc(member.email)}">` : ''}
      <label>Your current password for ${esc(station.email)}<input type="password" name="password" required autocomplete="current-password" maxlength="256"></label>
      <button>${member ? 'Create temporary code' : hasCode ? 'Replace backup code' : 'Create backup code'}</button>
    </form></section>
    ${edison}`,station);
}

export function registerSecurity(app, {db, origin, asyncRoute, edisonStatus}) {
  const lookup = (station,id) => station.role === 'owner' && typeof id === 'string' && /^\d+$/.test(id)
    && db.prepare('SELECT id,station,id AS member,email FROM members WHERE station=? AND id=?').get(station.id,id);
  const panel = req => edisonPanel(req.station,edisonStatus(db,req.station,origin),req.query.edison);
  app.get('/security',(req,res) => res.send(securityPage(req.station,null,hasRecoveryCode(db,req.station),'',panel(req))));
  app.get('/security/member',(req,res) => {
    const member = lookup(req.station,req.query.member);
    if (!member) return res.sendStatus(404);
    res.send(securityPage(req.station,member));
  });
  const limit = throttle(10);
  const createCode = rescue => asyncRoute(async (req,res) => {
    const station = req.station;
    const user = account(db,station.email);
    const member = rescue && lookup(station,req.body?.member);
    if (rescue && (!member || member.email !== req.body.recipient)) return res.sendStatus(404);
    const password = req.body?.password;
    if (!user || user.station !== station.id || user.member !== station.memberId ||
        !await passwordMatches(user,password)) {
      return res.status(401).send(securityPage(station,member,hasRecoveryCode(db,station),
        'Check your current password and try again.',rescue?'':panel(req)));
    }
    const result = transaction(db,() => {
      // The password, session, or selected teammate could change during password verification.
      if (account(db,station.email)?.verifier !== user.verifier ||
          !db.prepare('SELECT 1 FROM sessions WHERE hash=? AND expires>?').get(req.sessionHash,Date.now())) return;
      const target = rescue ? lookup(station,req.body.member) : user;
      if (!target || (rescue && target.email !== req.body.recipient)) return;
      return {email:target.email, code:issue(db,target,rescue ? 'owner' : 'backup')};
    });
    if (!result) return res.sendStatus(404);
    res.send(page(rescue ? 'Temporary reset code' : 'Save your backup code',`
      <section><p>${rescue ? `Share this code privately with ${esc(result.email)}. It expires in 15 minutes.` :
        'Store this code in a password manager. It works once and won’t be shown again.'}</p>
      <label>Recovery code<input id="review-link" readonly autocomplete="off" value="${result.code}"></label>
      <button id="copy-link" data-label="Code" type="button">Copy code</button><span id="copy-status" role="status"></span>
      <script defer src="/editor-tools.js"></script>
      <p>Use it at <a href="/forgot-password">${esc(origin)}/forgot-password</a>.</p></section>
      <a href="/">Back to spot library</a>`,station));
  });
  app.post('/security',limit,createCode(false));
  app.post('/security/member',limit,createCode(true));
}
