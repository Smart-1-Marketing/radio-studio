import { rateLimit } from 'express-rate-limit';
import { sendCollectionZip } from './approval-export.js';
import { trackDelivery } from './launch-metrics.js';
import { token, transaction } from './db.js';
import { publicBrand } from './branding.js';
import { reviewPage, qrLink, shareDraft } from './handoff.js';
import { page, esc } from './views.js';
import { icon } from './icons.js';

const week = 7 * 86400000;
const local = ms=>`<time data-local datetime="${new Date(ms).toISOString()}">${new Date(ms).toUTCString()}</time>`;
const numeric = s => typeof s==='string' && /^[1-9]\d{0,14}$/.test(s);
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
const closed = 'This review link is closed. Ask the studio for a new link.';

const boardScope = ` FROM approval_boards b JOIN approval_items i ON i.board=b.id
    JOIN takes t ON t.id=i.take
    JOIN spots s ON s.id=t.spot AND s.version=t.version AND s.station=b.station AND s.client=b.client
    LEFT JOIN spot_versions v ON v.spot=s.id
    WHERE b.token=? AND b.expires>?`;

// The ZIP and individual listeners use the same client, station and version
// checks. Snapshot only IDs at the start. Revalidate before reading each BLOB.
function collectionExport(db,producer) {
  const owned=db.prepare('SELECT token FROM approval_boards WHERE id=? AND station=?');
  const list=db.prepare('SELECT b.id AS board,i.id AS item,t.id AS take,t.decision,length(t.audio) AS bytes'+boardScope+' ORDER BY i.id LIMIT 11');
  const documents=producer?`,s.script,
    (SELECT reviewer FROM review_signoffs WHERE take=t.id) AS reviewer,
    (SELECT decided FROM review_signoffs WHERE take=t.id) AS decided`:'';
  const file=db.prepare(`SELECT t.mime,t.audio,s.title,s.target,coalesce(v.edition,1) AS edition${documents}
    ${boardScope} AND i.id=? AND t.id=? AND t.decision='approved'`);
  const session=db.prepare('SELECT 1 FROM sessions WHERE hash=? AND station=? AND expires>?');
  function select(req,res,next) {
    const key=producer?(numeric(req.params.board) && owned.get(req.params.board,req.station.id)?.token):req.params.key;
    const rows=key && list.all(key,Date.now());
    if (!rows?.length) fail(404,closed);
    const items=rows.map((row,i)=>({...row,number:i+1})).filter(r=>r.decision==='approved');
    if (!items.length) fail(403,'Approve a recording before downloading the collection.');
    if (rows.length>10 || items.some(i=>!i.bytes || i.bytes>12*1024*1024))
      fail(409,'This collection cannot be packaged. Download each recording individually.');
    res.locals.collection={key,items};
    next();
  }
  const limit=rateLimit({windowMs:60000,limit:12,standardHeaders:'draft-7',legacyHeaders:false,
    keyGenerator:(req,res)=>String(res.locals.collection.items[0].board),
    message:'Several downloads were requested. Try again in a minute or download each spot individually.'});
  return [select,limit,(req,res)=>{
    const {key,items}=res.locals.collection;
    if (!producer) trackDelivery(db,req,res,items.map(item=>item.take));
    sendCollectionZip(req,res,items,({item,take})=>{
      if (producer && !session.get(req.sessionHash,req.station.id,Date.now())) return;
      return file.get(key,Date.now(),item,take);
    },producer);
  }];
}

