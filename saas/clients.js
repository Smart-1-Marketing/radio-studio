import { websiteHost } from './homepage.js';
import { readFileSync } from 'node:fs';
import { icon } from './icons.js';
import { transaction } from './db.js';
import { esc, page } from './views.js';
import { states } from './library.js';
import { versionFields } from './revisions.js';
import { registerClientImport } from './client-import.js';

const scripts = readFileSync(new URL('./client-tools.js',import.meta.url),'utf8');
const tones = { conversational:'Conversational', playful:'Playful', direct:'Direct' };
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
function field(body,key,limit,required=false) {
  const value = body?.[key] ?? '';
  if (typeof value!=='string' || value.includes('\0')) fail(400,'Check the client details and try again.');
  const text = value.replace(/\r\n/g,'\n').trim();
  if (text.length>limit || (required && !text)) fail(400,'Check the client details and try again.');
  return text;
}

// A saved form from before brand defaults existed can still update the name
// and contact without erasing settings it did not display.
function defaults(body,client={}) {
  const read = (key,max)=>Object.hasOwn(body,key) ? field(body,key,max) : client[key] ?? '';
  const tone = read('tone',20);
  const target = String(read('target',2));
  if ((tone && !Object.hasOwn(tones,tone)) || (target && !['15','30','60'].includes(target)))
    fail(400,'Select a script style and spot length from the list.');
  return [read('cta',500),read('pronunciation',300),read('disclaimer',1000),tone,target ? Number(target) : null];
}

const clientQuery = `
  SELECT c.id,c.name,COALESCE(p.contact,'') AS contact,COALESCE(p.brief_notes,'') AS brief_notes,
    COALESCE(p.revision,0) AS revision,w.website,b.cta,b.pronunciation,b.disclaimer,b.tone,b.target
  FROM clients c
  LEFT JOIN client_profiles p ON p.station=c.station AND p.client=c.id
  LEFT JOIN client_brands b ON b.station=c.station AND b.client=c.id
  LEFT JOIN client_sites w ON w.station=c.station AND w.client=c.id
  WHERE c.station=? AND c.id=?`;

function monogram(client) {
  const initials = client.name.split(/\s+/).filter(Boolean).slice(0,2)
    .map(word=>Array.from(word)[0]).join('').toUpperCase();
  return `<span class="cl-avatar cl-color-${client.id%5}" aria-hidden="true">${esc(initials)}</span>`;
}

function profileFields(client={}) {
  const option = (key,label,selected)=>`<option value="${key}"${selected===key?' selected':''}>${label}</option>`;
  return `<label>Client name<input name="name" maxlength="120" required value="${esc(client.name)}" placeholder="Business or advertiser"></label>
    <label>Main contact <span>Optional</span><input name="contact" maxlength="160" value="${esc(client.contact)}" placeholder="Name, email or phone"></label>
    <details class="cl-more"${client.id?' open':''}><summary>${icon('sound')} Brand defaults ${icon('down')}</summary>
      <p>Use these starting points for new sample scripts. Existing spots stay the same.</p>
      <div class="cl-two"><label>Style<select name="tone"><option value="">Any style</option>
        ${Object.entries(tones).map(([key,label])=>option(key,label,client.tone)).join('')}</select></label>
      <label>Length<select name="target"><option value="">Any length</option>
        ${[15,30,60].map(n=>option(n,n+' seconds',client.target)).join('')}</select></label></div>
      <label>Business website <span>Domain only</span><input name="website" maxlength="512" value="${esc(client.website)}" placeholder="junipercoffee.com" inputmode="url" autocapitalize="none" spellcheck="false"></label>
      <label>Business facts<textarea name="brief_notes" rows="3" maxlength="2000" placeholder="Local favorites, services and things worth mentioning">${esc(client.brief_notes)}</textarea></label>
      <label>Call to action<input name="cta" maxlength="500" value="${esc(client.cta)}" placeholder="Visit our store on Market Street"></label>
      <label>Pronunciation <span>For your team</span><input name="pronunciation" maxlength="300" value="${esc(client.pronunciation)}" placeholder="Beaufort sounds like BOH-furt"></label>
      <label>Recurring disclaimer<textarea name="disclaimer" rows="2" maxlength="1000" placeholder="Add terms to every sample script">${esc(client.disclaimer)}</textarea></label>
    </details>`;
}

function badge(state) {
  return `<span data-badge="${state}" class="cl-badge cl-${state}">${states[state]}</span>`;
}

function filters(total,count) {
  const items = [['all','All',total],['changes','Changes',count('changes')],['review','In review',count('review')],['approved','Approved',count('approved')]];
  return `<div class="cl-filters" role="group" aria-label="Filter results" hidden>
    ${items.map(([key,label,n])=>`<button type="button" data-filter="${key}" aria-pressed="${key==='all'}">${label} <span>${n}</span></button>`).join('')}
    </div>`;
}

