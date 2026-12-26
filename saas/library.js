import { esc, page } from './views.js';
import { icon } from './icons.js';

export const states = {
  draft:'Draft',scripted:'Script ready',waiting:'Awaiting voice',recorded:'Recorded',
  review:'In review',expired:'Review expired',changes:'Changes requested',approved:'Approved'
};

export function initLibrary(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS spot_activity (
      spot INTEGER PRIMARY KEY REFERENCES spots(id), touched INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS spot_organization (
      spot INTEGER PRIMARY KEY REFERENCES spots(id), favorite INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0);`);
  for (const [table,column] of [['spots','id'],['takes','spot'],['snap_requests','spot']]) {
    for (const event of ['INSERT','UPDATE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS library_${table}_${event}
        AFTER ${event} ON ${table} BEGIN
        INSERT INTO spot_activity(spot,touched) VALUES(NEW.${column},unixepoch('subsec')*1000)
        ON CONFLICT(spot) DO UPDATE SET touched=excluded.touched;
        END`);
    }
  }
}

export function registerLibrary(app,db) {
  // Archive and favorite affect the shared library only, never a review or take.
  app.post('/library/:spot/organize',(req,res)=>{
    const {field,value,view,status,q} = req.body || {};
    if (!['archived','favorite'].includes(field) || !['0','1'].includes(value)) return res.sendStatus(400);
    const change = db.prepare(`INSERT INTO spot_organization(spot,${field})
      SELECT id,? FROM spots WHERE station=? AND id=?
      ON CONFLICT(spot) DO UPDATE SET ${field}=excluded.${field}`)
      .run(Number(value),req.station.id,req.params.spot);
    if (!change.changes) return res.sendStatus(404);
    res.redirect(303,url(filters({view,status,q})));
  });

  const stationLibrary = db.prepare(`
    SELECT s.id,s.title,s.client,s.target,v.edition,c.name AS advertiser,t.id AS take,t.review,t.expires,t.decision,
           p.id AS campaign,a.touched,o.favorite,o.archived,r.expires AS waiting,length(trim(s.script))>0 AS scripted,
           instr(lower(s.script),lower(?))>0 AS script_match
    FROM spots s
    LEFT JOIN clients c ON c.station=s.station AND c.id=s.client
    LEFT JOIN snap_requests r ON r.spot=s.id
    LEFT JOIN take_status t ON t.spot=s.id AND t.version=s.version
    LEFT JOIN spot_versions v ON v.spot=s.id
    LEFT JOIN campaign_items i ON i.spot=s.id
    LEFT JOIN campaigns p ON p.id=i.campaign AND p.station=s.station
    LEFT JOIN spot_activity a ON a.spot=s.id
    LEFT JOIN spot_organization o ON o.spot=s.id
    WHERE s.station=?
    ORDER BY a.touched DESC,s.id DESC`);
  app.get('/', (req,res)=>{
    const now = Date.now();
    const filter = filters(req.query);
    const rows = stationLibrary.all(filter.q,req.station.id).map(s=>{
      let state = s.scripted ? 'scripted' : 'draft';
      if (s.waiting>now) state = 'waiting';
      if (s.take) state = 'recorded';
      if (s.decision) state = s.decision;
      else if (s.review) state = s.expires>now ? 'review' : 'expired';
      return {...s,state};
    });
    res.send(library(req.station,rows,filter));
  });
}

function filters(query) {
  return {
    q:typeof query.q==='string' ? query.q.trim().slice(0,160) : '',
    status:typeof query.status==='string' && Object.hasOwn(states,query.status) ? query.status : '',
    view:['favorites','archive'].includes(query.view)?query.view:''
  };
}
function url(filter) {
  const params = new URLSearchParams();
  for (const [k,v] of Object.entries(filter)) if (v) params.set(k,v);
  return '/'+(params.size?'?'+params:'')+'#commercials';
}
const date = ms => new Date(ms).toLocaleDateString('en-US',{month:'short',day:'numeric'});
const action = {draft:'Write script',scripted:'Record spot',waiting:'View invitation',recorded:'Review recording',
  review:'Manage link',expired:'Renew link',changes:'Read feedback',approved:'Download files'};
function linkFor(s) {
  return '/spots/'+s.id+(s.state==='recorded'?'#recording':s.take?'#client-review':s.state==='waiting'?'#snap':s.scripted?'#recording':'');
}

