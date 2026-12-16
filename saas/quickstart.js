import { readFileSync } from 'node:fs';
import { WORDS_PER_SECOND } from '../src/services/speech.js';
import { digest, token, transaction } from './db.js';
import { isExpired } from './plans.js';
import { sample, tones } from './quickstart-tools.js';
import { esc, page } from './views.js';

const tools = readFileSync(new URL('./quickstart-tools.js', import.meta.url), 'utf8');

function demoActions() {
  return `<div class="demo-actions">
    <button type="button" id="demo-copy" disabled>Copy script</button>
    <button type="button" id="demo-download" disabled>Download .txt</button>
  </div>
  <small id="demo-result" role="status"></small>
  <a id="demo-trial" class="button light" href="/trial">Start a free trial <span aria-hidden="true">→</span></a>
  <small id="demo-privacy">Your draft stays in this tab. Start your 15-day trial here within 30 minutes to bring it along.</small>`;
}

function demoFallback() {
  return `<section id="demo-fallback"><h2>Sample script</h2>
    <p>${esc(sample('conversational','Juniper Coffee','Bring a friend on Saturday and get two coffees for the price of one.','Visit us on Oak Street before noon.'))}</p>
    <p>Enable JavaScript to try your own brief and compare scripts on this page.</p>
    <a class="button light" href="/trial">Start a free trial</a></section>`;
}

function renderStart(station, clients=[], trial=false, selected=null) {
  const demo = !station;
  const heading = demo ? 'Try a radio spot' : 'Create a commercial';
  const saved = clients.map(c => `<option value="${c.id}"${c.id===selected?' selected':''} data-notes="${esc(c.brief_notes)}">${esc(c.name)}</option>`).join('');
  const styles = Object.entries(tones).map(([key,label]) => `<label>
    <input type="radio" name="tone" value="${key}"${key==='conversational'?' checked':''}>
    <span>${label}</span>
  </label>`).join('');
  return page(heading, `
    <div class="start-heading">
      <h1>${heading}</h1>
      ${demo ? '<a href="/login">Sign in</a>' : '<a href="/spots/new">Start with a blank draft</a>'}
    </div>
    ${trial ? '<p class="notice" role="status" id="trial-draft" hidden>Your draft is ready. Review your script, then save it to the studio.</p>' : ''}
    ${demo ? `<p>Try three styles, edit the words and take your script with you. No account needed.</p>
      ${demoFallback()}<fieldset id="quickstart" aria-label="Radio script demo" hidden>` :
      `<form method="post" action="/start" id="quickstart">
        <input type="hidden" name="request_id" value="${token()}">`}
      <section>
        <div class="start-title">
          <h2><span>01</span> The brief</h2>
          <button type="button" class="link" id="start-example" hidden>Try an example</button>
        </div>
        ${demo ? '' : `<label>Client
          <select name="client">
            <option value="new">Save as a client</option>
            <option value="spec">Spec spot · Skip saving a client</option>
            ${saved?`<optgroup label="Saved clients">${saved}</optgroup>`:''}
          </select>
        </label>`}
        <label id="start-name">Business name
          <input name="advertiser" maxlength="120" placeholder="Juniper Coffee">
        </label>
        <label>What should listeners know? <span id="start-extra" class="start-optional" hidden>Optional</span>
          <textarea name="offer" maxlength="1500" rows="3" placeholder="Bring a friend on Saturday and get two coffees for the price of one."></textarea>
        </label>
        ${demo ? '' : '<button type="button" class="link" id="start-notes" hidden>Use saved client brief</button>'}
        <label>What should they do? <span class="start-optional">Optional</span>
          <input name="cta" maxlength="500" placeholder="Visit us on Oak Street before noon.">
        </label>
        <details>
          <summary>More options</summary>
          <label>Spot name<input name="title" maxlength="140" placeholder="Named automatically"></label>
        </details>
      </section>
      <section class="start-copy">
        <div class="start-title">
          <h2><span>02</span> Your script</h2>
          <div class="start-wave" aria-hidden="true"></div>
        </div>
        <fieldset>
          <legend>Choose a style or write your own</legend>
          <div class="start-tones">${styles}</div>
        </fieldset>
        <noscript>Leave the script empty for a sample in your chosen style, or type your own copy below.</noscript>
        <label>Editable script
          <textarea name="script" rows="7" maxlength="8000" placeholder="Choose a style and enter a business and offer to build your script."></textarea>
        </label>
        <div class="start-readout">
          <output class="timing" id="start-time" data-rate="${WORDS_PER_SECOND}"></output>
          <button type="button" class="link" id="start-reset" hidden>Use original sample</button>
        </div>
        <small id="start-stale" role="status" hidden>The brief changed. Your edits are still here. Check them before saving.</small>
        ${demo ? demoActions() : `<button class="button light" type="submit">Save spot and open studio <span aria-hidden="true">→</span></button>
        <small>Record or upload audio next. Samples use no AI credits.</small>`}
      </section>
    ${demo ? '</fieldset>' : '</form>'}
    <script type="module" src="/quickstart-tools.js"></script>`,station,{library:true});
}

