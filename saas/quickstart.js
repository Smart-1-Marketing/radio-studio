import { directorDialog } from './director.js';
import { preferences } from './direction.js';
import { reusableFacts, combinedNotes } from './client-facts.js';
import { websiteHost } from './homepage.js';
import { readFileSync } from 'node:fs';
import { WORDS_PER_SECOND } from '../src/services/speech.js';
import { digest, token, transaction } from './db.js';
import { isExpired } from './plans.js';
import { sample, tones, example, lengths, voicePaces } from './quickstart-tools.js';
import { icon as commonIcon } from './icons.js';
import { esc, page, rehearsal } from './views.js';

const tools = readFileSync(new URL('./quickstart-tools.js', import.meta.url), 'utf8');
const saveTools = readFileSync(new URL('./start-save.js', import.meta.url), 'utf8');
const speech = readFileSync(new URL('../src/services/speech.js', import.meta.url), 'utf8');

const symbols = {
  conversational:'M21 11c0 4.5-4 8-9 8l-5 2 .8-3C4.9 16.7 3 14 3 11c0-4.5 4-8 9-8s9 3.5 9 8ZM8 11h.1M12 11h.1M16 11h.1',
  playful:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 10h.2M14 10l1-1 1 1M8 14q4 5 8 0',
  direct:'M14 3 4 14h7l-1 7 10-11h-7l1-7Z',
  custom:'M15 5 19 9M4 20l5-1L21 7l-4-4L5 15l-1 5Z',
  rewind:'M4 8V3M4 8h5M4 8a9 9 0 1 1 0 8',
  options:'M3 7h4M11 7h10M3 17h10M17 17h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  timer:'M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM10 2h4M12 10v4l3 2M18 8l2-2'
};

function icon(key) {
  if (!symbols[key]) return commonIcon(key,18);
  return `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${symbols[key]}"></path></svg>`;
}

function promoDialog() {
  return `<dialog id="promo-dialog" aria-labelledby="promo-title">
    <div class="start-title"><h2 id="promo-title">Paste a promo</h2>
      <button type="button" class="link" id="promo-close">Cancel</button></div>
    <p>Paste flyer, email or website text. Suggestions stay in your browser.</p>
    <label>Original text<textarea id="promo-source" rows="4" maxlength="10000" placeholder="Save 20% on all books. This Saturday only. Visit us on Main Street. Terms apply." autofocus></textarea></label>
    <fieldset id="promo-preview" hidden>
      <legend>Choose the lines to use</legend>
      ${Object.entries({offer:'Offer',timing:'Dates',disclaimer:'Terms',cta:'Call to action'}).map(([key,label])=>
        `<label><input type="checkbox" data-promo="${key}"><strong>${label}</strong><span></span></label>`).join('')}
      <small>Check details before replacing the offer or call to action. Your manual edits stay intact.</small>
    </fieldset>
    <p id="promo-message" role="status"></p>
    <button type="button" class="button light" id="promo-apply" disabled>Apply to brief ${icon('arrow')}</button>
  </dialog>`;
}

