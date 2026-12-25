import { page, esc } from './views.js';
import { icon } from './icons.js';

const actions={
  approved:['circle','Approved','Download files'],
  changes:['message','Changes requested','Read feedback'],
  voice:['mic','Recording received','Listen to take']
};

export function registerUpdates(app,db) {
  // Only store pointers to actual receipts. Removal of a take or withdrawal of
  // a change request also removes the associated event. No client text copied.
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_updates(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      take TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('approved','changes','voice')),
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_updates_take ON studio_updates(take);
    CREATE TABLE IF NOT EXISTS studio_seen(
      station INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      person INTEGER NOT NULL, through_id INTEGER NOT NULL,
      PRIMARY KEY(station,person)
    );
    CREATE TRIGGER IF NOT EXISTS remove_member_seen AFTER DELETE ON members
      BEGIN DELETE FROM studio_seen WHERE station=OLD.station AND person=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS notify_studio_review AFTER INSERT ON review_signoffs
      BEGIN
        INSERT INTO studio_updates(take,kind,created)
        SELECT NEW.take,t.decision,NEW.decided FROM takes t WHERE t.id=NEW.take AND t.decision IS NOT NULL;
      END;
    CREATE TRIGGER IF NOT EXISTS clear_studio_review AFTER DELETE ON review_signoffs
      BEGIN DELETE FROM studio_updates WHERE take=OLD.take AND kind!='voice'; END;
    CREATE TRIGGER IF NOT EXISTS notify_studio_snap AFTER INSERT ON snap_receipts
      BEGIN INSERT INTO studio_updates(take,kind,created) VALUES(NEW.take,'voice',NEW.received); END;
    CREATE TRIGGER IF NOT EXISTS clear_studio_snap AFTER DELETE ON snap_receipts
      BEGIN DELETE FROM studio_updates WHERE take=OLD.take AND kind='voice'; END;
  `);
  const joins = ` FROM studio_updates u JOIN takes t ON t.id=u.take
    JOIN spots s ON s.id=t.spot AND s.version=t.version`;
  const count = db.prepare(`SELECT COUNT(*) n,COALESCE(MAX(u.id),0) latest ${joins}
    WHERE s.station=:station AND u.id>COALESCE(
      (SELECT through_id FROM studio_seen WHERE station=:station AND person=:person),0)`);
  const list = db.prepare(`SELECT u.id,u.kind,u.created,s.id AS spot,s.title,c.name AS client,
    COALESCE(v.edition,1) AS edition,COALESCE(o.archived,0) AS archived,
    u.id>COALESCE(m.through_id,0) AS fresh ${joins}
    LEFT JOIN studio_seen m ON m.station=s.station AND m.person=?
    LEFT JOIN clients c ON s.client=c.id AND c.station=s.station
    LEFT JOIN spot_versions v ON v.spot=s.id
    LEFT JOIN spot_organization o ON o.spot=s.id
    WHERE s.station=? AND u.id<? ORDER BY u.id DESC LIMIT 31`);
  const read = db.prepare(`INSERT INTO studio_seen(station,person,through_id)
    SELECT s.station,?,u.id ${joins} WHERE s.station=? AND u.id=?
    ON CONFLICT(station,person) DO UPDATE SET through_id=MAX(through_id,excluded.through_id)`);
  const person=station=>station.memberId ?? 0;
  app.use((req,res,next)=>{
    // Never attach identity, text or URLs to the background count.
    if (req.method!=='GET' || /\.(?:js|css|txt)$|\/(?:audio|package)$/.test(req.path)) return next();
    const summary=count.get({station:req.station.id,person:person(req.station)});
    req.station.updates=summary.n;
    req.station.latest=summary.latest;
    next();
  });
  app.get('/updates/count',(req,res)=>res.json({unread:req.station.updates}));
  app.get('/updates',(req,res)=>{
    const before=Number(req.query.before);
    const cursor=Number.isSafeInteger(before) && before>0 ? before : Number.MAX_SAFE_INTEGER;
    const rows=list.all(person(req.station),req.station.id,cursor);
    res.send(inbox(req.station,rows,cursor<Number.MAX_SAFE_INTEGER));
  });
  app.post('/updates/read',(req,res)=>{
    const through=req.body?.through;
    // Never consume an event that arrived after this page was rendered.
    if (typeof through!=='string' || !/^[1-9]\d*$/.test(through) || !Number.isSafeInteger(Number(through)))
      return res.sendStatus(400);
    if (!read.run(person(req.station),req.station.id,Number(through)).changes)
      return res.status(409).send(page('Updates changed','<a href="/updates">Check the latest updates</a>',req.station));
    res.redirect(303,'/updates');
  });
}

function inbox(station,rows,older) {
  const updates=rows.slice(0,30);
  const item = event=>{
    const [glyph,headline,action]=actions[event.kind];
    return `<li><a class="update-item${event.fresh?' unread':''}" href="/spots/${event.spot}#${event.kind==='voice'?'recording':'client-review'}">
      <span class="update-icon state-${event.kind}">${icon(glyph,22)}</span>
      <div><strong>${headline}${event.fresh?'<span class="fresh">New</span>':''}</strong>
        <p>${esc(event.title)}</p>
        <small>${esc(event.client || 'Spec spot')} · Version ${event.edition}${event.archived?' · Archived':''} · <time data-local datetime="${new Date(event.created).toISOString()}">${new Date(event.created).toUTCString()}</time></small>
      </div><span class="update-action">${action} ${icon('arrow',17)}</span>
    </a></li>`;
  };
  return page('Updates',`<div class="inbox">
    <div class="inbox-head"><p>${station.updates?station.updates+' unread':'You’re caught up.'}</p>
      ${station.updates&&!older?`<form method="post" action="/updates/read">
        <input name="through" type="hidden" value="${station.latest}">
        <button class="quiet">Mark all as read</button></form>`:''}</div>
    ${updates.length?`<ul>${updates.map(item).join('')}</ul>`:
      '<section class="empty-updates"><h2>Stay in the loop</h2><p>New approvals, requests for changes and Smart 1 Snap recordings will appear here.</p><a href="/">Go to the spot library</a></section>'}
    <div class="inbox-head">${older?'<a href="/updates">Latest updates</a>':''}
      ${rows.length>30?`<a href="/updates?before=${updates.at(-1).id}">Older updates →</a>`:''}</div>
    <small>Read status is yours. Your teammates have their own unread counts.</small></div>`,station);
}
