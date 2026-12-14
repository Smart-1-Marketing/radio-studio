import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase, token } from './db.js';
import { setOperator } from './operator.js';
import { isExpired, startTrial, usageSnapshot } from './plans.js';

const origin = 'https://studio.example.test';
const email = 'owner@example.test';
const monthly = {kind:'subscription',revision:'radio-studio-monthly',amount:4900};
const writing = {kind:'writing',revision:'radio-studio-writing',amount:500};
const voice = {kind:'render',revision:'radio-studio-render',amount:900};
const offers = [monthly,writing,voice].map(offer=>({...offer,checkout:'signed.token'}));
const day = 86400000;

async function studio(t,{stripe=false}={}) {
  const root = mkdtempSync(path.join(tmpdir(),'radio-suite-'));
  const db = openDatabase(root);
  const prices = Object.fromEntries(offers.map(({kind,amount})=>[kind,{id:'price_'+kind,amount}]));
  const billing = stripe ? {stripe:{},prices,live:false} : null;
  const server = createApp({db,origin,billing,writeScripts:async()=>{}}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  for (const [id,address] of [[1,email],[2,'operator@example.test']]) {
    db.prepare('INSERT INTO stations VALUES (?,?,?,?,?)').run(id,'Station '+id,address,'','');
    startTrial(db,id);
  }
  db.prepare("INSERT INTO members VALUES (1,1,'member@example.test','','')").run();
  setOperator(db,2,'operator@example.test',true);
  function session(id,member=false) {
    const raw = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),id,Date.now()+7*day);
    if (member) db.prepare('INSERT INTO member_sessions VALUES (?,1)').run(digest(raw));
    return 'radio_station_session='+raw;
  }
  const owner = session(1), member = session(1,true), admin = session(2);
  const get = (url,cookie=owner) => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,form,cookie=owner,site=origin) => fetch(base+url,{
    method:'POST',body:new URLSearchParams(form),headers:{cookie,origin:site},redirect:'manual'
  });
  const checkout = (offer,cookie,site) => post('/billing/suite/checkout',offer,cookie,site);
  const disconnect = () => post('/admin/suite/disconnect',{station:1,confirm:'yes'},admin);

  // Sign the same bytes the EDISON server sends. Only its public key gets paired.
  const keys = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(keys.publicKey.export({format:'jwk'}).x,'base64url').toString('hex');
  const binding = {association:token(),location:'selling-location',contact:'customer-1'};
  let timestamp = 0;
  function send(fields,key=keys.privateKey) {
    // Distinguish successive checks even with a fixed test clock.
    timestamp = Math.max(timestamp+1,Date.now());
    const body = JSON.stringify({...binding,timestamp,...fields});
    const signature = sign(null,Buffer.from(body),key).toString('hex');
    return fetch(base+'/edison/v1',{method:'POST',body,redirect:'manual',
      headers:{'Content-Type':'application/json','X-Edison-Signature':signature}});
  }
  async function pairing(station=1,repair=false) {
    const response = await post('/admin/suite/pair',{station,repair:repair?'yes':''},admin);
    assert.equal(response.status,200);
    const code = (await response.text()).match(/<textarea[^>]*>([a-f0-9]{64})<\/textarea>/)[1];
    return {op:'pair',publicKey,code,email,offers};
  }
  async function pair() {
    const result = await send(await pairing());
    assert.equal(result.status,200);
    const data = await result.json();
    assert.equal(data.station,1);
    assert.equal(data.association,binding.association);
  }
  async function read(current=offers) {
    const result = await send({op:'read',station:1,offers:current});
    assert.equal(result.status,200);
    return result.json();
  }
  function apply({nonce,orders},payments) {
    return send({op:'apply',station:1,nonce,checked:orders.map(order=>order.id),payments});
  }
  return {db,admin,member,get,post,checkout,disconnect,pairing,pair,send,read,apply};
}