function fail(status,message) {
  throw Object.assign(new Error(message), {status});
}

function readForm(body) {
  function field(key,limit) {
    const raw = body?.[key] ?? '';
    const text = typeof raw==='string' ? raw.replace(/\r\n/g,'\n').trim() : raw;
    if (typeof text!=='string' || text.length>limit || text.includes('\0'))
      fail(400,'Check the spot details and try again.');
    return text;
  }
  const requestId = field('request_id',64);
  const client = field('client',16);
  const tone = field('tone',20);
  const advertiser = field('advertiser',120);
  const offer = field('offer',1500);
  const cta = field('cta',500);
  const script = field('script',8000);
  const title = field('title',140);
  if (!/^[a-f0-9]{64}$/.test(requestId)) fail(400,'Reopen the form before creating a commercial.');
  if (!Object.hasOwn(tones,tone)) fail(400,'Choose a script style.');
  if (client==='new' || client==='spec') {
    if (!advertiser) fail(400,'Enter the name of the business.');
  } else if (!/^[1-9]\d*$/.test(client) || !Number.isSafeInteger(Number(client))) {
    fail(400,'Choose a client or a spec spot.');
  }
  if (tone==='custom' ? !script : !offer)
    fail(400,tone==='custom'?'Enter your script.':'Tell us what listeners should know.');
  return {requestId,client,advertiser,offer,cta,tone,script,title};
}

function createSpot(db,station,form) {
  if (isExpired(db,station)) fail(403,'Workspace access is paused.');
  const fingerprint = digest(JSON.stringify(form));
  const previous = db.prepare('SELECT spot,fingerprint FROM quickstart_requests WHERE station=? AND request_id=?')
    .get(station,form.requestId);
  if (previous) {
    if (previous.fingerprint!==fingerprint) fail(409,'This form already saved a commercial. Reopen it from your library.');
    return previous.spot;
  }

  let business = {id:null,name:form.advertiser};
  if (form.client==='new') {
    // A repeat advertiser can share the saved profile. Never replace its notes.
    db.prepare('INSERT INTO clients(station,name) VALUES (?,?) ON CONFLICT DO NOTHING').run(station,form.advertiser);
    business = db.prepare('SELECT id,name FROM clients WHERE station=? AND name=? COLLATE NOCASE').get(station,form.advertiser);
  } else if (form.client!=='spec') {
    business = db.prepare('SELECT id,name FROM clients WHERE station=? AND id=?').get(station,form.client);
    if (!business) fail(404,'This client is unavailable.');
  }

  const {offer,cta,tone} = form;
  const title = form.title || business.name+' · '+tones[tone];
  const brief = [business.name, offer || form.script.slice(0,1500), cta].filter(Boolean).join('\n');
  const script = form.script || sample(tone,business.name,offer,cta);
  const spot = db.prepare('INSERT INTO spots(station,client,title,brief,script) VALUES (?,?,?,?,?)')
    .run(station,business.id,title,brief,script).lastInsertRowid;
  db.prepare('INSERT INTO quickstart_requests(station,request_id,fingerprint,spot) VALUES (?,?,?,?)')
    .run(station,form.requestId,fingerprint,spot);
  return spot;
}

export function registerDemo(app) {
  // No form or save endpoint on the anonymous page. All previews run in the browser.
  app.get('/demo',(req,res)=>res.send(renderStart()));
  app.get('/quickstart-tools.js',(req,res)=>res.type('js').send(tools));
}

export function registerQuickstart(app,{db}) {
  db.exec(`CREATE TABLE IF NOT EXISTS quickstart_requests(
    station INTEGER NOT NULL REFERENCES stations(id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    spot INTEGER NOT NULL REFERENCES spots(id), PRIMARY KEY(station,request_id)
  )`);
  app.get('/start',(req,res)=>{
    if (req.station.expired) return res.redirect(303,'/usage');
    const clients = db.prepare(`SELECT c.id,c.name,p.brief_notes FROM clients c
      LEFT JOIN client_profiles p ON p.station=c.station AND p.client=c.id
      WHERE c.station=? ORDER BY c.name COLLATE NOCASE`).all(req.station.id);
    const trial = req.query.from==='trial' && req.station.role==='owner' && req.station.trialEnds && !clients.length
      && !db.prepare('SELECT 1 FROM spots WHERE station=? LIMIT 1').get(req.station.id);
    const selected = req.query.client;
    if (selected!==undefined && !clients.some(c=>String(c.id)===selected))
      fail(404,'This client is unavailable.');
    res.send(renderStart(req.station,clients,trial && !selected,Number(selected)));
  });
  app.post('/start',(req,res)=>{
    const form = readForm(req.body);
    const spot = transaction(db,()=>createSpot(db,req.station.id,form));
    res.redirect(303,'/spots/'+spot);
  });
}