function searchForm(search,inside=false) {
  const label = inside ? 'Find a commercial' : 'Search clients or contacts';
  return `<form class="cl-search" role="search" action="/clients" method="get" ${inside?'hidden':''}>
    ${icon('search')}<input type="search" name="q" aria-label="${label}" placeholder="${inside?label:'Find a client'}" maxlength="120" value="${esc(search)}">
    ${inside?'':'<button>Search</button>'}</form>`;
}

function clientRow(client,expired) {
  const groups = ['changes','review','approved'].filter(state=>client[state]>0);
  const count = client.spots===1 ? '1 spot' : client.spots+' spots';
  return `<li data-groups="${groups.join(' ')}">
    <a href="/clients/${client.id}" class="cl-identity">${monogram(client)}
      <span class="cl-match"><strong>${esc(client.name)}</strong><small>${esc(client.contact || count)}</small></span></a>
    <div class="cl-activity">${client.contact?`<small>${count}</small>`:''}${groups.map(badge).join('')}</div>
    ${expired ? '' : `<a class="cl-shortcut" href="/start?client=${client.id}" aria-label="New spot for ${esc(client.name)}">${icon('plus')}<span>New spot</span></a>`}
    </li>`;
}

function directory(station,clients,search,added) {
  const filterCount = key=>clients.filter(c=>c[key]>0).length;
  const actions = station.expired ? '' : `<a class="button cl-cta cl-mobile" href="#add-client">${icon('plus')} Add a client</a>`;
  return page('Clients',`<div class="client-studio">
    <div class="cl-heading"><h1>Clients</h1>${actions}</div>
    ${added?`<p class="cl-added" role="status">${icon('tick')} Added ${added} client${added===1?'':'s'}. Pick a client to start a spot.</p>`:''}
    <div class="cl-columns${station.expired?' cl-single':''}">
      <section class="cl-directory" data-directory>
        ${clients.length || search ? `<div class="cl-head">${searchForm(search)}
          ${search?'<a class="cl-back" href="/clients">Clear search</a>':''}
          ${clients.length?filters(clients.length,filterCount):''}</div>`:''}
        ${clients.length ? `<ul class="cl-list">${clients.map(c=>clientRow(c,station.expired)).join('')}</ul>` : ''}
        <p class="cl-empty" role="status" ${clients.length?'hidden':''}>${clients.length || search ? 'No matching clients.' : station.expired ? 'No saved clients.' : ''}</p>
        ${clients.length || search || station.expired ? '' : `<div class="cl-intro">
          <div class="cl-vinyl" aria-hidden="true"></div><h2>Who’s on the air?</h2>
          <p>Save a client once. Start each new spot with their usual style, timing and call to action.</p>
          <a class="cl-back" href="/start">Make a spec spot first ${icon('arrow')}</a>
        </div>`}
      </section>
      ${station.expired ? '' : `<section id="add-client" class="cl-brand">
        <header><span>${icon('people')}</span><div><h2>Add a client</h2><small>Only the name is required.</small></div></header>
        <form method="post" action="/clients">${profileFields()}<button class="cl-cta">${icon('plus')} Save client</button></form>
        <a class="cl-back cl-import-link" href="/clients/import">${icon('copy')} Import from a spreadsheet ${icon('arrow')}</a>
      </section>`}
    </div>${tools}</div>`,station,{library:true});
}

function status(spot,now) {
  if (spot.decision) return spot.decision;
  if (spot.review) return spot.expires>now?'review':'expired';
  if (spot.take) return 'recorded';
  if (spot.waiting>now) return 'waiting';
  return spot.scripted ? 'scripted' : 'draft';
}

function commercial(spot,expired) {
  const path = '/spots/'+spot.id;
  const edition = spot.edition ? ' · Version '+spot.edition : '';
  const title = esc(spot.title);
  return `<li data-groups="${spot.state}">
      <div class="cl-track">
        <span class="cl-audio" aria-hidden="true">${icon(spot.take?'sound':'mic')}</span>
        <div class="cl-match"><a href="${path}">${title}</a><small>${spot.target} sec target${edition}</small></div>
        ${badge(spot.state)}
      </div>
      ${spot.note && spot.state==='changes' ? `<p class="cl-note">${esc(spot.note)}</p>`:''}
      ${spot.take ? `<audio controls aria-label="Listen to ${title}" preload="none" src="${path}/audio"></audio>`:''}
      <div class="cl-actions">
        <a href="${path}">Open spot ${icon('arrow')}</a>
        ${spot.take ? `<a href="${path}/audio?download=1" download>${icon('download')} Download</a>` : ''}
        ${expired ? '' : `<form method="post" action="${path}/versions">${versionFields(spot)}
          <button aria-label="New version of ${title}">${icon('history')} New version</button></form>`}
      </div>
    </li>`;
}

