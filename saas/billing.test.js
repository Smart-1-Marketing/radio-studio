import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest,openDatabase,token } from './db.js';
import { approveRequest,startTrial } from './plans.js';

const origin = 'https://studio.example.test';
const prices = {
  subscription:{id:'price_plan',amount:4900,currency:'usd'},
  writing:{id:'price_copy',amount:500,currency:'usd'},
  render:{id:'price_audio',amount:900,currency:'usd'}
};

async function studio(t,{enabled=true,voice=true}={}) {
  const root = mkdtempSync(path.join(tmpdir(),'radio-billing-'));
  const db = openDatabase(root);
  const customers=[], orders=[], portals=[], hooks=[];
  const stripe = {
    customers:{create:async data => {
      const customer = {...data,id:'cus_'+(customers.length+1),livemode:false};
      customers.push(customer);
      return customer;
    }},
    checkout:{sessions:{
      create:async (data,opts) => {
        const id = 'cs_test_'+(orders.length+1);
        const session = {...data,id,url:'https://checkout.stripe.com/c/pay/'+id,status:'open',
          expires_at:Math.floor(Date.now()/1000)+1800,payment_status:'unpaid',livemode:false};
        orders.push({data,opts,session});
        return session;
      },
      retrieve:async id => orders.find(o=>o.session.id===id)?.session
    }},
    billingPortal:{sessions:{create:async data => {
      portals.push(data);
      return {url:'https://billing.stripe.com/p/session/test'};
    }}},
    webhooks:{constructEvent:(body,signature,secret)=>{
      hooks.push({body,signature,secret});
      throw new Error('Invalid signature');
    }}
  };
  const billing = enabled ? {stripe,prices,live:false,webhookSecret:'whsec_test'} : null;
  const server = createApp({db,origin,billing,writeScripts:async()=>{},renderVoice:voice?async()=>{}:null}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  function session(station,member=false) {
    const raw = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),station,Date.now()+600000);
    if (member) db.prepare('INSERT INTO member_sessions VALUES (?,1)').run(digest(raw));
    return 'radio_station_session='+raw;
  }
  for (const id of [1,2]) db.prepare('INSERT INTO stations VALUES (?,?,?,?,?)').run(id,'Studio '+id,'owner'+id+'@example.test','','');
  db.prepare("INSERT INTO members VALUES(1,1,'member@example.test','','')").run();
  startTrial(db,1);
  const owner=session(1), member=session(1,true), legacy=session(2);
  const get = (url,cookie=owner) => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,form,cookie=owner,site=origin) => fetch(base+url,{
    method:'POST',headers:{cookie,origin:site},body:new URLSearchParams(form),redirect:'manual'
  });
  const checkout = (kind,cookie=owner) => post('/billing/checkout',{kind},cookie);
  return {db,base,billing,stripe,customers,orders,portals,hooks,owner,member,legacy,get,post,checkout};
}

test('without Stripe the owner can request manual approval and no checkout starts',async t=>{
  const {db,get,post,checkout,orders} = await studio(t,{enabled:false});
  const page = await get('/billing');
  assert.equal(page.status,200);
  assert.doesNotMatch(await page.text(),/action="\/billing\/(checkout|portal)"/);
  assert.equal((await checkout('subscription')).status,503);
  assert.equal((await post('/billing/portal',{})).status,503);
  assert.equal(orders.length,0);
  for (const kind of ['activate','writing']) {
    assert.equal((await post('/usage/request',{kind})).status,303);
    const row = db.prepare('SELECT id FROM plan_requests WHERE kind=?').get(kind);
    assert.ok(approveRequest(db,row.id));
  }
  assert.equal(db.prepare('SELECT balance FROM extra_credits WHERE station=1').get().balance,5);
  assert.equal(db.prepare('SELECT * FROM trial_periods WHERE station=1').get(),undefined);
});