function refused(response) {
  assert.ok(response.status>=400 && response.status<500,'Expected refusal, got '+response.status);
}

function payment({id,kind,revision,amount},changes={}) {
  return {id,kind,revision,amount,status:'paid',subscription:'',transaction:'txn-1',periodEnd:0,
    cancelAtEnd:false,...changes};
}

test('pairing is operator-only, owner-bound and single-use, and pins the EDISON signing key',async t=>{
  const {admin,member,get,post,disconnect,pairing,send,read} = await studio(t);
  for (const cookie of [undefined,member]) {
    assert.equal((await post('/admin/suite/pair',{station:1},cookie)).status,403);
    assert.equal((await post('/admin/suite/disconnect',{station:1,confirm:'yes'},cookie)).status,403);
  }
  assert.equal((await post('/admin/suite/pair',{station:1},admin,'https://other.test')).status,403);
  const setup = await pairing();
  refused(await send({...setup,email:'operator@example.test'}));
  refused(await send({...setup,code:token()}));
  assert.equal((await send(setup)).status,200);
  refused(await send(setup));
  refused(await send({...await pairing(2),association:token(),email:'operator@example.test'}));
  const request = {op:'read',station:1,offers};
  refused(await send({...request,offers:[{...offers[0],checkout:'https://other.test'}]}));
  refused(await send({...request,offers:[offers[0],offers[0]]}));
  refused(await send(request,generateKeyPairSync('ed25519').privateKey));
  for (const changes of [{station:2},{contact:'other'},{location:'other'},{association:token()},
    {timestamp:Date.now()-day},{timestamp:Date.now()+day}]) {
    refused(await send({...request,...changes}));
  }
  await post('/spots',{title:'Confidential commercial',brief:'Private brief'});
  const snapshot = await read();
  assert.equal(snapshot.usage.people,2);
  assert.equal(snapshot.usage.spots,1);
  assert.doesNotMatch(JSON.stringify(snapshot),/Confidential commercial|Private brief|@example.test/);
  assert.doesNotMatch(await (await get('/admin',admin)).text(),new RegExp(setup.code));
  refused(await post('/admin/suite/disconnect',{station:1},admin));
  assert.equal((await disconnect()).status,303);
  refused(await send(request));
  refused(await send(setup));
  assert.equal((await post('/usage/request',{kind:'writing'})).status,303);
});

test('Suite checkout is owner-only and price-bound, and replaces Stripe only for the linked workspace',async t=>{
  const {db,admin,member,get,post,checkout,pair,read} = await studio(t,{stripe:true});
  await pair();
  const html = await (await get('/billing')).text();
  assert.match(html,/Smart 1 Suite/);
  assert.doesNotMatch(html,/Stripe|value="render"/);
  assert.match(await (await get('/billing',admin)).text(),/Stripe/);
  for (const action of ['checkout','portal','refresh']) refused(await post('/billing/'+action,{kind:'subscription'}));
  assert.equal(db.prepare('SELECT count(*) n FROM billing_customers').get().n,0);
  refused(await checkout(writing,member));
  refused(await checkout(writing,admin));
  refused(await checkout(writing,undefined,'https://other.test'));
  refused(await checkout({...writing,amount:1}));
  refused(await checkout({...writing,revision:monthly.revision}));
  assert.equal((await checkout(voice)).status,503);
  assert.deepEqual((await read([])).orders,[]);
  refused(await checkout(writing));
  await read();
  const start = await checkout(writing);
  assert.equal(start.status,200);
  assert.match(await start.text(),/https:\/\/smart1\.agency\/product-signup\/radio-studio-writing\?/);
  refused(await checkout(writing));
  assert.equal((await read()).orders.length,1);
});

