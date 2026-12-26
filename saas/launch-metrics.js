import { isPaid } from './billing-store.js';
import { audioLimit, dailyLimit } from './plans.js';

const day=86_400_000;
const utc=ms=>new Date(ms).toISOString().slice(0,10);
const enabled=new WeakSet();

// Keep only IDs and timestamps. Review links can be rotated or revoked, so
// their current expiry is not a reliable proxy for when a producer first shared.
export function initLaunch(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS launch_tracking(
      id INTEGER PRIMARY KEY CHECK(id=1), started INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO launch_tracking VALUES(1,unixepoch('subsec')*1000);
    CREATE TABLE IF NOT EXISTS launch_trials(
      station INTEGER PRIMARY KEY REFERENCES stations(id) ON DELETE CASCADE,
      started INTEGER NOT NULL, tracked INTEGER NOT NULL CHECK(tracked IN (0,1))
    );
    INSERT OR IGNORE INTO launch_trials(station,started,tracked)
      SELECT station,ends-${15*day},0 FROM trial_periods;
    CREATE TRIGGER IF NOT EXISTS launch_trial AFTER INSERT ON trial_periods BEGIN
      INSERT OR IGNORE INTO launch_trials VALUES(NEW.station,NEW.ends-${15*day},1);
    END;
    CREATE TABLE IF NOT EXISTS launch_links(
      spot INTEGER PRIMARY KEY REFERENCES spots(id) ON DELETE CASCADE, created INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS launch_link AFTER UPDATE OF review ON takes
      WHEN NEW.review IS NOT NULL BEGIN
      INSERT OR IGNORE INTO launch_links VALUES(NEW.spot,unixepoch('subsec')*1000);
    END;
    CREATE TRIGGER IF NOT EXISTS launch_link_on_insert AFTER INSERT ON takes
      WHEN NEW.review IS NOT NULL BEGIN
      INSERT OR IGNORE INTO launch_links VALUES(NEW.spot,unixepoch('subsec')*1000);
    END;
    CREATE TRIGGER IF NOT EXISTS launch_collection AFTER INSERT ON approval_items BEGIN
      INSERT OR IGNORE INTO launch_links SELECT spot,unixepoch('subsec')*1000 FROM takes WHERE id=NEW.take;
    END;
    CREATE TABLE IF NOT EXISTS launch_downloads(
      spot INTEGER PRIMARY KEY REFERENCES spots(id) ON DELETE CASCADE, downloaded INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS launch_rates(
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
      writing INTEGER NOT NULL CHECK(writing>=0), render INTEGER NOT NULL CHECK(render>=0)
    );
  `);
  enabled.add(db);
}

// Count each approved spot once across public links and bulk downloads. Wait
// until the server finishes the entire response. Never count playback,
// producer exports, headers, failed ZIP streams or partial downloads.
export function trackDelivery(db,req,res,takes) {
  if (!enabled.has(db) || req.method!=='GET') return;
  res.once('finish',()=>{
    if (res.statusCode!==200) return;
    try {
      const add=db.prepare(`INSERT OR IGNORE INTO launch_downloads(spot,downloaded)
        SELECT spot,? FROM takes WHERE id=? AND decision='approved'`);
      const now=Date.now();
      for (const id of takes) add.run(now,id);
    } catch {
      // Metrics must never interrupt a delivery or log a client URL.
      console.error('Unable to update the approved download count.');
    }
  });
}

// Costs are operator assumptions in millionths of a US dollar per attempt.
// No changes to account prices, usage allowances, or payment processing.
export function saveRates(db,body) {
  const rate=value=>typeof value==='string' && /^\d{1,4}(?:\.\d{1,6})?$/.test(value)
    ? Math.round(Number(value)*1_000_000) : null;
  const writing=rate(body?.writing),render=rate(body?.render);
  if (writing===null || render===null || typeof body?.version!=='string' || !/^\d{1,12}$/.test(body.version))
    throw Object.assign(new Error('Enter both costs in USD with up to six decimal places.'),{status:400});
  const version=Number(body.version);
  const saved=version===0
    ? db.prepare('INSERT OR IGNORE INTO launch_rates VALUES(1,1,?,?)').run(writing,render)
    : db.prepare('UPDATE launch_rates SET writing=?,render=?,version=version+1 WHERE id=1 AND version=?')
        .run(writing,render,version);
  if (!saved.changes) throw Object.assign(new Error('The cost assumptions changed. Reload the launch dashboard.'),{status:409});
}

function usage(db,days,now) {
  const daily=Array.from({length:days},(_,i)=>({day:utc(now-(days-i-1)*day),writing:0,render:0}));
  const lookup=new Map(daily.map(r=>[r.day,r]));
  const totals={writing:0,render:0};
  for (const kind of ['writing','render']) {
    const rows=db.prepare(`SELECT day,sum(count) AS total FROM ${kind}_usage
      WHERE day BETWEEN ? AND ? GROUP BY day`).all(daily[0].day,daily.at(-1).day);
    for (const row of rows) {
      if (!lookup.has(row.day)) continue;
      lookup.get(row.day)[kind]=row.total;
      totals[kind]+=row.total;
    }
  }
  const rates=db.prepare('SELECT version,writing,render FROM launch_rates WHERE id=1').get();
  const estimate=rates ? (totals.writing*rates.writing+totals.render*rates.render)/1_000_000 : null;
  return {...totals,daily,rates,estimate};
}

function sales(db) {
  // A subscription order can have many settlements. A repeat verification of
  // the same paid period must never inflate the amount. Packs count once each.
  const rows=db.prepare(`
    SELECT o.station,o.kind,o.amount,'suite' AS channel
      FROM (SELECT DISTINCT purchase,periodEnd FROM suite_receipts) r
      JOIN suite_orders o ON o.id=r.purchase WHERE o.state='paid'
    UNION ALL
    SELECT o.station,o.kind,o.amount,'stripe' FROM billing_orders o
      JOIN billing_customers c ON c.station=o.station WHERE o.state='paid' AND c.live=1`).all();
  const converted=new Set();
  const sources={suite:{subscription:0,credits:0},stripe:{subscription:0,credits:0}};
  for (const {station,kind,amount,channel} of rows) {
    if (kind==='subscription') converted.add(station);
    sources[channel][kind==='subscription'?'subscription':'credits']+=amount;
  }
  return {converted,sources,gross:rows.reduce((v,r)=>v+r.amount,0)};
}

function accounts(db,now) {
  return db.prepare(`
    WITH linked AS (
      SELECT station,min(l.created) firstLink FROM launch_links l JOIN spots s ON s.id=l.spot GROUP BY station
    ), plans AS (
      SELECT o.station,o.status,o.periodEnd,o.cancelAtEnd,
        row_number() OVER (PARTITION BY o.station ORDER BY o.created DESC) AS rn
        FROM suite_orders o JOIN suite_links l ON l.association=o.association AND l.station=o.station
        WHERE o.subscription IS NOT NULL
      UNION ALL
      SELECT b.station,b.status,b.periodEnd,b.cancelAtEnd,1 FROM billing_subscriptions b
        JOIN billing_customers c ON c.station=b.station WHERE c.live=1
    ), limits AS (
      SELECT u.station FROM (
        SELECT station,'writing' AS kind,count FROM writing_usage WHERE day=?
        UNION ALL SELECT station,'render',count FROM render_usage WHERE day=?
      ) u LEFT JOIN extra_credits e ON e.station=u.station AND e.kind=u.kind
      WHERE u.count>=? AND coalesce(e.balance,0)=0 GROUP BY u.station
    ), storage AS (
      SELECT station,sum(bytes) AS bytes FROM (
        SELECT s.station,length(t.audio) AS bytes FROM takes t JOIN spots s ON s.id=t.spot
        UNION ALL SELECT station,length(preview) FROM edison_voices WHERE preview IS NOT NULL
      ) GROUP BY station
    ), original_spots AS (
      SELECT s.station,count(*) AS originals FROM spots s LEFT JOIN spot_versions v ON v.spot=s.id
      WHERE v.spot IS NULL GROUP BY s.station
    )
    SELECT s.id,s.name,t.ends,h.started,h.tracked,f.firstLink,
      p.status,p.periodEnd,l.syncedAt,limits.station AS capped,storage.bytes,o.originals,
      (SELECT min(r.id) FROM plan_requests r WHERE r.station=s.id AND r.approved IS NULL) AS pending
    FROM stations s
      LEFT JOIN trial_periods t ON t.station=s.id
      LEFT JOIN launch_trials h ON h.station=s.id
      LEFT JOIN linked f ON f.station=s.id
      LEFT JOIN plans p ON p.station=s.id AND p.rn=1
      LEFT JOIN suite_links l ON l.station=s.id
      LEFT JOIN limits ON limits.station=s.id
      LEFT JOIN storage ON storage.station=s.id
      LEFT JOIN original_spots o ON o.station=s.id
    ORDER BY s.id`).all(utc(now),utc(now),dailyLimit);
}

function median(values) {
  if (!values.length) return null;
  values.sort((a,b)=>a-b);
  const middle=Math.floor(values.length/2);
  return values.length%2 ? values[middle] : (values[middle-1]+values[middle])/2;
}

export function launchMetrics(db,days=30,now=Date.now()) {
  if (![7,30,90].includes(days)) throw new Error('Invalid dashboard period.');
  const {converted,sources,gross}=sales(db);
  const workspaces=accounts(db,now);
  const totals={workspaces:workspaces.length,trials:0,active:0,expired:0,converted:0,paid:0,
    connected:0,stale:0,tracked:0,repeat:0,bytes:0};
  const delays=[],attention=[];
  for (const row of workspaces) {
    const paid=isPaid(row,now);
    const active=!paid && row.ends>now;
    const stale=row.syncedAt!==null && row.syncedAt<=now-12*60_000;
    if (paid) totals.paid++;
    if (active) totals.active++;
    if (!paid && row.ends!==null && row.ends<=now) totals.expired++;
    if (row.syncedAt!==null) totals.connected++;
    if (stale) totals.stale++;
    if (row.started!==null) {
      totals.trials++;
      if (converted.has(row.id)) totals.converted++;
    }
    if (row.tracked) {
      totals.tracked++;
      if (row.originals>=2) totals.repeat++;
      if (row.firstLink!==null && row.firstLink>=row.started) delays.push(row.firstLink-row.started);
    }
    totals.bytes+=row.bytes || 0;
    const issues=[];
    const flag=(priority,text)=>issues.push({priority,text});
    if (row.pending) flag(0,'Request awaiting review');
    if (stale) flag(1,'EDISON sync overdue');
    if (['past_due','unpaid','suspended','paused'].includes(row.status) ||
        (['active','processing'].includes(row.status) && !paid)) flag(2,'Check subscription payment');
    if (row.bytes>=audioLimit*.9) flag(3,'Audio storage at 90% or more');
    if (row.capped && (paid || active || row.ends===null)) flag(4,'Daily AI limit reached');
    if (active && row.ends<=now+3*day) {
      const left=Math.ceil((row.ends-now)/day);
      flag(5,'Trial ends in '+left+(left===1?' day':' days'));
    }
    if (active && row.tracked && row.started<=now-2*day && !row.firstLink)
      flag(6,'No review link after two days');
    if (issues.length) attention.push({id:row.id,name:row.name,priority:issues[0].priority,
      issues:issues.map(i=>i.text),href:row.pending?'/admin#pending-'+row.pending:'/admin#workspace-'+row.id});
  }
  attention.sort((a,b)=>a.priority-b.priority || a.id-b.id);
  const production=db.prepare(`SELECT count(*) AS spots,count(t.id) AS recordings,
    count(CASE WHEN t.decision='approved' THEN 1 END) AS approved,
    count(d.spot) AS downloads FROM spots s LEFT JOIN takes t ON t.spot=s.id
    LEFT JOIN launch_downloads d ON d.spot=s.id`).get();
  const tracking=db.prepare('SELECT started FROM launch_tracking WHERE id=1').get().started;
  return {now,days,tracking,totals,production,attention,sources,gross,usage:usage(db,days,now),
    activated:delays.length,median:median(delays),withinTen:delays.filter(t=>t<=600_000).length};
}
