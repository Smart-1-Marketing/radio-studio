import express from 'express';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { digest, token, transaction } from './db.js';
import { access, newSpot, editor, page, esc } from './views.js';
import { publicReviews, stationAudio, audioPanel } from './delivery.js';
import { stationRevisions, revisionPanel, saveStudioScript, versionFields } from './revisions.js';
import { registerLibrary } from './library.js';
import { registerClientRoutes } from './clients.js';
import { toneById } from '../src/catalog.js';

const derive = promisify(scrypt);
const editorTools = readFileSync(new URL('./editor-tools.js', import.meta.url), 'utf8');
const day = 86400000;
const cookie = 'radio_station_session';
const cookieOpts = { httpOnly: true, sameSite: 'lax', path: '/' };
const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
function reject(status, message) { throw Object.assign(new Error(message), { status }); }
function value(body, key, limit, optional = false) {
  const v = typeof body?.[key] === 'string' ? body[key].trim() : '';
  if ((!v && !optional) || v.length > limit) reject(400, 'Check the form fields and try again.');
  return v;
}
export function createApp({ db, origin, writeScripts, renderVoice }) {
  const app = express();
  const secure = new URL(origin).protocol === 'https:';
  const attempts = new Map();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({'Cache-Control':'no-store','Referrer-Policy':'same-origin',
      'X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; style-src 'self'; media-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"});
    if (req.method === 'POST' && req.headers.origin !== origin) return res.sendStatus(403);
    next();
  });
  app.use(express.urlencoded({ extended:false, limit:'64kb', parameterLimit:16 }));
  app.get('/studio.css', (req, res) => res.type('css').send(css));
  app.get('/healthz', (req, res) => res.json({ ok: db.prepare('SELECT 1 AS ok').get().ok === 1 }));
  publicReviews(app, db);
  app.get('/join', (req, res) => res.send(access(true)));
  app.get('/login', (req, res) => res.send(access(false)));

  function signedIn(res, station) {
    const raw = token();
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw), station, Date.now()+7*day);
    res.cookie(cookie, raw, { ...cookieOpts, secure, maxAge:7*day }).redirect(303, '/');
  }
  const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req,res)).catch(next);
  app.post('/join', asyncRoute(async (req,res) => {
    const hash = digest(value(req.body,'invite',64));
    if (!db.prepare('SELECT 1 FROM invites WHERE hash=? AND expires>?').get(hash,Date.now())) reject(403,'This invitation is invalid or expired.');
    const name = value(req.body,'name',120);
    const email = value(req.body,'email',254).toLowerCase();
    const password = req.body.password;
    const [local, domain, extra] = email.split('@');
    const validEmail = local && domain && extra === undefined && !/\s/.test(email)
      && domain.includes('.') && domain.split('.').every(Boolean);
    if (!validEmail || typeof password !== 'string' || password.length < 12 || password.length > 256)
      reject(400,'Enter a valid email and a password of 12 to 256 characters.');
    const salt = randomBytes(16).toString('hex');
    const verifier = (await derive(password,salt,64)).toString('hex');
    const id = transaction(db, () => {
      if (!db.prepare('DELETE FROM invites WHERE hash=? AND expires>?').run(hash,Date.now()).changes) reject(403,'This invitation is invalid or expired.');
      if (db.prepare('SELECT 1 FROM stations WHERE email=?').get(email)) reject(409,'This email already has a workspace.');
      return db.prepare('INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,?,?)').run(name,email,salt,verifier).lastInsertRowid;
    });
    signedIn(res,id);
  }));
  app.post('/login', asyncRoute(async (req,res) => {
    const email = value(req.body,'email',254).toLowerCase();
    const password = req.body.password;
    if (typeof password !== 'string' || password.length > 256) reject(400,'Check your password.');
    const now = Date.now();
    for (const [key,record] of attempts) if (record.until <= now) attempts.delete(key);
    const key = req.socket.remoteAddress;
    const attempt = attempts.get(key) || { count:0, until:now+60000 };
    attempts.set(key,attempt);
    if (++attempt.count > 30) reject(429,'Too many sign-in attempts. Try again in a minute.');
    const row = db.prepare('SELECT * FROM stations WHERE email=?').get(email);
    const proof = await derive(password,row?.salt || 'unregistered-account',64);
    if (!row || !timingSafeEqual(proof,Buffer.from(row.verifier,'hex'))) reject(401,'Check your email and password.');
    signedIn(res,row.id);
  }));
  app.use((req,res,next) => {
    const raw = /(?:^|;\s*)radio_station_session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    req.sessionHash = digest(raw || '');
    req.station = db.prepare('SELECT stations.id,name FROM sessions JOIN stations ON stations.id=sessions.station WHERE hash=? AND expires>?').get(req.sessionHash,Date.now());
    if (!req.station) return res.redirect(303,'/login');
    next();
  });
  app.post('/logout', (req,res) => {
    db.prepare('DELETE FROM sessions WHERE hash=?').run(req.sessionHash);
    res.clearCookie(cookie,{...cookieOpts,secure}).redirect(303,'/login');
  });
  app.get('/editor-tools.js',(req,res) => res.type('js').send(editorTools));
  registerClientRoutes(app, db);
  registerLibrary(app, db);
  app.get('/spots/new', (req,res) => {
    const clients = db.prepare(`SELECT c.id,c.name,p.brief_notes FROM clients c
      LEFT JOIN client_profiles p ON p.client=c.id AND p.station=c.station
      WHERE c.station=? ORDER BY c.name COLLATE NOCASE`).all(req.station.id);
    res.send(newSpot(req.station,clients));
  });
  app.post('/spots', (req,res) => {
    const client = value(req.body,'client',32,true) || null;
    if (client && !db.prepare('SELECT 1 FROM clients WHERE station=? AND id=?').get(req.station.id,client)) reject(404,'Client unavailable.');
    const id = db.prepare('INSERT INTO spots(station,client,title,brief) VALUES (?,?,?,?)').run(req.station.id,client,value(req.body,'title',140),value(req.body,'brief',4000)).lastInsertRowid;
    res.redirect(303,'/spots/'+id);
  });
  app.param('id',(req,res,next,id) => {
    req.spot = db.prepare('SELECT * FROM spots WHERE station=? AND id=?').get(req.station.id,id);
    if (!req.spot) return res.sendStatus(404);
    next();
  });
  stationAudio(app, db, renderVoice);
  stationRevisions(app, db);
  app.get('/spots/:id',(req,res) => {
    const options = db.prepare('SELECT options FROM writing_jobs WHERE spot=?').get(req.spot.id)?.options;
    const clients = db.prepare('SELECT id,name FROM clients WHERE station=? ORDER BY name COLLATE NOCASE').all(req.station.id);
    const recorded = Boolean(db.prepare('SELECT 1 FROM takes WHERE spot=?').get(req.spot.id));
    res.send(editor(req.station, req.spot, {
      clients, options: JSON.parse(options || '[]'), canWrite: Boolean(writeScripts),
      audio: audioPanel(db,req.spot,origin,Boolean(renderVoice)), revisions: revisionPanel(db,req.spot),
      fields: versionFields(req.spot), recorded, saved: req.query.saved === 'script'
    }));
  });
  app.post('/spots/:id/attach',(req,res) => {
    const client = value(req.body,'client',32);
    transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM clients WHERE station=? AND id=?').get(req.station.id,client)) reject(404,'Client unavailable.');
      const result = db.prepare('UPDATE spots SET client=? WHERE station=? AND id=? AND client IS NULL').run(client,req.station.id,req.spot.id);
      if (!result.changes) reject(409,'This spot already belongs to a client.');
    });
    res.redirect(303,'/spots/'+req.spot.id);
  });
  app.post('/spots/:id/script',(req,res) => {
    const script = value(req.body,'script',8000,true);
    if (req.body.snapshot !== undefined || req.body.request_id !== undefined) {
      const id = saveStudioScript(db,req,script);
      return res.redirect(303,'/spots/'+id+'?saved=script');
    }
    const result = db.prepare('UPDATE spots SET script=?,version=version+(script!=?) WHERE station=? AND id=? AND version=?')
      .run(script,script,req.station.id,req.spot.id,value(req.body,'version',20));
    if (!result.changes) reject(409,'This script changed in another tab. Reopen the spot before saving.');
    res.redirect(303,'/spots/'+req.spot.id);
  });
  app.post('/spots/:id/options',asyncRoute(async (req,res) => {
    if (!writeScripts) reject(503,'Script generation is unavailable.');
    const spot = req.spot;
    const client = db.prepare('SELECT name FROM clients WHERE station=? AND id=?').get(req.station.id,spot.client);
    const advertiser = client?.name || value(req.body,'advertiser',120);
    const started = Date.now();
    const generate = transaction(db, () => {
      const job = db.prepare('SELECT * FROM writing_jobs WHERE spot=?').get(spot.id);
      if (job?.options) return false;
      if (job && started-job.started < 300000) reject(409,'Scripts are being written. Reopen this spot shortly.');
      const used = db.prepare('INSERT INTO writing_usage VALUES (?,?,1) ON CONFLICT(station,day) DO UPDATE SET count=count+1 WHERE count<10').run(req.station.id,new Date().toISOString().slice(0,10));
      if (!used.changes) reject(429,'Your workspace has used its ten daily drafting requests.');
      db.prepare('INSERT OR REPLACE INTO writing_jobs(spot,started) VALUES (?,?)').run(spot.id,started);
      return true;
    });
    if (generate) {
      try {
        const options = await Promise.all(['conversational','playful','bold'].map(async toneId => {
          const result = await writeScripts({analysis:{summary:spot.brief},customer:{company:advertiser},toneId});
          const script = result?.thirty?.script;
          if (typeof script !== 'string' || !script.trim() || script.length>8000) throw new Error('Incomplete draft');
          return { label:toneById(toneId).label,script };
        }));
        db.prepare('UPDATE writing_jobs SET options=? WHERE spot=? AND started=?').run(JSON.stringify(options),spot.id,started);
      } catch {
        db.prepare('DELETE FROM writing_jobs WHERE spot=? AND started=?').run(spot.id,started);
        reject(502,'The writer could not finish. Your saved script is safe. Try again or add your own.');
      }
    }
    res.redirect(303,'/spots/'+spot.id);
  }));
  app.use((err,req,res,next) => {
    const status = err.status || 500;
    res.status(status).send(page('Radio Studio',`<p>${esc(status<500 || status===502 || status===503 ? err.message : 'Unable to save your work. Try again.')}</p><a href="/">Return to workspace</a>`,req.station));
  });
  return app;
}
