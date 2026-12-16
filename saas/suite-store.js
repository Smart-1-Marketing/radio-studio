import { digest, token, transaction } from './db.js';
import { billingCustomer, canSubscribe, subscriptionFor, suiteLink } from './billing-store.js';
import { grantCredits, isExpired, trialEnds, usageSnapshot } from './plans.js';

const minute = 60_000;
const terminal = new Set(['canceled','incomplete_expired']);
const statuses = new Set([...terminal,'active','incomplete','paused','pending','past_due','trialing',
  'scheduled','suspended','unpaid','approved','approval_pending','awaiting_payment']);
const plans = {subscription:'monthly',writing:'writing',render:'render'};
export const hex = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const reference = value => typeof value==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);

export function fail(status,message) { throw Object.assign(new Error(message),{status}); }

export function initSuite(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS suite_codes(
      station INTEGER PRIMARY KEY REFERENCES stations(id), hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS suite_links(
      station INTEGER PRIMARY KEY REFERENCES stations(id), association TEXT NOT NULL UNIQUE, publicKey TEXT NOT NULL,
      location TEXT NOT NULL, contact TEXT NOT NULL, email TEXT NOT NULL, offers TEXT NOT NULL,
      syncedAt INTEGER NOT NULL, lastRead INTEGER NOT NULL, nonce TEXT, requested TEXT, readAt INTEGER, UNIQUE(location,contact)
    );
    CREATE TABLE IF NOT EXISTS edison_capabilities(
      station INTEGER PRIMARY KEY REFERENCES suite_links(station) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS suite_orders(
      id TEXT PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id), association TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('subscription','writing','render')),
      revision TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0), created INTEGER NOT NULL,
      until INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','paid','expired')),
      subscription TEXT UNIQUE, status TEXT, periodEnd INTEGER, cancelAtEnd INTEGER, checked INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS suite_pending ON suite_orders(station,kind) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS suite_history ON suite_orders(station,created);
    CREATE TABLE IF NOT EXISTS suite_receipts(
      receipt TEXT PRIMARY KEY, purchase TEXT NOT NULL REFERENCES suite_orders(id), periodEnd INTEGER NOT NULL
    );
  `);
}

export { suiteLink };

function checkBilling(db,id) {
  if (billingCustomer(db,id) ||
      db.prepare('SELECT 1 FROM plan_requests WHERE station=? AND approved IS NULL').get(id))
    fail(409,'Resolve outstanding requests or an existing billing connection first.');
}

export function createPairing(db,id,repair=false) {
  return transaction(db,()=>{
    checkBilling(db,id);
    if (Boolean(suiteLink(db,id))!==repair) fail(409,'Refresh Studio admin before pairing.');
    const code = token();
    db.prepare('INSERT OR REPLACE INTO suite_codes VALUES(?,?,?)').run(id,digest(code),Date.now()+10*minute);
    return code;
  });
}

export function disconnectSuite(db,id) {
  transaction(db,()=>{
    if (db.prepare(`SELECT 1 FROM suite_orders WHERE station=? AND
        (state='pending' OR (subscription IS NOT NULL AND status NOT IN ('canceled','incomplete_expired')))`).get(id))
      fail(409,'Resolve all open checkouts and subscriptions in Smart 1 Suite before disconnecting.');
    db.prepare('DELETE FROM suite_codes WHERE station=?').run(id);
    if (!db.prepare('DELETE FROM suite_links WHERE station=?').run(id).changes)
      fail(409,'This workspace is already disconnected.');
  });
}

function validatedOffers(offers) {
  if (!Array.isArray(offers) || offers.length>3 || new Set(offers.map(o=>o?.kind)).size!==offers.length)
    fail(400,'Invalid offers.');
  return JSON.stringify(offers.map(o=>{
    if (!o || !Object.hasOwn(plans,o.kind) || typeof o.kind!=='string' || typeof o.revision!=='string' ||
        !new RegExp('^radio-studio-'+plans[o.kind]+'(?:-v[0-9]+)?$').test(o.revision) || o.revision.length>80 ||
        !Number.isSafeInteger(o.amount) || o.amount<=0 || o.amount>100000000 ||
        typeof o.checkout!=='string' || !/^[a-zA-Z0-9_.-]{1,512}$/.test(o.checkout))
      fail(400,'Invalid price.');
    return {kind:o.kind,revision:o.revision,amount:o.amount,checkout:o.checkout};
  }));
}

export function offersFor(link) {
  return link.syncedAt>Date.now()-12*minute ? JSON.parse(link.offers) : [];
}

export function startCheckout(db,station,body,{writing,render}) {
  return transaction(db,()=>{
    const {kind,revision,amount} = body || {};
    const link = suiteLink(db,station.id);
    const offer = link && offersFor(link).find(o=>o.kind===kind && o.revision===revision && String(o.amount)===amount);
    if (!offer) fail(409,'This offer has changed or is unavailable. Reload Billing.');
    if (kind==='subscription') {
      if (!canSubscribe(trialEnds(db,station.id),subscriptionFor(db,station.id)))
        fail(409,'Review your existing plan first.');
    } else {
      if (isExpired(db,station.id)) fail(403,'Activate your plan before buying credits.');
      if (!(kind==='writing'?writing:render)) fail(503,'This AI provider is unavailable.');
    }
    const now = Date.now();
    const current = db.prepare("SELECT * FROM suite_orders WHERE station=? AND kind=? AND state='pending'").get(station.id,kind);
    if (current) {
      if (current.revision!==revision || current.amount!==offer.amount || now<current.created+minute || now+5*minute>=current.until)
        fail(409,'A payment check is pending. Please review Billing.');
    } else {
      db.prepare(`INSERT INTO suite_orders(id,station,association,kind,revision,amount,created,until,state)
        VALUES(?,?,?,?,?,?,?,?,'pending')`).run(token(),station.id,link.association,kind,revision,offer.amount,now,now+30*minute);
    }
    return {url:'https://smart1.agency/product-signup/'+revision+'?radio='+encodeURIComponent(offer.checkout),
      until:current?.until ?? now+30*minute};
  });
}

export function pair(db,data,now) {
  if (!hex(data.code) || !reference(data.location) || !reference(data.contact) || typeof data.email!=='string')
    fail(400,'Invalid connection.');
  const owner = db.prepare(`SELECT s.id,s.email FROM stations s JOIN suite_codes c ON c.station=s.id
    WHERE c.hash=? AND c.expires>? AND s.email=?`).get(digest(data.code),now,data.email);
  if (!owner) fail(403,'Invalid connection.');
  checkBilling(db,owner.id);
  const existing = suiteLink(db,owner.id);
  if (existing) {
    // A recovery code rotates trust for this exact account. It cannot
    // transfer paid access, pending orders or credits to a new customer.
    if (existing.location!==data.location || existing.contact!==data.contact ||
        existing.association===data.association || existing.email!==data.email)
      fail(409,'Reconnect the same Suite account.');
    db.prepare('UPDATE suite_orders SET association=?,checked=0 WHERE association=?')
      .run(data.association,existing.association);
    db.prepare('DELETE FROM suite_links WHERE station=?').run(owner.id);
  }
  if (db.prepare('SELECT 1 FROM suite_links WHERE (location=? AND contact=?) OR association=?')
    .get(data.location,data.contact,data.association)) fail(409,'Existing connection.');
  db.prepare('DELETE FROM suite_codes WHERE station=?').run(owner.id);
  db.prepare('INSERT INTO suite_links VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL,NULL)').run(owner.id,data.association,
    data.publicKey,data.location,data.contact,owner.email,validatedOffers(data.offers),now,0);
  return suiteLink(db,owner.id);
}

export function usage(db,station,now) {
  const {people,clients,spots,writing,render,trialEnds,subscription} = usageSnapshot(db,station,now);
  const status = subscription && !terminal.has(subscription.status) ? (subscription.status==='active' && subscription.periodEnd<=now ? 'Payment due' : subscription.status)
    : trialEnds===null ? 'Active' : trialEnds>now ? 'Trial' : 'Trial ended';
  const {name} = db.prepare('SELECT name FROM stations WHERE id=?').get(station);
  const {pending} = db.prepare("SELECT COUNT(*) AS pending FROM suite_orders WHERE station=? AND state='pending'").get(station);
  return {name,status,people,clients,spots,writing:writing.used,render:render.used,pending};
}

export function snapshot(db,link,data,now) {
  if (data.timestamp<=link.lastRead) fail(409,'Stale check.');
  const nonce = token();
  // A subscription that is already paid gets a periodic status check. Pull
  // pending orders and expiring or past-due plans on every scheduler tick.
  const orders = db.prepare(`SELECT id,kind,revision,amount,created,until,COALESCE(subscription,'') AS subscription
    FROM suite_orders WHERE association=? AND (state='pending' OR
      (subscription IS NOT NULL AND status NOT IN ('canceled','incomplete_expired')
      AND (status!='active' OR checked<=? OR periodEnd<=?)))`)
    .all(link.association,now-60*minute,now+5*minute);
  // A fresh catalog alone cannot claim that a pending payment was checked.
  db.prepare(`UPDATE suite_links SET offers=?,syncedAt=?,lastRead=?,nonce=?,requested=?,readAt=? WHERE station=?`)
    .run(validatedOffers(data.offers),orders.length?link.syncedAt:now,data.timestamp,
      orders.length?digest(nonce):null,JSON.stringify(orders.map(o=>o.id)),now,link.station);
  return {orders,nonce};
}

function settle(db,order,receipt,now) {
  const {id,kind,amount,revision} = order;
  const {subscription,transaction:ref,periodEnd,cancelAtEnd} = receipt;
  const status = receipt.status==='expired' ? 'canceled' : receipt.status;
  const monthly = kind==='subscription';
  const active = monthly && status==='active';
  if (id!==receipt.id || kind!==receipt.kind || amount!==receipt.amount || revision!==receipt.revision ||
      typeof cancelAtEnd!=='boolean' || (!monthly && (status!=='paid' || subscription!=='' || cancelAtEnd)) ||
      (monthly && (!statuses.has(status) || !reference(subscription) ||
        (order.subscription ? subscription!==order.subscription : !active))) ||
      (active ? !Number.isSafeInteger(periodEnd) || periodEnd<=now || periodEnd>now+32*86400000 : periodEnd!==0) ||
      (monthly && !active ? ref!=='' : !reference(ref))) fail(409,'Mismatched payment evidence.');
  if (ref) {
    const previous = db.prepare('SELECT * FROM suite_receipts WHERE receipt=?').get(ref);
    if (previous && (!monthly || previous.purchase!==id || previous.periodEnd!==periodEnd))
      fail(409,'Payment already applied.');
    if (!previous) db.prepare('INSERT INTO suite_receipts VALUES(?,?,?)').run(ref,id,periodEnd);
  }
  if (monthly && db.prepare('SELECT 1 FROM suite_orders WHERE subscription=? AND id<>?').get(subscription,id))
    fail(409,'Subscription already assigned.');
  db.prepare(`UPDATE suite_orders SET state='paid',subscription=?,status=?,periodEnd=?,cancelAtEnd=?,checked=?
    WHERE id=?`).run(subscription || null,status,periodEnd,Number(cancelAtEnd),now,id);
  if (!monthly) grantCredits(db,order.station,kind);
}

export function apply(db,link,{nonce,checked,payments},now) {
  const requested = JSON.parse(link.requested) || [];
  if (!hex(nonce) || link.nonce!==digest(nonce) || now-link.readAt>3*minute ||
      !Array.isArray(checked) || checked.length>3 || !checked.every(id=>hex(id) && requested.includes(id)) || new Set(checked).size!==checked.length ||
      !Array.isArray(payments) || payments.length>checked.length ||
      payments.some(r=>!checked.includes(r?.id)) || new Set(payments.map(r=>r.id)).size!==payments.length)
    fail(409,'Invalid payment check.');
  db.prepare('UPDATE suite_links SET nonce=NULL,requested=NULL,syncedAt=? WHERE station=?')
    .run(checked.length===requested.length?link.readAt:link.syncedAt,link.station);
  for (const id of checked) {
    const order = db.prepare('SELECT * FROM suite_orders WHERE association=? AND id=?').get(link.association,id);
    if (!order || order.created>link.readAt || (order.state!=='pending' && (!order.subscription || terminal.has(order.status))))
      fail(409,'Order is closed.');
    const receipt = payments.find(r=>r.id===id);
    if (receipt) settle(db,order,receipt,now);
    // Keep searching the original time window for late-arriving subscription
    // evidence before letting an owner start a second recurring payment.
    else if (order.state==='pending' && order.until+(order.kind==='subscription'?30*minute:0)<=link.readAt)
      db.prepare("UPDATE suite_orders SET state='expired' WHERE id=?").run(id);
  }
}
