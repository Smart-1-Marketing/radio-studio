import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Stripe from 'stripe';
import { createApp } from './app.js';
import { digest, openDatabase, token } from './db.js';
import { checkMode, subscriptionFor } from './billing-store.js';
import { isExpired, startTrial, usageSnapshot } from './plans.js';

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(),'radio-payments-'));
  const db = openDatabase(root);
  const origin = 'https://studio.example.test';
  const webhookSecret = 'whsec_'+token();
  const webhooks = new Stripe('sk_test_'+token()).webhooks;
  const sessions = new Map(), subs = new Map();
  const prices = {subscription:{id:'price_subscription',amount:4900,currency:'usd'},
    writing:{id:'price_writing',amount:400,currency:'usd'}, render:{id:'price_render',amount:900,currency:'usd'}};
  const stripe = {webhooks,
    customers:{create:async()=>({id:'cus_1',livemode:false})},
    checkout:{sessions:{
      create:async opts => {
        const id = 'cs_test_'+sessions.size;
        const price = Object.values(prices).find(p=>p.id===opts.line_items[0].price);
        const session = {...opts,id,livemode:false,status:'open',payment_status:'unpaid',
          url:'https://checkout.stripe.com/c/pay/'+id,amount_total:price.amount,
          line_items:{data:[{quantity:1,price}],has_more:false}};
        sessions.set(id,session);
        return session;
      },
      retrieve:async id=>sessions.get(id)
    }},
    subscriptions:{retrieve:async id=>subs.get(id)}
  };
  const billing = {stripe,live:false,webhookSecret,prices};
  const server = createApp({db,origin,billing,writeScripts:async()=>{},renderVoice:async()=>{}}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const base = 'http://127.0.0.1:'+server.address().port;
  for (const id of [1,2]) db.prepare('INSERT INTO stations VALUES (?,?,?,?,?)').run(id,'Station '+id,'owner'+id+'@example.test','','');
  startTrial(db,1);
  const cookie = token();
  db.prepare('INSERT INTO sessions VALUES (?,1,?)').run(digest(cookie),Date.now()+86400000);
  const request = async (url,form) => fetch(base+url,{redirect:'manual',
    headers:{origin,cookie:'radio_station_session='+cookie},
    ...(form && {method:'POST',body:new URLSearchParams(form)})});
  async function checkout(kind) {
    const response = await request('/billing/checkout',{kind});
    assert.equal(response.status,303);
    const session = sessions.get(response.headers.get('location').split('/').at(-1));
    if (kind==='subscription') {
      const id = 'sub_'+subs.size;
      session.subscription = id;
      subs.set(id,{id,customer:'cus_1',livemode:false,status:'active',cancel_at_period_end:false,
        latest_invoice:{status:'paid'},items:{data:[{price:prices.subscription,quantity:1,
          current_period_end:Math.floor(Date.now()/1000)+2592000}],has_more:false}});
    }
    return session;
  }
  async function notify(type,object,id='evt_'+token(),live=false) {
    const payload = JSON.stringify({type,object:'event',id,livemode:live,data:{object}});
    const signature = webhooks.generateTestHeaderString({payload,secret:webhookSecret});
    const response = await fetch(base+'/billing/webhook',{method:'POST',
      headers:{'Content-Type':'application/json','stripe-signature':signature},body:payload});
    return response.status;
  }
  return {db,checkout,notify,subs,request};
}

const paid = session => Object.assign(session,{status:'complete',payment_status:'paid'});
const complete = 'checkout.session.completed';

test('signed Stripe events grant a paid pack once across retries, and only to its workspace',async t=>{
  const {db,notify,checkout} = await fixture(t);
  const order = await checkout('writing');
  const usage = id=>usageSnapshot(db,id).writing.extra;
  assert.throws(()=>checkMode(db,true),/separate/);
  assert.equal(await notify(complete,order,'evt_wrongmode',true),400);
  assert.equal(await notify(complete,{id:'cs_unknown'}),200);
  order.status='complete';
  assert.equal(await notify(complete,order),200);
  assert.equal(usage(1),0);
  paid(order);
  assert.deepEqual(await Promise.all([
    notify(complete,order,'evt_repeat'),notify(complete,order,'evt_repeat'),
    notify('checkout.session.async_payment_succeeded',order)
  ]),[200,200,200]);
  assert.equal(usage(1),5);
  assert.equal(usage(2),0);
  const second = paid(await checkout('writing'));
  assert.equal(await notify(complete,second),200);
  assert.equal(usage(1),10);
  const voice = await checkout('render');
  voice.status = 'expired';
  assert.equal(await notify('checkout.session.expired',voice),200);
  const failed = await checkout('render');
  failed.status='complete';
  assert.equal(await notify('checkout.session.async_payment_failed',failed),200);
  assert.equal(usageSnapshot(db,1).render.extra,0);
  const third = paid(await checkout('render'));
  assert.equal(await notify(complete,third),200);
  assert.equal(usageSnapshot(db,1).render.extra,5);
});

