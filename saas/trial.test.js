import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { issueInvite, openDatabase } from './db.js';
import { edisonIssuer, radioOrigin } from './edison-sso.js';

const origin = 'http://localhost:3100';
const email = 'owner@example.test';
const name = 'Lakeside Radio';
const password = 'local signup passphrase';
const minute = 60000;
const day = 86400000;

async function setup(t,{deliver,trialFetch}={}) {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,0,1,12)});
  const dir = mkdtempSync(path.join(tmpdir(),'radio-trial-'));
  const db = openDatabase(dir);
  const outbox = [];
  const sendTrial = async message => {
    outbox.push(message);
    await deliver?.(message);
  };
  const config = trialFetch ? {origin:radioOrigin,trialFetch} : {origin,sendTrial};
  const server = createApp({db,...config}).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = (url,cookie='') => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,fields,cookie='',site=config.origin) => fetch(base+url,{
    method:'POST',headers:{cookie,origin:site},body:new URLSearchParams(fields),redirect:'manual'
  });
  const request = async address => {
    const response = await post('/trial',{email:address});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('set-cookie'),null);
    const html = await response.text();
    assert.match(html,/action="\/trial\/verify"/);
    return html;
  };
  const verify = (code,fields={}) => post('/trial/verify',{code,name,email,password,...fields});
  const counts = () => db.prepare(`SELECT
    (SELECT count(*) FROM stations) AS workspaces, (SELECT count(*) FROM trial_periods) AS trials,
    (SELECT count(*) FROM sessions) AS sessions, (SELECT count(*) FROM members) AS members`).get();
  return {db,outbox,get,post,request,verify,counts,base};
}

function cookie(response) {
  assert.equal(response.status,303);
  const value = response.headers.get('set-cookie');
  assert.match(value,/^radio_station_session=[a-f0-9]{64};/);
  assert.match(value,/HttpOnly/i);
  return value.split(';')[0];
}

test('a verified address starts one free workspace and goes straight to creating a spot',async t=>{
  const {db,outbox,get,post,request,verify,counts} = await setup(t);
  assert.match(await (await get('/trial')).text(),/action="\/trial"/);
  const html = await request('  OWNER@example.test  ');
  assert.equal(outbox.length,1);
  const {to,code,url} = outbox[0];
  assert.equal(to,email);
  assert.match(code,/^\d{8}$/);
  assert.equal(url,origin+'/trial/verify');
  assert.match(await (await get(new URL(url).pathname)).text(),/autocomplete="one-time-code"/);
  assert.ok(!url.includes(code) && !html.includes(code));
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});

  t.mock.timers.tick(15*minute-1);
  const response = await verify(code);
  assert.equal(response.headers.get('location'),'/start?from=trial');
  const owner = cookie(response);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:1,members:0});
  const workspace = db.prepare('SELECT name,email,verifier FROM stations').get();
  assert.equal(workspace.name,name);
  assert.equal(workspace.email,email);
  assert.notEqual(workspace.verifier,password);
  assert.equal(db.prepare('SELECT ends FROM trial_periods').get().ends,Date.now()+15*day);
  const start = await (await get(response.headers.get('location'),owner)).text();
  assert.match(start,/id="trial-draft"/);
  const request_id = /name="request_id" value="([0-9a-f]{64})"/.exec(start)[1];
  const saved = await post('/start',{client:'new',advertiser:'Bookshop',offer:'Signing on Saturday',
    tone:'playful',request_id},owner);
  const spot = saved.headers.get('location');
  assert.match(spot,/^\/spots\/\d+$/);
  assert.match(await (await get(spot,owner)).text(),/Signing on Saturday/);
  assert.match(await (await get('/usage',owner)).text(),/15-day trial/);
  assert.equal((await get('/admin',owner)).status,403);
  assert.equal((await get('/billing',owner)).status,200);

  t.mock.timers.tick(15*day);
  const renewed = cookie(await post('/login',{email,password}));
  assert.match(await (await get(spot,renewed)).text(),/Signing on Saturday/);
  assert.equal((await get('/start',renewed)).headers.get('location'),'/usage');
  assert.equal((await post('/spots',{title:'New',brief:'New'},renewed)).status,403);
  for (const table of ['billing_customers','billing_orders','billing_subscriptions','suite_orders','plan_requests','writing_usage','render_usage'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0,table);
});