function researchDialog(web) {
  return `<dialog id="research-dialog" aria-labelledby="research-title">
    <div class="start-title"><h2 id="research-title">Find business facts</h2>
      <button type="button" class="link" id="research-cancel">Close</button></div>
    <div class="research-method" role="group" aria-label="Find facts using">
      <button type="button" aria-pressed="true" id="research-choose-site">Website</button>
      <button type="button" aria-pressed="false" id="research-choose-paste">${icon('copy')} Paste text</button>
      ${web?`<button type="button" aria-pressed="false" id="research-choose-web">${icon('search')} AI search</button>`:''}
    </div>
    <form id="research-site" autocomplete="off">
      <label>Business website
        <input id="research-domain" type="text" inputmode="url" autocapitalize="none" spellcheck="false" maxlength="2048" placeholder="junipercoffee.com" required>
      </label>
      <small>Only the domain is sent to fetch the public HTTPS homepage. No AI credits used.</small>
      <button id="research-import">${icon('search')} Find facts</button>
    </form>
    ${web?`<form id="research-web" autocomplete="off" hidden>
      <label>Website or business name and city
        <input id="research-query" type="text" maxlength="240" placeholder="Juniper Coffee, Portland, OR" required>
      </label>
      <small>Only this search goes to OpenAI. For a website, we send the domain only. Leave out private information.</small>
      <button id="research-go">${icon('search')} Search the web</button>
      <small>Uses one AI script batch per attempt, even if no facts are found. <a href="/usage" target="_blank" rel="noopener">Check usage</a></small>
    </form>`:''}
    <div id="research-paste" hidden>
      <p>Paste text from a business website, brochure or client email to pull out useful details.</p>
      <label>Business information
        <textarea id="research-source" rows="4" maxlength="12000" placeholder="We roast coffee daily at our waterfront café. Open at six every morning. Call 555-0100."></textarea>
      </label>
      <button type="button" id="research-notes" class="link" hidden>Use saved business facts</button>
      <small>Processed on this device. No AI credits used.</small>
    </div>
    <p id="research-status" role="status"></p>
    <a id="research-homepage" target="_blank" rel="noopener noreferrer" hidden></a>
    <fieldset id="research-results" hidden>
      <legend>Choose what to add to your brief</legend>
      <small>Confirm each fact with the business before recording. Your existing words stay in place.</small>
      <div id="research-list"></div>
    </fieldset>
    <div id="research-actions" hidden>
      <small id="research-count" role="status"></small>
      <button type="button" id="research-apply" disabled class="button light">Add to brief ${icon('arrow')}</button>
    </div>
  </dialog>`;
}

function scriptDialogs() {
  const directions = ['conversational','playful','direct'].map(key=>`<article data-style="${key}">
    <h3>${icon(key)} ${tones[key]}</h3><output></output>
    <small hidden></small><p tabindex="0"></p><button type="button"></button>
  </article>`).join('');
  return `<dialog class="start-dialog" id="compare-dialog" aria-labelledby="compare-title">
    <div class="start-title"><h2 id="compare-title">Compare styles</h2>
      <button type="button" class="link" id="compare-close" autofocus>Close</button></div>
    <p id="compare-hint"></p>
    <div class="start-directions">${directions}</div>
  </dialog>
  <dialog class="start-dialog" id="cut-dialog" aria-labelledby="cut-title">
    <div class="start-title"><h2 id="cut-title">Review timing</h2>
      <button type="button" class="link" id="cut-close" autofocus>Cancel</button></div>
    <p id="cut-note"></p>
    <output id="cut-time"></output>
    <p id="cut-text" tabindex="0"></p>
    <output id="cut-fit"></output>
    <div class="cut-actions">
      <button type="button" id="cut-apply">Use shorter read</button>
      <button type="button" id="cut-extend"></button>
    </div>
  </dialog>`;
}

