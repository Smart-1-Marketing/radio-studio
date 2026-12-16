import { rateLimit } from 'express-rate-limit';
import { digest, token, transaction } from './db.js';
import { isOperator } from './operator.js';
import { account, passwordMatches } from './recovery.js';
import { edisonAvailable } from './suite.js';
import { fail, hex } from './suite-store.js';

// The provider has exactly one registered callback. Never derive either origin
// from the request, a paired workspace, or a return URL.
export const edisonIssuer = 'https://smart1.agency';
export const radioOrigin = 'https://smart1-radio-workspaces-908y.onrender.com';
const authorize = edisonIssuer+'/account/radio';
const verifierCookie = '__Host-radio_edison_verifier';
const cookieOptions = {secure:true,httpOnly:true,sameSite:'lax',path:'/'};
const minute = 60_000;

function initIdentity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS edison_requests(
      challenge TEXT PRIMARY KEY, expires INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0,
      session TEXT REFERENCES sessions(hash) ON DELETE CASCADE,
      station INTEGER REFERENCES edison_capabilities(station) ON DELETE CASCADE,
      member INTEGER REFERENCES members(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS edison_identities(
      subject TEXT PRIMARY KEY,
      station INTEGER NOT NULL REFERENCES edison_capabilities(station) ON DELETE CASCADE,
      member INTEGER REFERENCES members(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS edison_account ON edison_identities(station,COALESCE(member,0));
    CREATE TABLE IF NOT EXISTS edison_sessions(
      hash TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
      subject TEXT NOT NULL REFERENCES edison_identities(subject) ON DELETE CASCADE
    );
    -- Cascading account, membership and pairing revocations also retire all
    -- sessions created through that link, leaving local sign-ins untouched.
    CREATE TRIGGER IF NOT EXISTS retire_edison_session AFTER DELETE ON edison_sessions BEGIN
      DELETE FROM sessions WHERE hash=OLD.hash;
    END;
    CREATE TRIGGER IF NOT EXISTS close_edison_requests AFTER INSERT ON edison_identities BEGIN
      DELETE FROM edison_requests WHERE station=NEW.station AND member IS NEW.member;
    END;
    CREATE TRIGGER IF NOT EXISTS reset_owner_identity AFTER UPDATE OF email,verifier ON stations BEGIN
      DELETE FROM edison_identities WHERE station=OLD.id AND member IS NULL;
      DELETE FROM edison_requests WHERE station=OLD.id AND member IS NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS reset_member_identity AFTER UPDATE OF email,verifier ON members BEGIN
      DELETE FROM edison_identities WHERE member=OLD.id;
      DELETE FROM edison_requests WHERE member=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS retire_operator_identity AFTER INSERT ON station_operators BEGIN
      DELETE FROM edison_identities WHERE station=NEW.station AND member IS NULL;
      DELETE FROM edison_requests WHERE station=NEW.station AND member IS NULL;
    END;
  `);
}

export function edisonStatus(db,station,origin) {
  if (origin!==radioOrigin || !edisonAvailable(db,station?.id) || isOperator(db,station)) return null;
  return station && db.prepare('SELECT 1 FROM edison_identities WHERE station=? AND member IS ?')
    .get(station.id,station.memberId) ? 'linked' : 'available';
}

function begin(db,session=null,station=null) {
  const verifier = token();
  const challenge = digest(verifier);
  const maxAge = 10*minute;
  const now = Date.now();
  db.prepare('DELETE FROM edison_requests WHERE expires<=?').run(now);
  db.prepare('INSERT INTO edison_requests(challenge,expires,session,station,member) VALUES(?,?,?,?,?)')
    .run(challenge,now+maxAge,session,station?.id ?? null,station?.memberId ?? null);
  return {verifier,challenge,maxAge};
}

function goToEdison(res,{verifier,challenge,maxAge}) {
  res.cookie(verifierCookie,verifier,{...cookieOptions,maxAge}).set('Referrer-Policy','no-referrer')
    .redirect(303,authorize+'?challenge='+challenge);
}

async function exchange(edisonFetch,code,verifier) {
  try {
    const response = await edisonFetch(authorize+'/exchange',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json'},body:JSON.stringify({code,verifier})
    });
    if (!response.ok) return;
    const claims = await response.json();
    if (claims?.issuer===edisonIssuer && claims.audience===radioOrigin && hex(claims.subject) &&
        typeof claims.email==='string' && claims.email.length<=254 && claims.email===claims.email.toLowerCase()) return claims;
  } catch {
    // Network and provider failures never expose codes or claims to the browser.
  }
}

export function registerEdisonLogin(app,{db,origin,asyncRoute,edisonFetch=fetch,sessionStation,createSession,sendSession}) {
  initIdentity(db);
  // This single-instance pilot sits behind a proxy. Bound the outstanding
  // work without trusting a forwarded client IP or data from the query string.
  const startLimit = rateLimit({windowMs:minute,limit:120,keyGenerator:()=> 'edison-start',
    standardHeaders:'draft-7',legacyHeaders:false});
  const callbackLimit = rateLimit({windowMs:minute,limit:240,keyGenerator:()=> 'edison-callback',
    standardHeaders:'draft-7',legacyHeaders:false});
  app.post('/sso/edison/start',startLimit,(req,res)=>{
    if (!edisonStatus(db,null,origin)) fail(403,'EDISON sign-in is unavailable.');
    if (sessionStation(req.sessionHash)) fail(409,'Sign out before switching accounts.');
    goToEdison(res,begin(db));
  });
  app.get('/sso/edison/callback',callbackLimit,asyncRoute(async(req,res)=>{
    res.clearCookie(verifierCookie,cookieOptions).set('Referrer-Policy','no-referrer');
    const denied = link => res.redirect(303,(link?'/security':'/login')+'?edison=failed');
    const verifier = /(?:^|;\s*)__Host-radio_edison_verifier=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (origin!==radioOrigin || !verifier || !hex(req.query.code)) return denied();
    const challenge = digest(verifier);
    // Claim once before any network I/O. Keep the row until completion so a
    // concurrent logout, disconnect or role change can still revoke it.
    const pending = db.prepare(`UPDATE edison_requests SET claimed=1
      WHERE challenge=? AND claimed=0 AND expires>? RETURNING session`).get(challenge,Date.now());
    if (!pending) return denied();
    const linking = pending.session!==null;
    if (linking ? pending.session!==req.sessionHash : sessionStation(req.sessionHash)) return denied();
    const identity = await exchange(edisonFetch,req.query.code,verifier);
    const result = transaction(db,()=>{
      const current = db.prepare('DELETE FROM edison_requests WHERE challenge=? AND expires>? RETURNING *')
        .get(challenge,Date.now());
      if (!current || !identity) return;
      const {subject,email} = identity;
      if (linking) {
        const station = sessionStation(current.session);
        if (!station || station.email!==email || station.id!==current.station || station.memberId!==current.member ||
            edisonStatus(db,station,origin)!=='available') return;
        return db.prepare('INSERT OR IGNORE INTO edison_identities VALUES(?,?,?)')
          .run(subject,station.id,station.memberId).changes;
      }
      // A matching email is never sufficient. Resolve the immutable subject
      // first, then verify the existing Radio account and its current role.
      const link = db.prepare('SELECT * FROM edison_identities WHERE subject=?').get(subject);
      const user = link && account(db,email);
      if (!user || user.email!==email || user.station!==link.station || user.member!==link.member ||
          isOperator(db,{id:user.station,email,role:user.member===null?'owner':'member'})) return;
      const session = createSession(user.station,user.member,60*minute);
      db.prepare('INSERT INTO edison_sessions VALUES(?,?)').run(session.hash,subject);
      return session;
    });
    if (!result) return denied(linking);
    if (linking) return res.redirect(303,'/security?edison=linked');
    sendSession(res,result);
  }));
}

export function registerEdisonLink(app,{db,origin,asyncRoute,sessionStation,clearSession}) {
  const limit = rateLimit({windowMs:minute,limit:10,keyGenerator:req=>req.station.email,
    standardHeaders:'draft-7',legacyHeaders:false});
  const change = unlink => asyncRoute(async(req,res)=>{
    const station = req.station;
    const status = edisonStatus(db,station,origin);
    if (!status) fail(403,'EDISON sign-in is unavailable for this account.');
    if ((status==='linked')!==unlink) fail(409,'Refresh Security and try again.');
    const user = account(db,station.email);
    if (!user || user.station!==station.id || user.member!==station.memberId ||
        !await passwordMatches(user,req.body?.password)) fail(401,'Check your current Radio Studio password.');
    const result = transaction(db,()=>{
      const current = sessionStation(req.sessionHash);
      if (!current || current.email!==station.email || account(db,station.email)?.verifier!==user.verifier ||
          edisonStatus(db,current,origin)!==status) fail(409,'Sign in again and refresh Security.');
      if (!unlink) return begin(db,req.sessionHash,current);
      db.prepare('DELETE FROM edison_identities WHERE station=? AND member IS ?').run(current.id,current.memberId);
      return sessionStation(req.sessionHash);
    });
    if (!unlink) return goToEdison(res,result);
    if (!result) clearSession(res);
    res.redirect(303,(result?'/security':'/login')+'?edison=unlinked');
  });
  app.post('/sso/edison/link',limit,change(false));
  app.post('/sso/edison/unlink',limit,change(true));
}
