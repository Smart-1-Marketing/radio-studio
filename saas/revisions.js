import { digest, token, transaction } from './db.js';
import { esc } from './views.js';
import { states } from './library.js';

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

function snapshot(spot) {
  // A spec can be attached to a client without changing the script version.
  return digest(JSON.stringify([spot.id, spot.station, spot.version, spot.client, spot.title, spot.brief, spot.target]));
}

export function versionFields(spot) {
  return `<input type="hidden" name="snapshot" value="${snapshot(spot)}">
    <input type="hidden" name="request_id" value="${token()}">`;
}

function family(db, spot) {
  const origin = db.prepare('SELECT original FROM spot_versions WHERE spot=?').get(spot.id)?.original ?? spot.id;
  return db.prepare(`
    SELECT spots.id, spots.title, spots.target, COALESCE(v.edition,1) AS edition,
           t.id AS take, t.decision, t.review IS NOT NULL AS in_review, t.expires
    FROM spots LEFT JOIN spot_versions v ON v.spot=spots.id
    LEFT JOIN takes t ON t.spot=spots.id AND t.version=spots.version
    WHERE spots.station=? AND (spots.id=? OR v.original=?)
    ORDER BY edition DESC
  `).all(spot.station, origin, origin);
}

function compareRecordings(versions,current) {
  // Include the current take when available. A new draft can audition the
  // earlier takes while its producer works, without fetching their audio yet.
  const audio=versions.filter(v=>v.take && v.edition<=current.edition);
  if (!audio.some(v=>v.id!==current.id)) return '';
  const now=Date.now();
  return `<details class="compare-takes">
    <summary>${audio.length>1?'Compare recordings ('+audio.length+')':'Listen to the previous recording'}</summary>
    <ul>${audio.map(v=>{
      const state=['approved','changes'].includes(v.decision)?v.decision:
        !v.in_review?'recorded':v.expires>now?'review':'expired';
      const title='Version '+v.edition+' · '+esc(v.title);
      return `<li>
        <div><span class="state state-${state}">${states[state]}</span><small>${v.target} sec slot</small></div>
        ${v.id===current.id ? `<strong aria-current="page">${title} · Current</strong>` :
          `<a href="/spots/${v.id}#recording">${title}</a>`}
        <audio controls preload="none" aria-label="Play ${title}" src="/spots/${v.id}/audio?take=${encodeURIComponent(v.take)}"></audio>
      </li>`;
    }).join('')}</ul>
  </details>`;
}

export function revisionPanel(db, spot, expired = false) {
  const related = family(db, spot);
  const current = related.find(v=>v.id===spot.id);
  const versionList = related.length > 1 ? `<details><summary>Commercial versions (${related.length})</summary>
    <ol>${related.map(row => `<li>${row.id === spot.id
      ? `<strong aria-current="page">Version ${row.edition} · ${esc(row.title)}</strong>`
      : `<a href="/spots/${row.id}">Version ${row.edition} · ${esc(row.title)}</a>`}</li>`).join('')}</ol></details>${compareRecordings(related,current)}` : '';
  if (expired) return versionList ? `<section class="spot-versions">${versionList}</section>` : '';
  const recorded = Boolean(current.take);
  return `<section class="spot-versions">
    <h2>Versions &amp; details</h2>${versionList}
    <form action="/spots/${spot.id}/versions" method="post">${versionFields(spot)}
      <label>New version length<select name="target">${[15,30,60].map(t=>`<option value="${t}"${spot.target===t?' selected':''}>${t} seconds</option>`).join('')}</select></label>
      <button>Start a new version</button>
    </form>
    <p>Reuse this brief and script for another offer or recording. Your original stays in the library.</p>
    <details><summary>Edit name or brief</summary>
      <form method="post" action="/spots/${spot.id}/details">${versionFields(spot)}
        <label>Spot name<input name="title" value="${esc(spot.title)}" maxlength="140" required></label>
        <label>Target length<select name="target">${[15,30,60].map(t=>`<option value="${t}"${spot.target===t?' selected':''}>${t} seconds</option>`).join('')}</select></label>
        <label>Brief<textarea name="brief" maxlength="4000" required>${esc(spot.brief)}</textarea></label>
        <button>${recorded ? 'Save as a new version' : 'Save details'}</button>
      </form>
    </details></section>`;
}