function renderStart(station,clients=[],trial=false,selected=null,draftKey='',web=false,director=false) {
  const demo = !station;
  const profile = clients.find(c=>c.id===selected);
  const heading = demo ? 'Try a radio spot' : 'Create a commercial';
  const saved = clients.map(c => `<option value="${c.id}"${c===profile?' selected':''}
    data-notes="${esc(c.brief_notes)}" data-website="${esc(c.website)}" data-cta="${esc(c.cta)}" data-tone="${esc(c.tone)}"
    data-target="${esc(c.target)}" data-pronunciation="${esc(c.pronunciation)}" data-disclaimer="${esc(c.disclaimer)}">${esc(c.name)}</option>`).join('');
  const styles = Object.entries(tones).map(([key,label])=>`<label>
    <input type="radio" name="tone" value="${key}"${key===(profile?.tone || 'conversational')?' checked':''}>
    <span>${icon(key)}${label}</span></label>`).join('');
  const targets = lengths.map(n=>`<label><input type="radio" name="target" value="${n}"${n===(profile?.target || 30)?' checked':''}>
    <span>${n} sec</span></label>`).join('');
  return page(heading,`
    <div class="start-heading">
      <div><h1>${heading}</h1>
      <p>${demo?'Change the example or write your own. No account needed.':'Start with an offer, pick a style and make the words yours.'}</p></div>
      <div class="start-jump">
        <a href="#script-preview">Jump to script ${icon('down')}</a>
        ${demo?'<a href="/login">Sign in '+icon('arrow')+'</a>':'<a href="/spots/new">Start with a blank draft '+icon('arrow')+'</a>'}
      </div>
    </div>
    ${trial?'<p class="notice" role="status" id="trial-draft" hidden>Your draft is ready. Review your script, then save it to the studio.</p>':''}
    ${demo?`<section id="demo-fallback"><h2>Sample script</h2>
      <p>${esc(sample('conversational',example.advertiser,example.offer,example.cta))}</p>
      <p>Enable JavaScript to compare the three styles or try your own brief.</p>
      <a href="/trial" class="button light">Start a free trial</a></section>
      <fieldset id="quickstart" aria-label="Radio script demo" hidden>`:
      `<form method="post" action="/start" id="quickstart" data-draft="${draftKey}" data-initial-client="${profile?.id || 'new'}">
        <input type="hidden" name="production" disabled>
        <input type="hidden" name="request_id" value="${token()}">`}
      <section class="start-brief">
        <div class="start-title">
          <h2><span>01</span> The brief</h2>
          <button type="button" class="link" id="start-example" hidden>Try an example</button>
        </div>
        ${demo?'':`<div class="research-row"><label for="brief-client">Client</label>
          <button type="button" id="research-open" class="link" hidden>${icon('search')} Find business facts</button></div>
          <select id="brief-client" name="client">
            <option value="new">Save as a client</option>
            <option value="spec">Spec spot · Skip saving a client</option>
            ${saved?`<optgroup label="Saved clients">${saved}</optgroup>`:''}
          </select>`}
        <label id="start-name">Business name
          <input name="advertiser" maxlength="120" placeholder="${demo?'Juniper Coffee':'Juniper Coffee or junipercoffee.com'}">
        </label>
        ${demo?'':`<div id="reuse-suggestion" hidden>
          <span><b></b> is already in Clients.</span>
          <button type="button" class="link">Use saved client ${icon('arrow')}</button>
        </div>`}
        <div class="start-offer"><label for="start-offer">What should listeners know? <span id="start-extra" class="start-optional" hidden>Optional</span></label>
          <button type="button" class="link" id="promo-open" hidden>${icon('copy')} Paste promo</button></div>
        <textarea id="start-offer" name="offer" maxlength="1500" rows="3" placeholder="An offer, an event or a reason to stop by"></textarea>
        ${demo?'':`<button id="dir-open" type="button" hidden>
          <span>${commonIcon('sound',24)}</span><span>${director?'AI ':''}Commercial Director<small>Compare scripts, voice ideas and music</small></span>${icon('arrow')}</button>`}
        ${demo?'':`<button type="button" class="link" id="start-notes" hidden>Use saved client brief</button>
          <details id="reuse-facts" hidden>
            <summary>${commonIcon('folder',17)} <span>Keep for future spots</span></summary>
            <small aria-live="polite"></small>
            <input type="hidden" name="keep_facts" disabled>
            <label class="reuse-site" hidden><input type="checkbox"><span></span></label>
            <div class="reuse-list"></div>
          </details>`}
        <label>Call to action <span class="start-optional">Optional</span>
          <input name="cta" maxlength="500" value="${esc(profile?.cta)}" placeholder="Visit us on Oak Street before noon.">
        </label>
        <fieldset class="start-duration">
          <legend>Spot length</legend>
          <div class="start-segments">${targets}</div>
        </fieldset>
        <details>
          <summary>${icon('options')} More options</summary>
          <label>Spot name<input name="title" maxlength="140" placeholder="Named automatically"></label>
          <label>Rehearsal pace<select name="pace">
            ${Object.entries(voicePaces).map(([value,label])=>`<option value="${value}"${value==='156'?' selected':''}>${label} · ${value} words per minute</option>`).join('')}
          </select></label>
          <small>Pace changes the timing estimate and read-along speed.</small>
        </details>
        <small id="start-pronunciation" hidden></small>
      </section>
      <section class="start-copy" id="script-preview" tabindex="-1">
        <div class="start-title">
          <h2><span>02</span> Your script</h2>
          <div class="start-share">
            <button type="button" class="link" id="start-compare" hidden>Compare</button>
            <button type="button" class="link" id="demo-copy" aria-label="Copy script" title="Copy script" disabled>${icon('copy')}<span>Copy</span></button>
            <button type="button" class="link" id="demo-download" aria-label="Download .txt" title="Download .txt" disabled>${icon('download')}<span>.txt</span></button>
          </div>
        </div>
        <fieldset>
          <legend class="start-sr">Choose a style or write your own</legend>
          <div class="start-segments start-tones">${styles}</div>
        </fieldset>
        <noscript>Leave the script empty for a sample in your chosen style, or type your own copy below.</noscript>
        <input type="hidden" name="hook" value="0">
        <div class="start-script">
          <textarea name="script" rows="6" maxlength="8000" aria-label="Editable script" placeholder="Choose a style and enter a business and offer to build your script."></textarea>
          <div class="start-foot">
            <span id="start-count"></span>
            <button type="button" class="link" id="start-reset" hidden></button>
            <button type="button" class="link" id="start-hook" hidden>${icon('rewind')} Try another opening</button>
            <button type="button" class="link" id="start-undo" hidden>Undo</button>
          </div>
        </div>
        <small id="start-stale" role="status" hidden>The brief changed. Your edits are still here. Check them before saving.</small>
        <button type="button" class="link" id="start-disclaimer" hidden>Append saved disclaimer</button>
        <div class="start-meter">
          <div class="start-readout">
            <output id="start-time" data-rate="${WORDS_PER_SECOND}"></output>
            <span id="start-fit"></span>
            <button type="button" class="link" id="start-shorten" hidden>Review timing</button>
          </div>
          <svg id="start-wave" aria-hidden="true" viewBox="0 0 600 44" preserveAspectRatio="none"></svg>
        </div>
        <div class="start-actions">
          <button type="button" id="start-read" disabled>${icon('timer')} Rehearse</button>
          ${demo?`<a id="demo-trial" class="button light" href="/trial">Start a free trial ${icon('arrow')}</a>`:
            `<button class="button light" type="submit">Save spot and open studio ${icon('arrow')}</button>`}
        </div>
        <small id="demo-result" role="status"></small>
        ${demo?'<small id="demo-privacy">Keep this draft in the same tab for 30 minutes. Try the studio free for 15 days.</small>':
          '<small id="demo-privacy">Record or upload audio next. Samples use no AI credits.</small>'}
      </section>
    ${demo?'</fieldset>':'</form>'}
    ${rehearsal()}
    ${promoDialog()}
    ${demo?'':researchDialog(web)}
    ${demo?'':directorDialog(director)}
    ${scriptDialogs()}
    <script type="module" src="/${demo?'quickstart-tools':'start-save'}.js"></script>`,station,{library:true});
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
  const target = field('target',2) || '30';
  const hook = field('hook',1) || '0';
  if (!lengths.includes(Number(target)) || !/^[0-2]$/.test(hook)) fail(400,'Choose a spot length and script opening.');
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
  if (tone==='custom' ? !script : !offer && !script)
    fail(400,tone==='custom'?'Enter your script.':'Tell us what listeners should know.');
  const form={requestId,client,advertiser,offer,cta,tone,script,title,target:Number(target),hook:Number(hook)};
  const production=field('production',180);
  if (production) {
    let plan;
    try { plan=preferences(JSON.parse(production)); } catch { /* Invalid selection below. */ }
    if (!plan || plan.tone!==tone) fail(400,'Choose a direction for the current script.');
    form.plan=plan;
  }
  const raw=field('keep_facts',6000);
  if (raw) {
    let keep;
    try { keep=JSON.parse(raw); } catch { fail(400,'Choose facts from the current brief.'); }
    const website=keep?.website;
    const available=new Set(reusableFacts(offer,''));
    if (!keep || client==='spec' || keep.client!==client || typeof keep.name!=='string' || keep.name.length>120 ||
        !Array.isArray(keep.facts) || keep.facts.length>80 || keep.facts.some(text=>!available.has(text)) ||
        new Set(keep.facts).size!==keep.facts.length || combinedNotes('',keep.facts).length>2000 ||
        typeof website!=='string' || (website && websiteHost(website)!==website))
      fail(400,'Choose details for this client from the current brief.');
    form.keep={name:keep.name,facts:keep.facts,website};
  }
  return form;
}