test('codes require the right email and origin, expire after 15 minutes and survive a resend cooldown',async t=>{
  const {outbox,post,request,verify,counts} = await setup(t);
  const other = 'https://other.example.test';
  assert.equal((await post('/trial',{email},'',other)).status,403);
  for (const invalid of ['', 'missing-domain', 'test@-invalid.test', 'a..b@example.test'])
    assert.equal((await post('/trial',{email:invalid})).status,400);
  assert.equal(outbox.length,0);
  await request(email);
  const {code} = outbox[0];
  t.mock.timers.tick(minute-1);
  await request(email.toUpperCase());
  assert.equal(outbox.length,1);
  assert.equal((await post('/trial/verify',{email,code,name,password},'',other)).status,403);
  assert.equal((await verify(code,{email:'another@example.test'})).status,400);
  assert.equal((await verify(code,{password:'short'})).status,400);
  assert.equal((await verify(code,{name:'   '})).status,400);
  assert.equal((await post('/trial/verify',{email,name,password})).status,400);
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
  cookie(await verify(code));

  const second = 'another@example.test';
  await request(second);
  t.mock.timers.tick(15*minute);
  assert.equal((await verify(outbox[1].code,{email:second})).status,400);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:1,members:0});
});

test('five wrong guesses invalidate the code without starting a trial',async t=>{
  const {outbox,request,verify,counts} = await setup(t);
  await request(email);
  const {code} = outbox[0];
  for (let i=1;i<=5;i++) {
    const wrong = String((Number(code)+i)%100000000).padStart(8,'0');
    assert.equal((await verify(wrong)).status,400);
  }
  assert.equal((await verify(code)).status,400);
  t.mock.timers.tick(minute);
  await request(email);
  assert.equal(outbox.length,1);
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
});

test('only the most recent, delivered code works and the fourth send waits for expiration',async t=>{
  const delivery = Promise.withResolvers();
  const timeout = setTimeout(delivery.resolve,5000);
  t.after(()=>clearTimeout(timeout));
  const {outbox,request,verify,counts} = await setup(t,{deliver:()=>delivery.promise});
  await request(email);
  assert.equal((await verify(outbox[0].code)).status,400);
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
  delivery.resolve();
  for (let i=0;i<3;i++) {
    t.mock.timers.tick(minute);
    await request(email);
  }
  assert.equal(outbox.length,3);
  const latest = outbox.at(-1).code;
  for (const {code} of outbox.slice(0,-1)) {
    if (code!==latest) assert.equal((await verify(code)).status,400);
  }
  cookie(await verify(latest));
});

test('concurrent verification and replay can create only one session, owner and trial',async t=>{
  const {outbox,request,verify,counts} = await setup(t);
  await request(email);
  const {code} = outbox[0];
  const race = await Promise.all([verify(code),verify(code)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[303,400]);
  assert.equal(race.find(r=>r.status===400).headers.get('set-cookie'),null);
  assert.equal((await verify(code)).status,400);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:1,members:0});
});

test('existing owners, teammates and pending invitations stay private and retain access',async t=>{
  const {db,outbox,get,post,request,verify,counts} = await setup(t);
  const owner = cookie(await post('/join',{invite:issueInvite(db),email,name,password}));
  const member = 'producer@example.test';
  const pending = 'engineer@example.test';
  async function invite(address) {
    const html = await (await post('/team/invite',{email:address},owner)).text();
    return html.match(/\/accept\/([a-f0-9]{64})/)[1];
  }
  const colleague = cookie(await post('/accept',{code:await invite(member),email:member,password}));
  const link = await invite(pending);
  const available = 'available@example.test';
  const generic = (await request(available)).replaceAll(available,'');
  for (const address of [email,member,pending]) {
    const result = await request(address);
    assert.equal(result.replaceAll(address,''),generic);
    assert.equal((await verify(outbox[0].code,{email:address})).status,400);
  }
  assert.equal(outbox.length,1);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:2,members:1});
  assert.equal((await get('/team',owner)).status,200);
  assert.equal((await get('/team',colleague)).status,200);
  cookie(await post('/accept',{code:link,email:pending,password}));
});

test('a team invitation issued after the trial email takes precedence over a valid code',async t=>{
  const {db,outbox,post,request,verify,counts} = await setup(t);
  const owner = cookie(await post('/join',{invite:issueInvite(db),email:'team@example.test',name,password}));
  await request(email);
  const invitation = await (await post('/team/invite',{email},owner)).text();
  const code = invitation.match(/\/accept\/([a-f0-9]{64})/)[1];
  assert.equal((await verify(outbox[0].code)).status,400);
  assert.equal((await post('/accept',{code,email,password})).status,303);
  assert.equal((await verify(outbox[0].code)).status,400);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:2,members:1});
});

