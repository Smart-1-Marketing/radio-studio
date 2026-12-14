import { token, transaction } from './db.js';

export function initBilling(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_customers (
      station INTEGER PRIMARY KEY REFERENCES stations(id), nonce TEXT NOT NULL UNIQUE,
      live INTEGER NOT NULL CHECK(live IN (0,1)), customer TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS billing_orders (
      id TEXT PRIMARY KEY, station INTEGER NOT NULL REFERENCES billing_customers(station),
      kind TEXT NOT NULL CHECK(kind IN ('subscription','writing','render')),
      price TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
      created INTEGER NOT NULL, session TEXT UNIQUE, subscription TEXT UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('open','pending','paid','expired','failed'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_checkout ON billing_orders(station,kind)
      WHERE state IN ('open','pending');
    CREATE INDEX IF NOT EXISTS billing_history ON billing_orders(station,created);
    CREATE TABLE IF NOT EXISTS billing_subscriptions (
      station INTEGER PRIMARY KEY REFERENCES billing_customers(station),
      subscription TEXT NOT NULL UNIQUE REFERENCES billing_orders(subscription),
      status TEXT NOT NULL, periodEnd INTEGER NOT NULL, cancelAtEnd INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS billing_receipts (
      event TEXT PRIMARY KEY, received INTEGER NOT NULL
    );
  `);
}

export function suiteLink(db,id) {
  return db.prepare('SELECT * FROM suite_links WHERE station=?').get(id);
}

export function subscriptionFor(db,station) {
  return db.prepare('SELECT * FROM billing_subscriptions WHERE station=?').get(station) ??
    db.prepare(`SELECT o.station,o.subscription,o.status,o.periodEnd,o.cancelAtEnd FROM suite_orders o
      JOIN suite_links l ON l.association=o.association WHERE o.station=? AND o.subscription IS NOT NULL
      ORDER BY o.created DESC LIMIT 1`).get(station) ?? null;
}
export function isPaid(subscription,now=Date.now()) {
  return ['active','processing'].includes(subscription?.status) && subscription.periodEnd>now;
}
export function canSubscribe(ends,subscription) {
  return ends!==null && (!subscription || ['canceled','incomplete_expired'].includes(subscription.status));
}
export function openOrder(db,station,kind) {
  return db.prepare(`SELECT * FROM billing_orders WHERE station=? AND kind=? AND state IN ('open','pending')`).get(station,kind);
}
export function billingCustomer(db,station) {
  return db.prepare('SELECT * FROM billing_customers WHERE station=?').get(station);
}
export function checkMode(db,live) {
  // Test purchases must never provision a live installation. Use separate disks.
  if (db.prepare('SELECT 1 FROM billing_customers WHERE live!=?').get(Number(live)))
    throw new Error('Use a separate workspace database for Stripe test and live modes.');
}

// Keep the request keys across timeouts and restarts. Retry the very same
// customer and checkout creation until Stripe has returned their IDs.
export function reserveOrder(db,station,kind,billing) {
  return transaction(db,() => {
    checkMode(db,billing.live);
    const previous = openOrder(db,station,kind);
    if (previous) return previous;
    db.prepare('INSERT OR IGNORE INTO billing_customers(station,nonce,live) VALUES (?,?,?)')
      .run(station,token(),Number(billing.live));
    const {id,amount} = billing.prices[kind];
    return db.prepare(`INSERT INTO billing_orders(id,station,kind,price,amount,created,state)
      VALUES (?,?,?,?,?,?,'open') RETURNING *`).get(token(),station,kind,id,amount,Date.now());
  });
}

export function attachSession(db,order,id) {
  return db.prepare(`UPDATE billing_orders SET session=? WHERE id=? AND state='open'
    AND (session IS NULL OR session=?)`).run(id,order.id,id).changes;
}