test('only owners may use their own checkout and customer portal',async t=>{
  const {get,post,member,owner,legacy,customers,orders,portals,checkout} = await studio(t);
  assert.equal((await get('/billing','')).headers.get('location'),'/login');
  assert.equal((await get('/billing',member)).status,403);
  for (const url of ['/billing/checkout','/billing/portal','/billing/refresh']) {
    assert.equal((await post(url,{kind:'subscription'},member)).status,403);
    assert.equal((await post(url,{kind:'subscription'},owner,'https://other.example.test')).status,403);
  }
  assert.equal((await checkout('unknown')).status,400);
  assert.equal((await post('/billing/portal',{customer:'cus_forged'})).status,409);
  assert.equal(customers.length,0);
  const page = await get('/billing');
  const policy = page.headers.get('content-security-policy').split(';').find(rule=>rule.includes('form-action'));
  assert.match(policy,/https:\/\/checkout\.stripe\.com/);
  assert.match(policy,/https:\/\/billing\.stripe\.com/);
  assert.match(await page.text(),/test mode/i);

  for (const [kind,price] of Object.entries(prices)) {
    const res = await post('/billing/checkout',{kind,station:'2',customer:'cus_forged',quantity:'999',price:'price_fake',amount:'1'});
    assert.equal(res.status,303,kind);
    const {data,opts,session} = orders.at(-1);
    assert.equal(res.headers.get('location'),session.url);
    assert.ok(opts.idempotencyKey);
    assert.equal(data.customer,customers[0].id);
    assert.equal(data.currency,'usd');
    assert.equal(data.mode,kind==='subscription'?'subscription':'payment');
    assert.deepEqual(data.line_items,[{price:price.id,quantity:1}]);
    for (const url of [data.success_url,data.cancel_url]) assert.equal(new URL(url).origin,origin);
  }
  assert.equal(customers.length,1);
  assert.equal(customers[0].email,'owner1@example.test');
  assert.equal(new Set(orders.map(o=>o.opts.idempotencyKey)).size,3);
  assert.equal((await checkout('writing',legacy)).status,303);
  assert.notEqual(orders.at(-1).data.customer,customers[0].id);
  const portal = await post('/billing/portal',{customer:customers[1].id,station:'2',return_url:'https://outside.example.test'});
  assert.equal(portal.status,303);
  assert.equal(portal.headers.get('location'),'https://billing.stripe.com/p/session/test');
  assert.equal(portals.length,1);
  assert.equal(portals[0].customer,customers[0].id);
  assert.equal(new URL(portals[0].return_url).origin,origin);
});

test('expired and legacy accounts, pending manual requests and offline tools constrain checkout',async t=>{
  const {db,get,post,legacy,checkout,orders} = await studio(t,{voice:false});
  assert.equal((await checkout('subscription',legacy)).status,409);
  assert.equal((await checkout('render')).status,503);
  assert.doesNotMatch(await (await get('/billing')).text(),/value="render"/);
  assert.doesNotMatch(await (await get('/billing',legacy)).text(),/value="subscription"/);
  for (const kind of ['activate','writing']) {
    assert.equal((await post('/usage/request',{kind})).status,409);
    db.prepare('INSERT INTO plan_requests(station,kind,requested) VALUES(1,?,?)').run(kind,Date.now());
    assert.equal((await checkout(kind==='activate'?'subscription':kind)).status,409);
  }
  db.prepare('DELETE FROM plan_requests').run();
  db.prepare('UPDATE trial_periods SET ends=0 WHERE station=1').run();
  assert.equal((await checkout('writing')).status,403);
  assert.equal(orders.length,0);
  assert.doesNotMatch(await (await get('/billing')).text(),/value="writing"/);
  assert.equal((await checkout('subscription')).status,303);
});