// All reads and writes run under the same write lock. A second submission of a
// fork form reopens that exact draft, even if the original has changed since.
function saveEdit(db, req, action, fields) {
  const {snapshot:expected, request_id:requestId} = req.body;
  if (typeof requestId !== 'string' || !/^[0-9a-f]{64}$/.test(requestId) ||
      typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) {
    fail(400,'Reopen the commercial before saving your changes.');
  }
  return transaction(db, () => {
    const spot = db.prepare('SELECT * FROM spots WHERE station=? AND id=?').get(req.station.id,req.spot.id);
    if (!spot) fail(404,'This commercial is unavailable.');
    const fingerprint = digest(JSON.stringify([expected,action,fields]));
    const previous = db.prepare('SELECT spot,fingerprint FROM spot_versions WHERE source=? AND request_id=?').get(spot.id,requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) fail(409,'This form already created another version. Reopen the commercial.');
      return previous.spot;
    }
    if (snapshot(spot) !== expected) fail(409,'This commercial changed in another tab. Reopen it before saving.');
    if (action !== 'fork' && Object.entries(fields).every(([key,value]) => spot[key] === value)) return spot.id;

    const recorded = db.prepare('SELECT 1 FROM takes WHERE spot=?').get(spot.id);
    if (action === 'fork' || recorded) {
      const original = db.prepare('SELECT original FROM spot_versions WHERE spot=?').get(spot.id)?.original ?? spot.id;
      const edition = db.prepare('SELECT COALESCE(MAX(edition),1)+1 AS next FROM spot_versions WHERE original=?').get(original).next;
      const draft = {...spot,...fields};
      const id = db.prepare('INSERT INTO spots(station,client,title,brief,script,target) VALUES (?,?,?,?,?,?)')
        .run(spot.station,spot.client,draft.title,draft.brief,draft.script,draft.target).lastInsertRowid;
      db.prepare('INSERT INTO spot_versions(spot,source,original,edition,request_id,fingerprint) VALUES (?,?,?,?,?,?)')
        .run(id,spot.id,original,edition,requestId,fingerprint);
      return id;
    }
    if (action === 'details') {
      db.prepare('UPDATE spots SET title=?,brief=?,target=?,version=version+1 WHERE station=? AND id=?')
        .run(fields.title,fields.brief,fields.target,spot.station,spot.id);
      db.prepare('DELETE FROM writing_jobs WHERE spot=?').run(spot.id);
    } else {
      db.prepare('UPDATE spots SET script=?,version=version+1 WHERE station=? AND id=?')
        .run(fields.script,spot.station,spot.id);
    }
    return spot.id;
  });
}

export function saveStudioScript(db, req, script) {
  return saveEdit(db,req,'script',{script});
}

function readTarget(req) {
  if (req.body.target===undefined) return req.spot.target;
  if (!['15','30','60'].includes(req.body.target)) fail(400,'Choose a spot length.');
  return Number(req.body.target);
}

export function stationRevisions(app, db) {
  app.post('/spots/:id/versions', (req,res) => {
    res.redirect(303,'/spots/'+saveEdit(db,req,'fork',{target:readTarget(req)}));
  });
  app.post('/spots/:id/details', (req,res) => {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const brief = typeof req.body.brief === 'string' ? req.body.brief.trim() : '';
    if (!title || title.length>140 || !brief || brief.length>4000) fail(400,'Enter a spot name and brief within the field limits.');
    const target = readTarget(req);
    res.redirect(303,'/spots/'+saveEdit(db,req,'details',{title,brief,target}));
  });
}