// Merge under the spot write lock. Never overwrite another producer’s
// edits or silently attach selected facts to a different client.
function keepClientFacts(db,station,business,form,created) {
  const {name,facts,website}=form.keep;
  if (name!==business.name || (form.client==='new' && !created)) return 'changed';
  const current=db.prepare(`SELECT brief_notes FROM client_profiles WHERE station=? AND client=?`).get(station,business.id)?.brief_notes || '';
  const allowed=new Set(reusableFacts(form.offer,current));
  const next=combinedNotes(current,facts.filter(text=>allowed.has(text)));
  if (next.length>2000) return 'full';
  const site=db.prepare('SELECT website FROM client_sites WHERE station=? AND client=?').get(station,business.id)?.website;
  if (website && site && site!==website) return 'changed';
  if (next!==current || (website && !site)) {
    db.prepare(`INSERT INTO client_profiles(station,client,contact,brief_notes,revision)
      VALUES(?,?,'',?,1) ON CONFLICT(station,client) DO UPDATE SET
      brief_notes=excluded.brief_notes,revision=revision+1`).run(station,business.id,next);
    if (website && !site) db.prepare('INSERT INTO client_sites(station,client,website) VALUES(?,?,?)').run(station,business.id,website);
  }
  return 'saved';
}

function createSpot(db,station,form) {
  if (isExpired(db,station)) fail(403,'Workspace access is paused.');
  const fingerprint = digest(JSON.stringify(form));
  const previous = db.prepare('SELECT spot,fingerprint FROM quickstart_requests WHERE station=? AND request_id=?')
    .get(station,form.requestId);
  if (previous) {
    if (previous.fingerprint!==fingerprint) fail(409,'This form already saved a commercial. Reopen it from your library.');
    return {spot:previous.spot,profile:db.prepare('SELECT result FROM quickstart_profiles WHERE spot=?').get(previous.spot)?.result};
  }

  let created=false;
  let business = {id:null,name:form.advertiser};
  if (form.client==='new') {
    // A repeat advertiser can share the saved profile. Never replace its notes.
    created=db.prepare('INSERT INTO clients(station,name) VALUES (?,?) ON CONFLICT DO NOTHING').run(station,form.advertiser).changes>0;
    business = db.prepare('SELECT id,name FROM clients WHERE station=? AND name=? COLLATE NOCASE').get(station,form.advertiser);
  } else if (form.client!=='spec') {
    business = db.prepare(`SELECT c.id,c.name,b.disclaimer FROM clients c
      LEFT JOIN client_brands b ON b.station=c.station AND b.client=c.id
      WHERE c.station=? AND c.id=?`).get(station,form.client);
    if (!business) fail(404,'This client is unavailable.');
  }

  const {offer,cta,tone} = form;
  const title = form.title || business.name+' · '+tones[tone];
  const detail=[business.name,offer || form.script,cta].filter(Boolean).join('\n');
  // The studio has a 4,000-character brief and a separate 8,000-character
  // script. Never make a cut-down brief that omits the end of a producer's copy.
  const brief=detail.length<=4000?detail:[business.name,'See the saved script for the full copy.',cta].filter(Boolean).join('\n');
  const script = form.script || sample(tone,business.name,offer,cta,form.target,form.hook,business.disclaimer);
  const spot = db.prepare('INSERT INTO spots(station,client,title,brief,script,target) VALUES (?,?,?,?,?,?)')
    .run(station,business.id,title,brief,script,form.target).lastInsertRowid;
  db.prepare('INSERT INTO quickstart_requests(station,request_id,fingerprint,spot) VALUES (?,?,?,?)')
    .run(station,form.requestId,fingerprint,spot);
  if (form.plan) db.prepare('INSERT INTO spot_directions(spot,tone,voice,bed) VALUES(?,?,?,?)')
    .run(spot,form.plan.tone,form.plan.voice,form.plan.bed);
  const profile=form.keep && keepClientFacts(db,station,business,form,created);
  if (profile) db.prepare('INSERT INTO quickstart_profiles(spot,result) VALUES(?,?)').run(spot,profile);
  return {spot,profile};
}