test('double submission starts one session and neither returns nor invalid webhooks grant access',async t=>{
  const {db,base,get,orders,hooks,checkout} = await studio(t);
  const responses = await Promise.all([checkout('writing'),checkout('writing')]);
  responses.push(await checkout('writing'));
  assert.ok(responses.some(res=>res.status===303));
  assert.equal(orders.length,1);
  const {session} = orders[0];
  for (const res of responses) {
    if (res.status===303) assert.equal(res.headers.get('location'),session.url);
    else assert.equal(res.status,409);
  }
  const deadline = db.prepare('SELECT ends FROM trial_periods WHERE station=1').get().ends;
  for (const returned of ['success','cancel','portal']) {
    assert.equal((await get('/billing?returned='+returned+'&session_id='+session.id)).status,200);
  }
  const body = JSON.stringify({type:'checkout.session.completed',data:{object:{...session,payment_status:'paid'}}},null,2);
  const response = await fetch(base+'/billing/webhook',{method:'POST',redirect:'manual',body,
    headers:{'Content-Type':'application/json','stripe-signature':'t=1,v1=invalid'}});
  assert.equal(response.status,400);
  assert.deepEqual(hooks,[{body:Buffer.from(body),signature:'t=1,v1=invalid',secret:'whsec_test'}]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM extra_credits').get().n,0);
  assert.equal(db.prepare('SELECT ends FROM trial_periods WHERE station=1').get().ends,deadline);
});

test('retry reuses the original Stripe idempotency key and redirects stay on trusted hosts',async t=>{
  const {stripe,orders,checkout,post} = await studio(t);
  const sessions = stripe.checkout.sessions;
  const create = sessions.create;
  let first;
  sessions.create = async (data,opts)=>{
    first = {data,opts};
    throw new Error('Provider timeout');
  };
  const failure = await checkout('writing');
  assert.equal(failure.status,502);
  assert.doesNotMatch(await failure.text(),/Provider timeout/);
  sessions.create = create;
  assert.equal((await checkout('writing')).status,303);
  assert.ok(first.opts.idempotencyKey);
  assert.deepEqual(orders[0].data,first.data);
  assert.equal(orders[0].opts.idempotencyKey,first.opts.idempotencyKey);
  orders[0].session.url = 'https://checkout.stripe.com.example.test/pay';
  assert.equal((await checkout('writing')).status,502);
  stripe.billingPortal.sessions.create = async()=>({url:'https://billing.stripe.com.example.test/test'});
  assert.equal((await post('/billing/portal',{})).status,502);
});

test('an expired Stripe checkout can be replaced but a processing payment cannot',async t=>{
  const {checkout,orders} = await studio(t);
  assert.equal((await checkout('render')).status,303);
  orders[0].session.status = 'expired';
  assert.equal((await checkout('render')).headers.get('location'),'/billing');
  assert.equal((await checkout('render')).status,303);
  assert.notEqual(orders[0].opts.idempotencyKey,orders[1].opts.idempotencyKey);
  orders[1].session.status = 'complete';
  assert.equal((await checkout('render')).headers.get('location'),'/billing');
  assert.equal((await checkout('render')).status,409);
  assert.equal(orders.length,2);
});

test('a catalog outage keeps studio and billing history readable but disables checkout',async t=>{
  const {billing,get,post,checkout} = await studio(t);
  assert.equal((await checkout('writing')).status,303);
  billing.prices = null;
  const html = await (await get('/billing')).text();
  assert.match(html,/temporarily unavailable/);
  assert.match(html,/Recent checkouts/);
  assert.doesNotMatch(html,/action="\/billing\/checkout"/);
  assert.equal((await checkout('render')).status,503);
  assert.equal((await post('/billing/portal',{})).status,303);
  assert.equal((await post('/spots',{title:'Spot',brief:'Manual production'})).status,303);
});

test('a rejected price does not lock the owner into retrying a failed order',async t=>{
  const {stripe,billing,checkout,orders} = await studio(t);
  const sessions = stripe.checkout.sessions;
  const create = sessions.create;
  sessions.create = async () => { throw Object.assign(new Error('invalid price'),{type:'StripeInvalidRequestError',statusCode:400}); };
  assert.equal((await checkout('writing')).status,502);
  sessions.create = create;
  billing.prices = {...billing.prices,writing:{id:'price_updated',amount:600,currency:'usd'}};
  assert.equal((await checkout('writing')).status,303);
  assert.equal(orders[0].data.line_items[0].price,'price_updated');
});

test('invalid webhook requests are throttled separately from signed-in billing controls',async t=>{
  const {base,checkout,hooks} = await studio(t);
  const send = () => fetch(base+'/billing/webhook',{method:'POST',body:'{}',
    headers:{'Content-Type':'application/json','stripe-signature':'invalid'}});
  for (let i=0; i<120; i++) assert.equal((await send()).status,400);
  const blocked = await send();
  assert.equal(blocked.status,429);
  assert.ok(blocked.headers.get('retry-after'));
  assert.equal(hooks.length,120);
  assert.equal((await checkout('subscription')).status,303);
});