test('fulfillment checks the retrieved order, customer, line items and amount before committing',async t=>{
  const {db,notify,checkout} = await fixture(t);
  const order = paid(await checkout('writing'));
  const original = structuredClone(order);
  const errors = t.mock.method(console,'error',()=>{});
  for (const patch of [{currency:'eur'},{amount_total:1},{customer:'cus_other'},
    {client_reference_id:'another'},{livemode:true},{mode:'subscription'},
    {line_items:{data:[{price:{id:'wrong'},quantity:1}]}}]) {
    Object.assign(order,original,patch);
    assert.equal(await notify(complete,original,'evt_retry'),500);
    assert.equal(usageSnapshot(db,1).writing.extra,0);
  }
  assert.deepEqual(errors.mock.calls[0].arguments,['Stripe event processing failed. Retry event','evt_retry']);
  Object.assign(order,original);
  assert.equal(await notify(complete,order,'evt_retry'),200);
  assert.equal(usageSnapshot(db,1).writing.extra,5);
});

test('paid subscriptions supersede the trial, follow renewal, and cannot be revived by old events',async t=>{
  const {db,notify,checkout,subs,request} = await fixture(t);
  db.prepare('UPDATE trial_periods SET ends=1').run();
  const order = paid(await checkout('subscription'));
  const sub = subs.get(order.subscription);
  const invoice = {id:'in_test',customer:sub.customer,parent:{subscription_details:{subscription:sub.id}}};
  assert.equal(await notify('invoice.paid',invoice),200);
  assert.ok(isExpired(db,1));
  assert.equal(await notify(complete,order),200);
  assert.ok(!isExpired(db,1));
  assert.equal((await request('/billing/checkout',{kind:'subscription'})).status,409);
  assert.equal((await request('/team/invite',{email:'writer@example.test'})).status,200);
  assert.equal((await request('/spots',{title:'Fall',brief:'New release'})).status,303);
  assert.match(await (await request('/usage')).text(),/Monthly subscription/);
  const ends = subscriptionFor(db,1).periodEnd;
  assert.equal(isExpired(db,1,ends),true);
  sub.items.data[0].current_period_end+=2592000;
  assert.equal(await notify('invoice.paid',invoice),200);
  assert.equal(subscriptionFor(db,1).periodEnd,ends+2592000000);
  sub.cancel_at_period_end = true;
  assert.equal(await notify('customer.subscription.updated',sub),200);
  assert.match(await (await request('/billing')).text(),/Ends on/);
  assert.equal(isExpired(db,1),false);
  sub.status='canceled';
  assert.equal(await notify('customer.subscription.deleted',sub),200);
  assert.equal((await request('/spots',{title:'No',brief:'Paused'})).status,403);
  assert.equal((await request('/spots/1')).status,200);
  assert.equal(await notify(complete,order),200);
  assert.ok(isExpired(db,1));
  const next = paid(await checkout('subscription'));
  assert.equal(await notify(complete,next),200);
  assert.equal(await notify('customer.subscription.updated',sub),200);
  assert.equal(subscriptionFor(db,1).subscription,next.subscription);
  assert.ok(!isExpired(db,1));
});

test('failed renewal reverts to remaining trial time and a paid invoice restores access',async t=>{
  const {db,notify,checkout,subs} = await fixture(t);
  const order = paid(await checkout('subscription'));
  const sub = subs.get(order.subscription);
  await notify(complete,order);
  sub.status='past_due';
  sub.latest_invoice.status='open';
  await notify('invoice.payment_failed',{subscription:sub.id,customer:sub.customer});
  assert.equal(subscriptionFor(db,1).status,'past_due');
  assert.ok(!isExpired(db,1));
  db.prepare('UPDATE trial_periods SET ends=1').run();
  assert.ok(isExpired(db,1));
  sub.status='active';
  sub.latest_invoice.status='paid';
  await notify('invoice.paid',{subscription:sub.id,customer:sub.customer});
  assert.ok(!isExpired(db,1));
});

test('the owner can recover a missed payment notification without duplicating credits',async t=>{
  const {db,notify,checkout,request,subs} = await fixture(t);
  const pack = paid(await checkout('render'));
  const order = paid(await checkout('subscription'));
  assert.match(await (await request('/billing')).text(),/Check payment status/);
  const refresh = () => request('/billing/refresh',{station:'2',customer:'cus_elsewhere'});
  assert.equal((await refresh()).status,303);
  assert.equal(subscriptionFor(db,1).subscription,order.subscription);
  assert.equal(subscriptionFor(db,2),null);
  assert.equal((await refresh()).status,303);
  await notify(complete,pack);
  assert.equal(usageSnapshot(db,1).render.extra,5);
  assert.equal(usageSnapshot(db,2).render.extra,0);
  const sub = subs.get(order.subscription);
  const end = subscriptionFor(db,1).periodEnd;
  sub.latest_invoice.status='draft';
  sub.items.data[0].current_period_end+=2592000;
  await refresh();
  assert.equal(subscriptionFor(db,1).status,'processing');
  assert.equal(subscriptionFor(db,1).periodEnd,end);
  assert.ok(!isExpired(db,1,end-1));
  assert.ok(isExpired(db,1,end));
  sub.latest_invoice.status='paid';
  await refresh();
  assert.equal(subscriptionFor(db,1).periodEnd,end+2592000000);
  sub.status='canceled';
  await refresh();
  assert.equal(subscriptionFor(db,1).status,'canceled');
});