function row(s,station,filter) {
  const open = '/spots/'+s.id;
  const campaign = s.campaign?` <a class="library-campaign" href="/campaigns/${s.campaign}" aria-label="View campaign for ${esc(s.title)}">View campaign</a>`:'';
  const toggle = (field,label,glyph)=>`<form method="post" action="/library/${s.id}/organize">
    ${Object.entries({...filter,field,value:s[field]?0:1}).map(([k,v])=>`<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}
    <button class="library-tool" title="${label}" aria-label="${label} · ${esc(s.title)}" aria-pressed="${Boolean(s[field])}">${icon(glyph,18)}</button></form>`;
  return `<li class="library-row">
    ${s.take ? `<button type="button" hidden class="audition-toggle" aria-label="Play ${esc(s.title)}" aria-pressed="false">${icon('play',18)}${icon('pause',18)}</button>
      <audio preload="none" src="${open}/audio?take=${encodeURIComponent(s.take)}"></audio>`
    : `<span class="paper-icon">${icon(s.waiting>Date.now()?'mic':'script')}</span>`}
    <div class="track"><a class="spot-title" href="${open}">${esc(s.title)}</a>
      <small>${s.client?`<a href="/clients/${s.client}">${esc(s.advertiser)}</a>`:'Spec spot'} · :${s.target}${s.edition?' · V'+s.edition:''}${campaign}</small>
      ${s.take?'<div class="audition-flow" hidden><input type="range" min="0" max="1000" value="0" aria-label="Playback position"><output></output></div>':''}
    </div>
    <span class="state state-${s.state}">${states[s.state]}</span>
    <span class="row-date">${s.touched?date(s.touched):'—'}</span>
    <div class="row-tools">
      ${s.take?`<a class="library-tool" href="${open}/audio?download=1&amp;take=${encodeURIComponent(s.take)}" title="Download audio" aria-label="Download ${esc(s.title)}">${icon('download',17)}</a>`:''}
      ${station.expired?'':toggle('favorite',s.favorite?'Unfavorite':'Favorite','favorite')+toggle('archived',s.archived?'Restore':'Archive','archive')}
      <a class="library-tool" href="${open}" aria-label="Open ${esc(s.title)}">${icon('arrow',19)}</a>
    </div></li>`;
}
function library(station,rows,filter) {
  const {q,status,view} = filter;
  const active = rows.filter(s=>!s.archived);
  const last = active[0];
  const scope = view==='archive'?rows.filter(s=>s.archived):view==='favorites'?active.filter(s=>s.favorite):active;
  const found = scope.filter(s=>s.script_match || (s.title+' '+(s.advertiser || 'Spec spot')).toLowerCase().includes(q.toLowerCase()));
  const matches = found.filter(s=>!status || s.state===status);
  const count = key => active.filter(s=>s.state===key).length;
  const create = station.expired?'':`<a class="button light" href="/start">${icon('plus')} New spot</a>`;
  const tab = (id,name,glyph)=>`<a href="${esc(url({view:id}))}"${id===view?' aria-current="page"':''}>${glyph?icon(glyph,16):''}${name}</a>`;
  const focus = !view && !q && !status;
  const work = [['changes','Changes requested','message'],['review','With clients','send'],['approved','Approved','circle']];
  return page('Spot library',`
    <div class="library-top"><div><p class="overline">${esc(station.name)}</p><h1>Spot library</h1></div>${create}</div>
    ${!focus?'':last ? `<div class="studio-overview">
      <div class="resume-spot dark"><div class="resume-copy">
        <p class="eyebrow">Pick up where you left off</p>
        <h2>${esc(last.title)}</h2>
        <p>${esc(last.advertiser || 'Spec spot')} · :${last.target} · ${states[last.state]}</p>
        <a href="${station.expired?'/spots/'+last.id:linkFor(last)}">${station.expired?'Open commercial':action[last.state]} ${icon('arrow')}</a>
      </div></div>
      <section class="attention"><h2>Production queue</h2>
        ${work.map(([state,title,glyph])=>`<a href="/?status=${state}#commercials"><span class="state-${state}">${icon(glyph,17)}</span>${title}<b>${count(state)}</b>${icon('arrow',16)}</a>`).join('')}
      </section></div>` : station.expired?'':`<div class="resume-spot empty dark"><div class="resume-copy">
        <p class="eyebrow">Your studio is ready</p>
        <h2>${rows.length?'Start a new commercial':'Make your first commercial.'}</h2>
        <p>Pick a style, record a voice and send a private review link.</p>
        <a href="/start">Create a commercial ${icon('arrow')}</a></div></div>`}
    <section id="commercials" class="library-panel">
      <div class="library-controls">
        <div class="library-tabs">${tab('','All spots')}${tab('favorites','Favorites','favorite')}${tab('archive','Archive','archive')}</div>
        <form class="library-search" method="get" action="/#commercials" role="search">
          <input type="hidden" name="view" value="${view}">
          <label>${icon('search',17)}<input name="q" type="search" aria-label="Search commercials" maxlength="160" value="${esc(q)}" placeholder="Search spots, scripts, clients"></label>
          <select aria-label="Status" name="status"><option value="">All statuses</option>${Object.entries(states).map(([k,v])=>`<option value="${k}"${status===k?' selected':''}>${v}</option>`).join('')}</select>
          <button>Find</button>
        </form>
      </div>
      ${q||status?`<p class="filter-by">${matches.length} matching · <a href="${esc(url({view}))}">Clear filters</a></p>`:''}
      ${matches.length?`<div class="list-header" aria-hidden="true"><span>Commercial</span><span>Status</span><span>Updated</span><span></span></div>
        <ul class="record-list">${matches.map(s=>row(s,station,filter)).join('')}</ul>`:
        `<div class="empty-library">${icon(view==='favorites'?'favorite':view==='archive'?'archive':'library',27)}
          <p>${q || status?'No commercials match these filters.':view==='favorites'?'Star a spot in your library to keep it here.':view==='archive'?'Archived spots stay here with their recordings and links.':'Your saved commercials will appear here.'}</p></div>`}
      <small class="library-hint">${view==='archive'?'Archiving keeps recordings, shared links and storage usage intact. Restore any spot to move it back.':matches.length?'Favorites and archives are shared with your team.':''}</small>
    </section>
    ${station.needsBackup?'<p class="backup-reminder">Keep access to your workspace. <a href="/security">Save a password recovery code</a></p>':''}
    <script defer src="/library-tools.js"></script>`,station,{library:true});
}