export function registerDemo(app) {
  // No form or save endpoint on the anonymous page. All previews run in the browser.
  app.get('/demo',(req,res)=>res.send(renderStart()));
  app.get('/src/services/speech.js',(req,res)=>res.type('js').send(speech));
  app.get('/quickstart-tools.js',(req,res)=>res.type('js').send(tools));
}

export function registerQuickstart(app,{db,researchBusiness,director}) {
  db.exec(`CREATE TABLE IF NOT EXISTS quickstart_requests(
    station INTEGER NOT NULL REFERENCES stations(id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    spot INTEGER NOT NULL REFERENCES spots(id), PRIMARY KEY(station,request_id)
  );
  CREATE TABLE IF NOT EXISTS quickstart_profiles(
    spot INTEGER PRIMARY KEY REFERENCES spots(id) ON DELETE CASCADE,
    result TEXT NOT NULL CHECK(result IN ('saved','changed','full'))
  )`);
  app.get('/start-save.js',(req,res)=>res.type('js').send(saveTools));
  app.get('/start',(req,res)=>{
    if (req.station.expired) return res.redirect(303,'/usage');
    const clients = db.prepare(`SELECT c.id,c.name,p.brief_notes,w.website,b.cta,b.pronunciation,b.disclaimer,b.tone,b.target FROM clients c
      LEFT JOIN client_profiles p ON p.station=c.station AND p.client=c.id
      LEFT JOIN client_sites w ON w.station=c.station AND w.client=c.id
      LEFT JOIN client_brands b ON b.station=c.station AND b.client=c.id
      WHERE c.station=? ORDER BY c.name COLLATE NOCASE`).all(req.station.id);
    const trial = req.query.from==='trial' && req.station.role==='owner' && req.station.trialEnds && !clients.length
      && !db.prepare('SELECT 1 FROM spots WHERE station=? LIMIT 1').get(req.station.id);
    const selected = req.query.client;
    if (selected!==undefined && !clients.some(c=>String(c.id)===selected))
      fail(404,'This client is unavailable.');
    const draftKey = digest('radio-draft:'+req.sessionHash+':'+(selected || ''));
    res.send(renderStart(req.station,clients,trial && !selected,Number(selected),draftKey,Boolean(researchBusiness),Boolean(director)));
  });
  app.post('/start',(req,res)=>{
    const json=req.get('Accept')==='application/json';
    const initial=req.body?.initial_client || '';
    if (json && (typeof initial!=='string' ||
        req.body?.draft_key!==digest('radio-draft:'+req.sessionHash+':'+initial)))
      fail(409,'Your sign-in changed. Copy your script and reopen the workspace before saving.');
    const {spot,profile}=transaction(db,()=>{
      // A retry may no longer show facts that were saved on the first attempt.
      // Match those only against an existing receipt, never as new selections.
      const form=readForm(req.body);
      if (json && !form.keep && req.body.retry_facts &&
          db.prepare('SELECT 1 FROM quickstart_requests WHERE station=? AND request_id=?')
            .get(req.station.id,form.requestId)) {
        form.keep=readForm({...req.body,keep_facts:req.body.retry_facts}).keep;
      }
      return createSpot(db,req.station.id,form);
    });
    const url='/spots/'+spot+(profile?'?saved=profile':'');
    if (json) return res.json({url});
    res.redirect(303,url);
  });
}
