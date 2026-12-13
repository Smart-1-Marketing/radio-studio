import { esc, page } from './views.js';

const states = {
  draft: 'Draft', scripted: 'Script ready', recorded: 'Recorded',
  review: 'In review', expired: 'Review expired', changes: 'Changes requested', approved: 'Approved'
};

export function registerLibrary(app, db) {
  // Record activity as part of the same transaction as the underlying edit.
  // A pre-pilot spot without an activity row falls back to creation order.
  db.exec(`CREATE TABLE IF NOT EXISTS spot_activity (
    spot INTEGER PRIMARY KEY REFERENCES spots(id), touched INTEGER NOT NULL
  )`);
  for (const [table, column] of [['spots', 'id'], ['takes', 'spot']]) {
    for (const event of ['INSERT', 'UPDATE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS library_${table}_${event}
        AFTER ${event} ON ${table} BEGIN
        INSERT INTO spot_activity(spot,touched) VALUES(NEW.${column},unixepoch('subsec')*1000)
        ON CONFLICT(spot) DO UPDATE SET touched=excluded.touched;
        END`);
    }
  }

  const stationLibrary = db.prepare(`
    SELECT s.id,s.title,s.client,v.edition,c.name AS advertiser,t.id AS take,t.review,t.expires,t.decision,
           length(trim(s.script))>0 AS scripted
    FROM spots s
    LEFT JOIN clients c ON c.station=s.station AND c.id=s.client
    LEFT JOIN takes t ON t.spot=s.id AND t.version=s.version
    LEFT JOIN spot_versions v ON v.spot=s.id
    LEFT JOIN spot_activity a ON a.spot=s.id
    WHERE s.station=?
    ORDER BY a.touched DESC,s.id DESC`);
  app.get('/', (req,res) => {
    const now = Date.now();
    const rows = stationLibrary.all(req.station.id).map(s => {
      let state = s.scripted ? 'scripted' : 'draft';
      if (s.take) state = 'recorded';
      if (s.review) state = s.decision || (s.expires>now ? 'review' : 'expired');
      return {...s, state};
    });
    const q = typeof req.query.q==='string' ? req.query.q.trim().slice(0,160) : '';
    const status = typeof req.query.status==='string' && Object.hasOwn(states,req.query.status) ? req.query.status : '';
    res.send(library(req.station,rows,q,status));
  });
}

function queryLink(q,status) {
  const params = new URLSearchParams();
  if (q) params.set('q',q);
  if (status) params.set('status',status);
  return params.size ? '/?'+esc(params.toString())+'#commercials' : '/#commercials';
}

function cassette() {
  return `<div class="tape-art" aria-hidden="true"><div class="cassette">
    <div class="cassette-label"><div class="spools"><i></i><b></b><i></i></div></div>
    <div class="cassette-foot"></div></div></div>`;
}
function row(s) {
  return `<li class="library-row"><span class="track-icon track-${s.state}" aria-hidden="true">♪</span>
    <div class="track"><a class="spot-title" href="/spots/${s.id}">${esc(s.title)}</a>
      <small>${s.client ? `<a href="/clients/${s.client}">${esc(s.advertiser)}</a>` : 'Spec spot'}${s.edition?' · Version '+s.edition:''}</small>
      ${s.take ? `<details class="audition"><summary>Listen</summary><audio controls preload="none" src="/spots/${s.id}/audio"></audio></details>` : ''}</div>
    <span class="state state-${s.state}">${states[s.state]}</span></li>`;
}
function library(station,rows,q,status) {
  const last = rows[0];
  const search = q.toLowerCase();
  const found = rows.filter(s => (s.title+' '+(s.advertiser || 'Spec spot')).toLowerCase().includes(search));
  const count = key => key ? found.filter(s => s.state===key).length : found.length;
  const matches = found.filter(s => !status || s.state===status);
  return page('Spot library', `<div class="library-top">
      <div><p class="overline">${esc(station.name)}</p><h1>Spot library</h1></div>
      ${station.expired ? '' : '<a class="button" href="/spots/new"><span aria-hidden="true">＋</span> New spot</a>'}</div>
    ${q || status || (station.expired && !last) ? '' : `<section class="deck"><div class="deck-copy">
      <p class="overline">${last ? 'Last worked on' : 'Your first spot'}</p>
      <h2>${last ? esc(last.title) : 'Start with a brief.'}</h2>
      <p>${last ? esc(last.advertiser || 'Spec spot')+' · '+states[last.state]+(last.edition?' · Version '+last.edition:'') : 'Choose a client or make a spec spot for your next pitch.'}</p>
      <a class="button light" href="${last?'/spots/'+last.id:'/spots/new'}">${last?'Open commercial':'Create a commercial'}</a>
    </div>${cassette()}</section>`}
    <section id="commercials" class="library-panel"><div class="section-heading"><h2>Commercials</h2><span class="counter">${rows.length}</span></div>
    <form class="library-search" method="get" action="/#commercials" role="search">
      <label>Search commercials<input name="q" type="search" maxlength="160" value="${esc(q)}" placeholder="Spot or client name"></label>
      <label>Status<select aria-label="Status" name="status"><option value="">All statuses</option>${Object.entries(states).map(([k,v])=>`<option value="${k}"${status===k?' selected':''}>${v}</option>`).join('')}</select></label>
      <button>Find</button></form>
    <div class="filters">${[['','All spots'],['changes','Changes requested'],['review','In review'],['approved','Approved']].map(([k,label])=>
      `<a href="${queryLink(q,k)}"${status===k?' aria-current="true"':''}>${label} <b>${count(k)}</b></a>`).join('')}</div>
    ${matches.length ? `<ul class="record-list">${matches.map(row).join('')}</ul>`
      : rows.length ? '<p>No commercials match these filters. <a href="/#commercials">Clear filters</a></p>'
      : station.expired ? '<p>No saved commercials.</p>' : '<p>Your saved commercials will appear here.</p>'}</section>`,station,{library:true});
}