test('manual requests and existing Stripe customers cannot overlap Suite billing',async t=>{
  const {db,admin,post,pairing,send} = await studio(t);
  const setup = await pairing();
  assert.equal((await post('/usage/request',{kind:'activate'})).status,303);
  refused(await send(setup));
  refused(await post('/admin/suite/pair',{station:1},admin));
  db.prepare('UPDATE plan_requests SET approved=?').run(Date.now());
  db.prepare('INSERT INTO billing_customers(station,nonce,live) VALUES (1,?,0)').run(token());
  refused(await post('/admin/suite/pair',{station:1},admin));
});

test('one paid pack grants five credits once, even after a retry or a new checkout',async t=>{
  const {db,post,checkout,disconnect,pair,read,apply} = await studio(t);
  await pair();
  for (const kind of ['activate','writing']) refused(await post('/usage/request',{kind}));
  assert.equal((await checkout(writing)).status,200);
  refused(await disconnect());
  const balance = () => usageSnapshot(db,1).writing.extra;
  const pending = await read();
  assert.equal(pending.orders.length,1);
  const receipt = payment(pending.orders[0]);
  refused(await apply(pending,[{...receipt,amount:1}]));
  assert.equal(balance(),0);
  const current = await read();
  refused(await apply(pending,[receipt]));
  assert.equal(balance(),0);
  assert.equal((await apply(current,[receipt])).status,200);
  assert.equal(balance(),5);
  refused(await apply(current,[receipt]));
  assert.deepEqual((await read()).orders,[]);
  assert.equal((await checkout(writing)).status,200);
  const second = await read();
  refused(await apply(second,[payment(second.orders[0])]));
  assert.equal(balance(),5);
  assert.equal(usageSnapshot(db,2).writing.extra,0);
});

test('only a verified subscription unlocks an expired trial, renewals stay bound and cancellation pauses editing',async t=>{
  const {db,get,post,checkout,disconnect,pair,read,apply} = await studio(t);
  await pair();
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  db.prepare('UPDATE trial_periods SET ends=0 WHERE station=1').run();
  const write = () => post('/spots',{title:'Title',brief:'Brief'});
  assert.equal((await write()).status,403);
  refused(await checkout(writing));
  assert.equal((await checkout(monthly)).status,200);
  await get('/billing?returned=success');
  assert.equal(isExpired(db,1),true);
  const pending = await read();
  const paid = payment(pending.orders[0],{subscription:'sub-1',status:'active',periodEnd:Date.now()+day});
  refused(await apply(pending,[{...paid,transaction:''}]));
  assert.equal(isExpired(db,1),true);
  assert.equal((await apply(await read(),[paid])).status,200);
  assert.equal((await write()).status,303);
  assert.equal(isExpired(db,1,paid.periodEnd),true);
  refused(await checkout(monthly));
  refused(await disconnect());
  assert.deepEqual((await read()).orders,[]);
  t.mock.timers.tick(61*60000);
  const bound = await read([]);
  assert.equal(bound.orders[0].subscription,'sub-1');
  const renewed = {...paid,periodEnd:Date.now()+30*day,transaction:'txn-2',cancelAtEnd:true};
  refused(await apply(bound,[{...renewed,subscription:'wrong'}]));
  assert.equal((await apply(await read([]),[renewed])).status,200);
  assert.equal(isExpired(db,1,paid.periodEnd),false);
  assert.equal(usageSnapshot(db,1).subscription.periodEnd,renewed.periodEnd);
  t.mock.timers.tick(61*60000);
  const canceled = {...paid,status:'canceled',periodEnd:0,transaction:''};
  assert.equal((await apply(await read([]),[canceled])).status,200);
  assert.equal((await write()).status,403);
  assert.equal((await get('/billing')).status,200);
  assert.equal((await disconnect()).status,303);
});

