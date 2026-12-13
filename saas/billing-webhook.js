import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { transaction } from './db.js';
import { grantCredits } from './plans.js';
import { subscriptionFor } from './billing-store.js';

const checkoutEvents = new Set(['checkout.session.completed','checkout.session.expired',
  'checkout.session.async_payment_succeeded','checkout.session.async_payment_failed']);
const subscriptionEvents = new Set(['customer.subscription.updated','customer.subscription.deleted',
  'customer.subscription.paused','customer.subscription.resumed','invoice.paid','invoice.payment_failed']);
const idOf = value => typeof value==='string' ? value : value?.id;

function verify(condition) {
  if (!condition) throw new Error('Inconsistent Stripe billing data.');
}

// Refresh from the Stripe API even for an old event. An invoice notification
// may precede Checkout completion, which also fetches this current snapshot.
async function subscriptionSnapshot(billing,order,id,previous) {
  const sub = await billing.stripe.subscriptions.retrieve(id,{expand:['latest_invoice']});
  const item = sub.items?.data?.[0];
  verify(sub.id===id && sub.livemode===billing.live && idOf(sub.customer)===order.customer &&
    sub.items.data.length===1 && !sub.items.has_more && item.quantity===1 &&
    item.price.id===order.price && Number.isSafeInteger(item.current_period_end));
  // An active subscription can have an open renewal invoice. Only grant
  // the latest period when Stripe confirms the invoice was paid.
  let status = sub.status;
  let periodEnd = Math.min(item.current_period_end,sub.cancel_at ?? Infinity)*1000;
  if (status==='active' && sub.latest_invoice?.status!=='paid') {
    status = 'processing';
    periodEnd = Math.min(periodEnd,previous?.periodEnd ?? 0);
  }
  return {id,status,periodEnd,cancelAtEnd:Number(Boolean(sub.cancel_at_period_end || sub.cancel_at))};
}

function storeSubscription(db,station,sub) {
  db.prepare(`INSERT INTO billing_subscriptions(station,subscription,status,periodEnd,cancelAtEnd)
    VALUES (?,?,?,?,?) ON CONFLICT(station) DO UPDATE SET subscription=excluded.subscription,
    status=excluded.status,periodEnd=excluded.periodEnd,cancelAtEnd=excluded.cancelAtEnd`)
    .run(station,sub.id,sub.status,sub.periodEnd,sub.cancelAtEnd);
}

async function refreshSubscription(db,billing,id) {
  if (!id) return;
  const order = db.prepare(`SELECT o.*,c.customer FROM billing_orders o
    JOIN billing_customers c USING(station) JOIN billing_subscriptions s USING(station,subscription)
    WHERE o.subscription=? AND o.state='paid'`).get(id);
  if (!order) return;
  const sub = await subscriptionSnapshot(billing,order,id,subscriptionFor(db,order.station));
  return () => {
    if (subscriptionFor(db,order.station)?.subscription===id) storeSubscription(db,order.station,sub);
  };
}

async function fulfill(db,billing,id,eventType) {
  const order = db.prepare(`SELECT o.*,c.customer FROM billing_orders o
    JOIN billing_customers c USING(station) WHERE session=?`).get(id);
  if (!order || !['open','pending'].includes(order.state)) return;
  const session = await billing.stripe.checkout.sessions.retrieve(id,{expand:['line_items']});
  const recurring = order.kind==='subscription';
  verify(session.id===id && session.livemode===billing.live && session.client_reference_id===order.id &&
    idOf(session.customer)===order.customer && session.mode===(recurring?'subscription':'payment'));
  let state;
  let sub;
  if (session.status==='open' && !eventType) return;
  if (session.status==='expired') state='expired';
  else {
    verify(session.status==='complete');
    if (session.payment_status==='paid') {
      const items = session.line_items;
      verify(session.currency==='usd' && session.amount_total===order.amount &&
        items?.data?.length===1 && !items.has_more && items.data[0].quantity===1 &&
        items.data[0].price?.id===order.price);
      if (recurring) {
        const subscription = idOf(session.subscription);
        verify(subscription);
        sub = await subscriptionSnapshot(billing,order,subscription);
      }
      state = 'paid';
    } else {
      state = eventType==='checkout.session.async_payment_failed' ? 'failed' : 'pending';
    }
  }
  return () => {
    const changed = db.prepare(`UPDATE billing_orders SET state=?,subscription=?
      WHERE id=? AND state IN ('open','pending')`).run(state,sub?.id ?? null,order.id);
    if (!changed.changes || state!=='paid') return;
    if (sub) storeSubscription(db,order.station,sub);
    else grantCredits(db,order.station,order.kind);
  };
}

async function applyEvent(db,billing,event) {
  if (db.prepare('SELECT 1 FROM billing_receipts WHERE event=?').get(event.id)) return;
  const object = event.data.object;
  const id = event.type.startsWith('invoice.') ?
    idOf(object.parent?.subscription_details?.subscription ?? object.subscription) : object.id;
  const change = checkoutEvents.has(event.type) ?
    await fulfill(db,billing,id,event.type) : await refreshSubscription(db,billing,id);
  if (!change) return;
  transaction(db,() => {
    const receipt = db.prepare('INSERT OR IGNORE INTO billing_receipts VALUES (?,?)').run(event.id,Date.now());
    if (receipt.changes) change();
  });
}

export function registerWebhook(app,db,billing) {
  // Process updates for the same customer in sequence. Never hold a SQLite
  // write lock across a Stripe request. A failed event remains retryable.
  const customers = new Map();
  async function serialized(key,work) {
    const previous = customers.get(key) || Promise.resolve();
    const operation = previous.catch(()=>{}).then(work);
    customers.set(key,operation);
    try { return await operation; }
    finally { if (customers.get(key)===operation) customers.delete(key); }
  }
  // The pilot has one instance behind a reverse proxy. Bound invalid requests
  // before buffering their bodies without trusting client-supplied IP headers.
  const limit = rateLimit({
    windowMs:60000, limit:120, keyGenerator:()=> 'stripe-webhook',
    skipSuccessfulRequests:true, standardHeaders:'draft-7', legacyHeaders:false
  });
  app.post('/billing/webhook',limit,express.raw({type:'application/json',limit:'1mb',inflate:false}),async (req,res) => {
    if (!billing) return res.sendStatus(503);
    let event;
    try {
      event = billing.stripe.webhooks.constructEvent(req.body,req.headers['stripe-signature'],billing.webhookSecret);
      verify(event.id && event.livemode===billing.live && !event.account && event.data?.object);
    } catch { return res.sendStatus(400); }
    if (!checkoutEvents.has(event.type) && !subscriptionEvents.has(event.type)) return res.sendStatus(200);
    try {
      await serialized(idOf(event.data.object.customer),()=>applyEvent(db,billing,event));
      res.sendStatus(200);
    } catch {
      console.error('Stripe event processing failed. Retry event',event.id);
      res.sendStatus(500);
    }
  });

  // Recover delayed notifications through the same checks and transaction
  // guards. The owner supplies no customer, checkout or subscription ID.
  return (station,customer) => serialized(customer,async () => {
    const existing = subscriptionFor(db,station);
    const orders = db.prepare(`SELECT session FROM billing_orders WHERE station=?
      AND session IS NOT NULL AND state IN ('open','pending')`).all(station);
    for (const {session} of orders) {
      const change = await fulfill(db,billing,session);
      if (change) transaction(db,change);
    }
    if (existing && !['canceled','incomplete_expired'].includes(existing.status)) {
      const change = await refreshSubscription(db,billing,existing.subscription);
      if (change) transaction(db,change);
    }
  });
}