function brandPanel(client,expired) {
  const defaults = [
    ['Style',tones[client.tone]],['Length',client.target && client.target+' seconds'],
    ['Website',client.website],['Business facts',client.brief_notes],['Call to action',client.cta],
    ['Pronunciation',client.pronunciation],['Recurring disclaimer',client.disclaimer]
  ].filter(([,value])=>value);
  return `<section id="brand" class="cl-brand">
    <header><span>${icon('sound')}</span><div><h2>Brand defaults</h2><small>Your starting point for new spots.</small></div></header>
    ${defaults.length ? `<dl>${defaults.map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`
       : '<p>No defaults saved yet.</p>'}
    ${expired ? '' : `<details class="cl-edit"><summary>${icon('script')} Edit client details ${icon('down')}</summary>
      <form method="post" action="/clients/${client.id}">
        <input type="hidden" name="revision" value="${client.revision}">
        ${profileFields(client)}<button class="cl-cta">Save client changes</button>
      </form></details>`}
  </section>`;
}

function clientProfile(station,client,spots) {
  const count = key=>spots.filter(s=>s.state===key).length;
  const blank = station.expired ? '' : `<details class="cl-blank"><summary>Start with a blank draft</summary>
    <form method="post" action="/spots"><input type="hidden" name="client" value="${client.id}">
    <label>Spot name<input name="title" maxlength="140" required></label>
    <label>What should listeners know?<textarea name="brief" rows="3" maxlength="4000" required>${esc(client.brief_notes)}</textarea></label>
    <button>Create draft</button></form></details>`;
  return page(client.name,`<div class="client-studio"><a class="cl-back" href="/clients">${icon('back')} All clients</a>
    <a class="cl-back" href="/voices?client=${client.id}">Edison Voice ${icon('mic',15)}</a>
    <a class="cl-back" href="/approvals?client=${client.id}">Approvals ${icon('arrow')}</a>
    <a class="cl-back cl-jump" href="#brand">Brand defaults ${icon('down')}</a>
    <div class="cl-banner">
      ${monogram(client)}<div><h1>${esc(client.name)}</h1>
        <p>${client.contact?esc(client.contact):spots.length===1?'1 commercial':spots.length+' commercials'}</p></div>
      ${station.expired?'':`<a class="button cl-cta" href="/start?client=${client.id}">${icon('plus')} Start a spot for this client</a>`}
    </div>
    <div class="cl-columns">
      <section class="cl-commercials" data-directory>
        <div class="cl-head"><h2>Commercials</h2>
          ${spots.length>3 ? searchForm('',true) : ''}
          ${spots.length ? filters(spots.length,count):''}</div>
        ${spots.length ? `<ul class="cl-list">${spots.map(s=>commercial(s,station.expired)).join('')}</ul>`:''}
        <p class="cl-empty" role="status" ${spots.length?'hidden':''}>${spots.length?'No matching commercials.':'No spots yet. Commercials and versions for this client will appear here.'}</p>
        ${blank}
      </section>
      ${brandPanel(client,station.expired)}
    </div>${tools}</div>`,station,{library:true});
}

const tools = '<script defer src="/client-tools.js"></script>';
export function registerClientRoutes(app, db) {
  // Older workspaces already have clients. Missing optional profiles read as revision zero.
  db.exec(`CREATE TABLE IF NOT EXISTS client_profiles(
    station INTEGER NOT NULL, client INTEGER NOT NULL, contact TEXT NOT NULL,
    brief_notes TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(station,client), FOREIGN KEY(station,client) REFERENCES clients(station,id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS client_sites(
    station INTEGER NOT NULL,client INTEGER NOT NULL,website TEXT NOT NULL,
    PRIMARY KEY(station,client),FOREIGN KEY(station,client) REFERENCES clients(station,id) ON DELETE CASCADE
  )`);
  // Keep the original profile shape compatible with earlier workspace data.
  db.exec(`CREATE TABLE IF NOT EXISTS client_brands(
    station INTEGER NOT NULL, client INTEGER NOT NULL,
    cta TEXT NOT NULL DEFAULT '', pronunciation TEXT NOT NULL DEFAULT '',
    disclaimer TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT ''
      CHECK(tone IN ('','playful','conversational','direct')),
    target INTEGER CHECK(target IN (15,30,60)),
    PRIMARY KEY(station,client), FOREIGN KEY(station,client) REFERENCES clients(station,id)
  )`);
  const saveProfile = db.prepare(`INSERT INTO client_profiles(station,client,contact,brief_notes,revision)
    VALUES (?,?,?,?,1) ON CONFLICT(station,client) DO UPDATE SET
    contact=excluded.contact, brief_notes=excluded.brief_notes, revision=revision+1`);
  const saveBrand = db.prepare(`INSERT INTO client_brands(station,client,cta,pronunciation,disclaimer,tone,target)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(station,client) DO UPDATE SET cta=excluded.cta,pronunciation=excluded.pronunciation,
    disclaimer=excluded.disclaimer,tone=excluded.tone,target=excluded.target`);
  function save(station,client,body) {
    saveProfile.run(station,client.id,field(body,'contact',160),field(body,'brief_notes',2000));
    saveBrand.run(station,client.id,...defaults(body,client));
    if (Object.hasOwn(body,'website')) {
      const input=field(body,'website',512);
      const website=websiteHost(input);
      if (input && !website) fail(400,'Use a public business website, such as example.com.');
      if (website) db.prepare(`INSERT INTO client_sites(station,client,website) VALUES (?,?,?)
        ON CONFLICT(station,client) DO UPDATE SET website=excluded.website`).run(station,client.id,website);
      else db.prepare('DELETE FROM client_sites WHERE station=? AND client=?').run(station,client.id);
    }
  }
  const getClient = db.prepare(clientQuery);
  registerClientImport(app,db,save);
  app.get('/client-tools.js', (req,res)=>res.type('js').send(scripts));
  app.get('/clients', (req,res) => {
    const search = field(req.query,'q',120);
    const clients = db.prepare(`SELECT c.id,c.name,p.contact,COUNT(s.id) AS spots,
      SUM(t.decision='approved') AS approved,SUM(t.decision='changes') AS changes,
      SUM(t.review IS NOT NULL AND t.decision IS NULL AND t.expires>?) AS review
      FROM clients c
      LEFT JOIN client_profiles p ON p.station=c.station AND p.client=c.id
      LEFT JOIN spots s ON s.station=c.station AND s.client=c.id
      LEFT JOIN take_status t ON t.spot=s.id AND t.version=s.version
      WHERE c.station=? GROUP BY c.id ORDER BY c.name COLLATE NOCASE`).all(Date.now(),req.station.id);
    const matches = clients.filter(c=>(c.name+' '+(c.contact||'')).toLowerCase().includes(search.toLowerCase()));
    const added=typeof req.query.added==='string' && /^(?:[1-9]\d?|100)$/.test(req.query.added) ? Number(req.query.added) : 0;
    res.send(directory(req.station,matches,search,added));
  });

  app.post('/clients', (req,res) => {
    const station = req.station.id;
    const name = field(req.body,'name',120,true);
    const id = transaction(db, () => {
      const result = db.prepare('INSERT INTO clients(station,name) VALUES (?,?) ON CONFLICT DO NOTHING').run(station,name);
      if (!result.changes) fail(409,'A client with this name already exists in your workspace.');
      save(station,{id:result.lastInsertRowid},req.body);
      return result.lastInsertRowid;
    });
    res.redirect(303,'/clients/'+id);
  });

  app.get('/clients/:clientId', (req,res) => {
    const client = getClient.get(req.station.id,req.params.clientId);
    if (!client) fail(404,'Client unavailable.');
    const now = Date.now();
    const spots = db.prepare(`SELECT s.id,s.station,s.client,s.title,s.brief,s.version,s.target,length(trim(s.script))>0 AS scripted,
      t.id AS take,t.review,t.expires,t.decision,t.note,v.edition,r.expires AS waiting
      FROM spots s LEFT JOIN take_status t ON t.spot=s.id AND t.version=s.version
      LEFT JOIN spot_versions v ON v.spot=s.id LEFT JOIN snap_requests r ON r.spot=s.id
      LEFT JOIN spot_activity a ON a.spot=s.id
      WHERE s.station=? AND s.client=? ORDER BY a.touched DESC,s.id DESC`)
      .all(req.station.id,client.id).map(s=>({...s,state:status(s,now)}));
    res.send(clientProfile(req.station,client,spots));
  });

  app.post('/clients/:clientId', (req,res) => {
    const station = req.station.id;
    const id = transaction(db, () => {
      const client = getClient.get(station,req.params.clientId);
      if (!client) fail(404,'Client unavailable.');
      if (String(client.revision)!==req.body?.revision) fail(409,'The client details changed. Reopen the profile before saving.');
      const name = field(req.body,'name',120,true);
      const taken = db.prepare('SELECT 1 FROM clients WHERE station=? AND name=? COLLATE NOCASE AND id<>?').get(station,name,client.id);
      if (taken) fail(409,'A client with this name already exists in your workspace.');
      db.prepare('UPDATE clients SET name=? WHERE station=? AND id=?').run(name,station,client.id);
      save(station,client,req.body);
      return client.id;
    });
    res.redirect(303,'/clients/'+id);
  });
}