test('an invitation redeemed before trial verification protects the new owner and their password',async t=>{
  const {db,outbox,post,request,verify,counts} = await setup(t);
  await request(email);
  const invited = {email,name:'Radio North',password:'invited owner passphrase'};
  cookie(await post('/join',{invite:issueInvite(db),...invited}));
  assert.equal((await verify(outbox[0].code)).status,400);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:1,members:0});
  assert.equal(db.prepare('SELECT name FROM stations').get().name,invited.name);
  assert.equal((await post('/login',{email,password})).status,401);
  cookie(await post('/login',{email,password:invited.password}));
});

test('an email delivery failure keeps the verification page generic and revokes the code',async t=>{
  const {outbox,request,verify,counts} = await setup(t,{deliver:async () => { throw new Error('Mailbox unavailable'); }});
  const html = await request(email);
  assert.doesNotMatch(html,/Mailbox unavailable/);
  assert.equal((await verify(outbox[0].code)).status,400);
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
});

// Supply production origins to the app but route every callback to this local test server.
async function relaySetup(t) {
  const calls = [];
  const ack = Promise.withResolvers();
  const trialFetch = async (url,options) => {
    calls.push({url,...options});
    if (options.method==='OPTIONS') return new Response(null,{headers:{allow:'OPTIONS, POST'}});
    return ack.promise;
  };
  const {base,request,...app} = await setup(t,{trialFetch});
  const html = await request(email);
  assert.deepEqual(calls.map(c=>c.method),['OPTIONS','POST']);
  for (const call of calls) {
    assert.equal(call.url,edisonIssuer+'/account/radio/trial');
    assert.equal(call.redirect,'error');
  }
  const body = JSON.parse(calls[1].body);
  assert.deepEqual(Object.keys(body),['ticket']);
  assert.match(body.ticket,/^[a-f0-9]{64}$/);
  assert.ok(!html.includes(body.ticket));
  const dispatch = (ticket=body.ticket,headers={}) => fetch(base+'/trial/dispatch',{
    method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({ticket}),
    redirect:'manual'
  });
  return {...app,calls,dispatch,ack,html};
}

test('EDISON claims a ticket once, then must confirm delivery before verification',async t=>{
  const {dispatch,ack,html,verify,counts} = await relaySetup(t);
  assert.equal((await dispatch(undefined,{origin:radioOrigin})).status,403);
  assert.equal((await dispatch('malformed')).status,403);
  const response = await dispatch();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const data = await response.json();
  assert.deepEqual(data,{email,code:data.code});
  assert.match(data.code,/^\d{8}$/);
  assert.ok(!html.includes(data.code));
  assert.equal((await dispatch()).status,403);
  assert.equal((await verify(data.code)).status,400);
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
  ack.resolve(new Response(null,{status:204}));
  const signup = await verify(data.code);
  cookie(signup);
  assert.match(signup.headers.get('set-cookie'),/Secure/);
  assert.deepEqual({...counts()},{workspaces:1,trials:1,sessions:1,members:0});
});

test('failed EDISON delivery invalidates a claimed code and offers a manual invitation for one minute',async t=>{
  const {dispatch,ack,verify,calls,get,counts} = await relaySetup(t);
  const {code} = await (await dispatch()).json();
  ack.resolve(new Response(null,{status:502}));
  assert.equal((await verify(code)).status,400);
  assert.match(await (await get('/trial')).text(),/action="\/trial\/request"/);
  assert.equal(calls.length,2);
  t.mock.timers.tick(minute);
  assert.match(await (await get('/trial')).text(),/action="\/trial"/);
  assert.equal(calls[2].method,'OPTIONS');
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
});

test('EDISON cannot claim an expired ticket and an unclaimed acknowledgement never activates a code',async t=>{
  const {dispatch,ack,get,counts} = await relaySetup(t);
  t.mock.timers.tick(30000);
  assert.equal((await dispatch()).status,403);
  ack.resolve(new Response(null,{status:204}));
  assert.match(await (await get('/trial')).text(),/action="\/trial\/request"/);
  assert.deepEqual({...counts()},{workspaces:0,trials:0,sessions:0,members:0});
});

test('when EDISON is unavailable the studio offers invitations and shares the readiness check',async t=>{
  const calls = [];
  const trialFetch = async (url,{method}) => {
    calls.push(method);
    if (calls.length===1) throw new Error('Offline');
    return new Response(null,{headers:{allow:'OPTIONS, GET'}});
  };
  const {get,post} = await setup(t,{trialFetch});
  for (let i=0;i<2;i++) {
    const pages = await Promise.all([get('/trial'),get('/trial'),post('/trial',{email})]);
    for (const response of pages) assert.match(await response.text(),/action="\/trial\/request"/);
    t.mock.timers.tick(minute);
  }
  assert.deepEqual(calls,['OPTIONS','OPTIONS']);
});
