import { rateLimit } from 'express-rate-limit';
import { suiteLink } from './suite-store.js';
import { linkedBilling, suiteCheckout } from './suite.js';
import { billingPage } from './billing-view.js';
import { isExpired, trialEnds, usageSnapshot } from './plans.js';
import { attachSession, billingCustomer, canSubscribe, checkMode, reserveOrder, subscriptionFor } from './billing-store.js';

function fail(status,message) { throw Object.assign(new Error(message),{status}); }

function hostedUrl(value,host) {
  const url = new URL(value);
  if (url.origin!=='https://'+host || url.username || url.password)
    throw new Error('Unexpected Stripe destination.');
  return url.href;
}

async function customerFor(db,station,billing) {
  const saved = billingCustomer(db,station.id);
  if (saved.customer) return saved.customer;
  const created = await billing.stripe.customers.create(
    {email:station.email,metadata:{radio_workspace:String(station.id)}},
    {idempotencyKey:'radio-customer-'+saved.nonce}
  );
  if (created.livemode!==billing.live || !created.id) throw new Error('Unexpected customer.');
  db.prepare('UPDATE billing_customers SET customer=? WHERE station=? AND customer IS NULL')
    .run(created.id,station.id);
  return billingCustomer(db,station.id).customer;
}

async function checkout(db,origin,station,order,billing) {
  const customer = await customerFor(db,station,billing);
  const sessions = billing.stripe.checkout.sessions;
  const mode = order.kind==='subscription' ? 'subscription' : 'payment';
  const session = order.session ? await sessions.retrieve(order.session) :
    await sessions.create({
      mode, customer, client_reference_id:order.id, currency:'usd',
      line_items:[{price:order.price,quantity:1}],
      allowed_payment_method_types:['card'], adaptive_pricing:{enabled:false},
      success_url:origin+'/billing?returned=success', cancel_url:origin+'/billing?returned=cancel'
    },{idempotencyKey:'radio-order-'+order.id});
  if (!session.id || session.client_reference_id!==order.id || session.customer!==customer ||
      session.livemode!==billing.live || session.mode!==mode || (order.session && session.id!==order.session))
    throw new Error('Unexpected session.');
  if (!attachSession(db,order,session.id)) return '/billing';
  if (session.status!=='open') {
    db.prepare("UPDATE billing_orders SET state=? WHERE id=? AND state='open'")
      .run(session.status==='expired'?'expired':'pending',order.id);
    return '/billing';
  }
  return hostedUrl(session.url,'checkout.stripe.com');
}

export function registerBilling(app,{db,origin,billing,writing,render,asyncRoute,refreshPayments}) {
  if (billing) checkMode(db,billing.live);
  const processing = new Set();
  const limit = rateLimit({windowMs:60000,limit:30,keyGenerator:req=>String(req.station.id),
    standardHeaders:'draft-7',legacyHeaders:false});
  const owner = (req,res,next) => {
    if (req.station.role!=='owner') fail(403,'Only the workspace owner can manage billing.');
    next();
  };
  const requireStripe = (req,res,next) => {
    if (suiteLink(db,req.station.id)) fail(409,'This workspace uses Smart 1 Suite.');
    if (!billing) fail(503,'Online payments are unavailable. Check Usage for manual requests.');
    next();
  };
  app.get('/billing',owner,(req,res) => {
    const station = req.station;
    const link = suiteLink(db,station.id);
    if (link) return res.send(linkedBilling(db,station,link,{writing,render}));
    const subscription = subscriptionFor(db,station.id);
    const ends = trialEnds(db,station.id);
    const pending = db.prepare('SELECT kind FROM plan_requests WHERE station=? AND approved IS NULL')
      .all(station.id).map(row=>row.kind);
    const history = db.prepare(`SELECT kind,created,state,amount FROM billing_orders
      WHERE station=? ORDER BY state IN ('open','pending') DESC,created DESC LIMIT 12`).all(station.id);
    res.send(billingPage(station,{
      enabled:Boolean(billing),live:billing?.live,prices:billing?.prices,writing,render,
      usage:usageSnapshot(db,station.id),subscription,trialEnds:ends,pending,history,
      canSubscribe:canSubscribe(ends,subscription),canManage:Boolean(billingCustomer(db,station.id)?.customer),
      returned:billing ? req.query.returned : undefined
    }));
  });
  app.post('/billing/suite/checkout',owner,limit,(req,res)=>suiteCheckout(db,req,res,{writing,render}));
  app.post('/billing/checkout',owner,requireStripe,limit,asyncRoute(async (req,res) => {
    const {station} = req;
    if (!billing.prices) fail(503,'Checkout is temporarily unavailable. Try again in a minute.');
    const kind = req.body?.kind;
    if (!['subscription','writing','render'].includes(kind)) fail(400,'Select a plan or credit pack.');
    if (kind==='subscription') {
      if (!canSubscribe(trialEnds(db,station.id),subscriptionFor(db,station.id)))
        fail(409,'Check your current workspace plan in Billing.');
    } else {
      if (isExpired(db,station.id)) fail(403,'Restore workspace access before buying more credits.');
      if (!(kind==='writing'?writing:render)) fail(503,'This AI provider is not connected.');
    }
    if (db.prepare('SELECT 1 FROM plan_requests WHERE station=? AND kind=? AND approved IS NULL')
      .get(station.id,kind==='subscription'?'activate':kind))
      fail(409,'A manual request is already awaiting approval.');
    if (processing.has(station.id)) fail(409,'A checkout is being prepared. Please check Billing.');
    const order = reserveOrder(db,station.id,kind,billing);
    if (order.state==='pending') fail(409,'Stripe is confirming your payment. Check Billing shortly.');
    processing.add(station.id);
    try {
      const url = await checkout(db,origin,station,order,billing);
      res.redirect(303,url);
    } catch (error) {
      if (error.type==='StripeInvalidRequestError' && error.statusCode===400)
        db.prepare("UPDATE billing_orders SET state='failed' WHERE id=? AND session IS NULL AND state='open'").run(order.id);
      fail(502,'Stripe checkout is unavailable. Return to Billing to try again.');
    } finally { processing.delete(station.id); }
  }));
  app.post('/billing/refresh',owner,requireStripe,limit,asyncRoute(async (req,res) => {
    const id = req.station.id;
    const customer = billingCustomer(db,id)?.customer;
    if (!customer) fail(409,'No billing account yet.');
    if (processing.has(id)) fail(409,'A payment check is already underway.');
    processing.add(id);
    try {
      await refreshPayments(id,customer);
      res.redirect(303,'/billing?returned=refreshed');
    } catch { fail(502,'Unable to confirm payment with Stripe. Please check again shortly.'); }
    finally { processing.delete(id); }
  }));
  app.post('/billing/portal',owner,requireStripe,limit,asyncRoute(async (req,res) => {
    const customer = billingCustomer(db,req.station.id)?.customer;
    if (!customer) fail(409,'No billing account yet.');
    try {
      const portal = await billing.stripe.billingPortal.sessions.create({
        customer,return_url:origin+'/billing?returned=portal'
      });
      res.redirect(303,hostedUrl(portal.url,'billing.stripe.com'));
    } catch { fail(502,'The Stripe billing portal is unavailable. Try again shortly.'); }
  }));
}