test('pairing codes and offers expire, and a delayed sync cannot create a duplicate checkout',async t=>{
  const {get,pairing,send,pair,checkout,read,apply} = await studio(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const setup = await pairing();
  t.mock.timers.tick(11*60000);
  refused(await send(setup));
  await pair();
  t.mock.timers.tick(13*60000);
  assert.doesNotMatch(await (await get('/billing')).text(),/action="\/billing\/suite\/checkout"/);
  refused(await checkout(writing));
  await read();
  assert.equal((await checkout(writing)).status,200);
  const pending = await read();
  t.mock.timers.tick(31*60000);
  const late = await read();
  assert.equal(late.orders[0].id,pending.orders[0].id);
  refused(await checkout(writing));
  assert.equal((await apply(late,[])).status,200);
  assert.deepEqual((await read()).orders,[]);
  assert.equal((await checkout(writing)).status,200);
  assert.notEqual((await read()).orders[0].id,pending.orders[0].id);
});

test('a conflicting receipt rolls back the entire check and a clean retry fulfills both orders',async t=>{
  const {db,pair,checkout,read,apply} = await studio(t);
  await pair();
  assert.equal((await checkout(writing)).status,200);
  assert.equal((await checkout(monthly)).status,200);
  const pending = await read();
  const pack = payment(pending.orders.find(o=>o.kind==='writing'));
  const plan = payment(pending.orders.find(o=>o.kind==='subscription'),{
    subscription:'sub-1',status:'active',periodEnd:Date.now()+day,transaction:'txn-2'
  });
  const check = {...pending,orders:[pack,plan]};
  refused(await apply(check,[pack,{...plan,revision:'radio-studio-monthly-v2'}]));
  assert.equal(usageSnapshot(db,1).writing.extra,0);
  assert.equal(usageSnapshot(db,1).subscription,null);
  const retry = await read();
  assert.equal(retry.orders.length,2);
  assert.equal((await apply(retry,[pack,plan])).status,200);
  assert.equal(usageSnapshot(db,1).writing.extra,5);
  assert.equal(usageSnapshot(db,1).subscription.periodEnd,plan.periodEnd);
});

test('operator recovery keeps orders with the same Suite identity and retires the old key',async t=>{
  const {db,pairing,pair,send,read,checkout,apply} = await studio(t);
  await pair();
  await checkout(monthly);
  const paid = await read();
  assert.equal((await apply(paid,[payment(paid.orders[0],{
    subscription:'sub-1',status:'active',periodEnd:Date.now()+day
  })])).status,200);
  await checkout(writing);
  const old = await read();
  const setup = await pairing(1,true);
  const keys = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(keys.publicKey.export({format:'jwk'}).x,'base64url').toString('hex');
  const next = {...setup,association:token(),publicKey};
  refused(await send({...next,contact:'wrong'},keys.privateKey));
  refused(await send({...next,location:'wrong'},keys.privateKey));
  assert.equal((await send(next,keys.privateKey)).status,200);
  refused(await apply(old,[]));
  const fresh = {op:'read',association:next.association,station:1,offers};
  refused(await send(fresh));
  const result = await send(fresh,keys.privateKey);
  assert.equal(result.status,200);
  const {orders} = await result.json();
  assert.deepEqual(orders.map(o=>o.id).sort(),[old.orders[0].id,paid.orders[0].id].sort());
  assert.equal(usageSnapshot(db,1).subscription.subscription,'sub-1');
});

test('failed checks cannot refresh billing or immediately reopen a delayed subscription',async t=>{
  const {get,checkout,pair,read,apply} = await studio(t);
  const now = Date.now.bind(Date);
  let elapsed = 0;
  t.mock.method(Date,'now',()=>now()+elapsed);
  await pair();
  await checkout(monthly);
  elapsed += 13*60000;
  const failure = await read();
  refused(await apply(failure,[payment(failure.orders[0])]));
  assert.match(await (await get('/billing')).text(),/Payment updates are delayed/);
  elapsed += 20*60000;
  const late = await read();
  assert.equal((await apply(late,[])).status,200);
  refused(await checkout(monthly));
  elapsed += 29*60000;
  const final = await read();
  assert.equal(final.orders[0].id,late.orders[0].id);
  assert.equal((await apply(final,[])).status,200);
  assert.equal((await checkout(monthly)).status,200);
});