// A board grants access to an exact set of takes, never to a client folder.
// Separate credentials let producers close a collection without invalidating
// the individual links in other messages, and vice versa.
export function publicApprovals(app,db,{sendAudio,decideReview}) {
  db.exec(`CREATE TABLE IF NOT EXISTS approval_boards(
    id INTEGER PRIMARY KEY AUTOINCREMENT, station INTEGER NOT NULL, client INTEGER NOT NULL,
    token TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL,
    FOREIGN KEY(station,client) REFERENCES clients(station,id));
    CREATE INDEX IF NOT EXISTS board_owner ON approval_boards(station,client,expires);
    CREATE TABLE IF NOT EXISTS approval_items(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board INTEGER NOT NULL REFERENCES approval_boards(id) ON DELETE CASCADE,
      take TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE, UNIQUE(board,take));
    CREATE INDEX IF NOT EXISTS board_take ON approval_items(take);
    CREATE TRIGGER IF NOT EXISTS board_restart AFTER UPDATE OF decision ON takes
      WHEN OLD.decision='changes' AND NEW.decision IS NULL
      BEGIN DELETE FROM approval_items WHERE take=OLD.id; END;
    CREATE VIEW IF NOT EXISTS take_status AS
      SELECT t.spot,t.id,t.version,t.decision,t.note,
        CASE WHEN t.review IS NOT NULL OR a.until IS NOT NULL THEN 1 END AS review,
        max(coalesce(t.expires,0),coalesce(a.until,0)) AS expires
      FROM takes t LEFT JOIN (
        SELECT i.take,max(b.expires) AS until FROM approval_items i
        JOIN approval_boards b ON b.id=i.board GROUP BY i.take
      ) a ON a.take=t.id;`);
  const fields = 'i.id AS item,b.station,b.expires,s.title,s.target,t.decision,coalesce(v.edition,1) AS edition';
  const list = db.prepare('SELECT '+fields+boardScope+' ORDER BY i.id');
  const detail = db.prepare(`SELECT ${fields},t.id,t.mime,t.note,s.script,
    (SELECT name FROM stations WHERE id=b.station) AS studio${boardScope} AND i.id=?`);
  const recording = db.prepare('SELECT '+fields+',t.id,t.mime,t.audio'+boardScope+' AND i.id=?');
  const route = '/listen/:key';
  app.use(route,(req,res,next)=>{
    res.set({'X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'same-origin'});
    if (!/^[0-9a-f]{64}$/.test(req.params.key)) fail(404,closed);
    next();
  });
  function item(req,query=detail) {
    const {key,item} = req.params;
    const row = numeric(item) && query.get(key,Date.now(),item);
    if (!row) fail(404,closed);
    return row;
  }
  app.get(route,(req,res)=>{
    const rows=list.all(req.params.key,Date.now());
    if (!rows.length) fail(404,closed);
    res.send(listeningRoom(db,rows,'/listen/'+encodeURIComponent(req.params.key)));
  });
  app.get(route+'/approved.zip',collectionExport(db,false));
  app.get(route+'/:item',(req,res)=>{
    const row=item(req);
    const root='/listen/'+encodeURIComponent(req.params.key);
    const back=`<a class="ap-back" href="${root}">${icon('back')} All commercials</a>`;
    const next=row.decision && list.all(req.params.key,Date.now()).find(r=>!r.decision);
    const onward=!row.decision?'':next?
      `<a class="ap-next" href="${root}/${next.item}">Review next spot · ${esc(next.title)} ${icon('arrow')}</a>`:
      `<a class="ap-next" href="${root}">${icon('circle')} All spots reviewed · View results</a>`;
    res.send(reviewPage(row,{brand:publicBrand(db,row.station),path:root+'/'+row.item,back,onward}));
  });
  for (const action of ['audio','download']) app.get(route+'/:item/'+action,(req,res)=>{
    const row=item(req,recording);
    if (action==='download' && row.decision!=='approved') fail(403,'Approve this recording to download it.');
    if (action==='download') trackDelivery(db,req,res,[row.id]);
    sendAudio(req,res,row,action==='download');
  });
  app.post(route+'/:item',(req,res)=>{
    decideReview(db,req.body,()=>item(req));
    res.redirect(303,'/listen/'+encodeURIComponent(req.params.key)+'/'+encodeURIComponent(req.params.item));
  });
}

export function activeBoards(db,take) {
  return db.prepare(`SELECT b.id,b.client FROM approval_items i JOIN approval_boards b ON b.id=i.board
    WHERE i.take=? AND b.expires>? ORDER BY b.id DESC`).all(take,Date.now());
}

export function registerApprovals(app,db,origin) {
  app.get('/approvals/:board/approved.zip',collectionExport(db,true));
  app.get('/approvals',(req,res)=>{
    const station=req.station.id, now=Date.now();
    const clients=db.prepare('SELECT id,name FROM clients WHERE station=? ORDER BY name COLLATE NOCASE').all(station);
    const client=clients.find(c=>String(c.id)===req.query.client);
    if (req.query.client && !client) fail(404,'Client unavailable.');
    const rows=db.prepare(`SELECT s.id,s.title,s.target,s.client,c.name,t.id AS take,t.decision,t.note,t.review,t.expires,
        coalesce(v.edition,1) AS edition,r.reviewer,r.decided
      FROM spots s JOIN take_status t ON t.spot=s.id AND t.version=s.version
      LEFT JOIN clients c ON c.id=s.client AND c.station=s.station
      LEFT JOIN spot_versions v ON v.spot=s.id LEFT JOIN review_signoffs r ON r.take=t.id
      LEFT JOIN spot_organization o ON o.spot=s.id LEFT JOIN spot_activity a ON a.spot=s.id
      WHERE s.station=? AND coalesce(o.archived,0)=0 AND (? IS NULL OR s.client=?)
      ORDER BY a.touched DESC,s.id DESC`).all(station,client?.id??null,client?.id??null);
    for (const r of rows) r.status=r.decision || (r.expires>now?'pending':r.review?'expired':'ready');
    const boards=db.prepare(`SELECT b.id,b.client,b.token,b.expires,c.name,group_concat(s.title,' · ') AS titles,
        count(i.id) AS count,count(t.decision) AS complete,sum(t.decision='approved') AS approved
      FROM approval_boards b JOIN clients c ON c.id=b.client AND c.station=b.station
      JOIN approval_items i ON i.board=b.id JOIN takes t ON t.id=i.take
      JOIN spots s ON s.id=t.spot AND s.version=t.version AND s.client=b.client AND s.station=b.station
      WHERE b.station=? AND b.expires>? AND (? IS NULL OR b.client=?) GROUP BY b.id ORDER BY b.id DESC`)
      .all(station,now,client?.id??null,client?.id??null);
    const selected=boards.find(b=>String(b.id)===req.query.board);
    if (selected) selected.contact=db.prepare('SELECT contact FROM client_profiles WHERE station=? AND client=?').get(station,selected.client)?.contact;
    res.send(dashboard(req.station,clients,client,rows,boards,selected,origin));
  });

  app.post('/approvals',(req,res)=>{
    const {client,take}=req.body||{};
    const ids=Array.isArray(take)?take:[take];
    if (!numeric(client) || ids.length<1 || ids.length>10 || new Set(ids).size!==ids.length ||
        ids.some(id=>typeof id!=='string' || !id || id.length>128))
      fail(400,'Select 1 to 10 different recordings for one client.');
    const board=transaction(db,()=>{
      const available=db.prepare(`SELECT 1 FROM takes t JOIN spots s ON s.id=t.spot AND s.version=t.version
        LEFT JOIN spot_organization o ON o.spot=s.id WHERE t.id=? AND s.station=? AND s.client=?
        AND coalesce(o.archived,0)=0 AND (t.decision IS NULL OR t.decision='approved')`);
      if (ids.some(id=>!available.get(id,req.station.id,client)))
        fail(409,'A recording is no longer available for this client. Refresh Approvals and select again.');
      const now=Date.now();
      db.prepare('DELETE FROM approval_boards WHERE station=? AND expires<=?').run(req.station.id,now);
      const result=db.prepare('INSERT INTO approval_boards(station,client,token,expires) VALUES(?,?,?,?)')
        .run(req.station.id,client,token(),now+week);
      const add=db.prepare('INSERT INTO approval_items(board,take) VALUES(?,?)');
      for (const id of ids) add.run(result.lastInsertRowid,id);
      return result.lastInsertRowid;
    });
    res.redirect(303,'/approvals?client='+client+'&board='+board);
  });

  app.post('/approvals/:board/revoke',(req,res)=>{
    const row=numeric(req.params.board) && db.prepare('DELETE FROM approval_boards WHERE id=? AND station=? RETURNING client')
      .get(req.params.board,req.station.id);
    if (!row) fail(404,'This review link is closed.');
    res.redirect(303,'/approvals?client='+row.client);
  });
}

const labels={ready:'Ready to send', pending:'In review', changes:'Changes requested', approved:'Approved', expired:'Link expired'};
const badge=status=>`<span class="ap-badge ap-${status}">${labels[status]}</span>`;
const info=row=>`Version ${row.edition} · ${row.target} sec`;
const spotCount=n=>n===1?'1 spot':n+' spots';

function listeningRoom(db,rows,root) {
  const left=rows.filter(r=>!r.decision).length;
  const approved=rows.filter(r=>r.decision==='approved').length;
  return page('Your commercials',`<div class="ap-guest">
    <div class="ap-intro">
      <p class="eyebrow">Private review</p>
      <h1>Your commercials</h1>
      <p>${left?'Listen to each spot, then approve it or request changes.':'Thanks for reviewing. Your decisions have been sent to the studio.'}</p>
      <div class="ap-progress">${rows.map(r=>`<i class="${r.decision?'done':''}"></i>`).join('')}</div>
      <div class="ap-between"><strong>${rows.length-left} of ${rows.length} reviewed</strong>
        ${approved?`<a class="button light ap-zip" href="${root}/approved.zip" download>${icon('download',17)} Download approved audio (${approved}) · ZIP</a>`:''}
      </div>
    </div>
    <ol class="ap-list">${rows.map((r,i)=>`<li class="ap-item">
      <span class="ap-number">${String(i+1).padStart(2,'0')}</span>
      <div class="ap-title"><h2><a href="${root}/${r.item}">${esc(r.title)}</a></h2><small>${info(r)}</small></div>
      ${r.decision?badge(r.decision):''}
      <a class="button ${r.decision?'quiet':'light'}" href="${root}/${r.item}">${icon('play',16)} ${r.decision?'Review':'Listen & review'}</a>
      ${r.decision==='approved'?`<a class="ap-download" aria-label="Download ${esc(r.title)}" download href="${root}/${r.item}/download">${icon('download')} Download</a>`:''}
    </li>`).join('')}</ol>
    <p class="review-expiry">${icon('clock',16)} This link expires ${local(rows[0].expires)}.</p>
    </div>`,null,{library:true,brand:publicBrand(db,rows[0].station)});
}

function manageBoard(b,origin,expired) {
  const url=origin+'/listen/'+b.token;
  return `<section class="ap-shared" id="collection">
    <div class="ap-between"><h2>${icon('circle',23)} Private link for ${esc(b.name)}</h2>
      <a class="ap-back" href="/approvals?client=${b.client}">Back to list</a></div>
    <p>${esc(b.titles)}</p>
    <label>${spotCount(b.count)} · Expires ${local(b.expires)}
      <input id="review-link" readonly value="${esc(url)}"></label>
    <div class="share-actions"><button type="button" id="copy-link">${icon('copy',16)} Copy link</button>
      <a class="button quiet" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open client view</a>
      ${expired?'':shareDraft(url,b.name,'board',b.contact)}</div>
    <p id="copy-status" role="status"></p>
    ${b.approved?`<div class="ap-delivery ap-between">
      <div><strong>${b.approved} of ${b.count} approved</strong><small>Audio, scripts and approval records for your team</small></div>
      <a class="button ap-zip" href="/approvals/${b.id}/approved.zip" download>${icon('download',17)} Download delivery ZIP</a>
    </div>`:''}
    ${qrLink(url,'Collection link')}
    <details><summary>Close this link</summary>
      <p>Anyone with this link will lose access. Decisions and separate links stay in place.</p>
      <form method="post" action="/approvals/${b.id}/revoke"><button>Close this link now</button></form>
    </details>
    <script defer src="/editor-tools.js"></script>
  </section>`;
}

function dashboard(station,clients,client,rows,boards,selected,origin) {
  const share=client && !station.expired && rows.some(r=>r.status!=='changes');
  const links=boards.length?`<details class="ap-links"><summary>${icon('send',17)} Manage collection links (${boards.length})</summary>
    <ul>${boards.map(b=>`<li><a href="/approvals?client=${b.client}&amp;board=${b.id}"><b>${esc(b.name)}</b> · ${esc(b.titles)}
      <small>${b.complete} of ${b.count} reviewed · Expires ${local(b.expires)}</small></a></li>`).join('')}</ul></details>`:'';
  const chooser=`<form method="get" action="/approvals" class="ap-client">
    <label><span>Client</span><select name="client"><option value="">All clients</option>
      ${clients.map(c=>`<option value="${c.id}"${client?.id===c.id?' selected':''}>${esc(c.name)}</option>`).join('')}
    </select></label><button class="quiet">Show</button></form>`;
  const filters=[['all','All'],['changes','Changes'],['pending','In review'],['ready','Ready'],['approved','Approved'],['expired','Expired']];
  const toolbar=`<div class="ap-filters" hidden>
      <div role="group" aria-label="Filter approvals">${filters.map(([id,name])=>{
        const n=id==='all'?rows.length:rows.filter(r=>r.status===id).length;
        return n?`<button type="button" data-filter="${id}" aria-pressed="${id==='all'}">${name} <span>${n}</span></button>`:'';
      }).join('')}</div>
      <label class="ap-search">${icon('search',17)}<input type="search" aria-label="Search recordings" placeholder="Find a spot or client"></label>
    </div>`;
  const line=r=>{
    const choose=share && r.status!=='changes';
    const href='/spots/'+r.id+'#client-review';
    const action={approved:'Get files',pending:'Manage',changes:'See feedback',ready:'Share',expired:'Renew'}[r.status];
    return `<li class="ap-item" data-status="${r.status}">
      ${choose?`<label class="ap-check"><input aria-label="Select ${esc(r.title)}, version ${r.edition}" type="checkbox" name="take" value="${esc(r.take)}"></label>`:''}
      <div class="ap-title">
        <h2><a href="${href}">${esc(r.title)}</a></h2>
        <small>${client?'':r.client?`<a href="/approvals?client=${r.client}">${esc(r.name)}</a> · `:'Spec spot · '}${info(r)}</small>
        ${r.note?`<p class="ap-note">${icon('message',15)} ${esc(r.note)}</p>`:''}
      </div>
      <div class="ap-result">${badge(r.status)}
        ${r.decided?`<small>${r.reviewer?esc(r.reviewer)+' · ':''}${local(r.decided)}</small>`:r.status==='pending'?`<small>Until ${local(r.expires)}</small>`:''}
      </div>
      <a class="ap-action" href="${href}">${station.expired && r.status!=='approved'?'View':action} ${icon('arrow',16)}</a>
    </li>`;
  };
  const table=`<ol class="ap-list">${rows.map(line).join('')}</ol>
    <p class="ap-none" hidden role="status">No matching spots. Try a different filter or search.</p>`;
  const start=client?'/start?client='+client.id:'/start';
  return page('Approvals',`<div class="ap-dash">
    <div class="ap-heading"><div><p class="eyebrow">Client review</p><h1>Approvals</h1>
      <p>${share?'Select spots to send together, or open one to manage it.':!client && !station.expired?'Choose a client to share several spots in one link.':'Track decisions and download approved spots.'}</p></div>
      ${chooser}</div>
    ${selected?manageBoard(selected,origin,station.expired):''}
    ${links}
    ${rows.length?toolbar+(share?`<form class="ap-batch" method="post" action="/approvals">
      <input type="hidden" name="client" value="${client.id}">
      <div class="ap-send"><div><strong role="status">Select up to 10 spots</strong>
        <small>Anyone with the link can review and download approved audio for 7 days.</small></div>
        <button class="button light">${icon('send',17)} Create private link</button></div>
      ${table}</form>`:table):`<section class="ap-empty">${icon('mic',32)}<h2>No recordings here yet</h2>
        <p>Save a recording to review it here.${client?' You can also assign a spec spot to this client.':''}</p>
        <a href="/">Spot library</a>${station.expired?'':`<a class="button light" href="${start}">Start a spot ${icon('arrow')}</a>`}</section>`}
    <script defer src="/approvals-tools.js"></script></div>`,station,{library:true});
}
