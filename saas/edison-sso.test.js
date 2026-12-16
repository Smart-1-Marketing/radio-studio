import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, issueInvite, openDatabase, token } from './db.js';
import { setOperator } from './operator.js';
import { ownerRescue } from './recovery.js';
import { createPairing, disconnectSuite } from './suite-store.js';

const audience = 'https://smart1-radio-workspaces-908y.onrender.com';
const issuer = 'https://smart1.agency';
const password = 'my studio passphrase';
const owner = {issuer,audience,email:'owner@example.test',subject:token()};
const member = {issuer,audience,email:'producer@example.test',subject:token()};
const sso = '/sso/edison/';
const verifierName = '__Host-radio_edison_verifier';
const sessionName = 'radio_station_session';

function cookie(response,name) {
  const header = response.headers.getSetCookie().find(line=>line.startsWith(name+'='));
  assert.ok(header,'Missing '+name);
  for (const flag of ['HttpOnly','Secure','SameSite=Lax','Path=/']) assert.ok(header.includes(flag));
  assert.doesNotMatch(header,/Domain=/i);
  return header.split(';')[0];
}

function redirected(response,to) {
  assert.equal(response.status,303);
  assert.equal(response.headers.get('location'),to);
}

function denied(response) {
  assert.equal(response.status,303);
  assert.match(response.headers.get('location'),/^\/(login|security)\?edison=failed$/);
  assert.doesNotMatch(response.headers.getSetCookie().join(' '),/radio_station_session=[a-f0-9]/);
}

async function studio(t,origin=audience) {
  const root = mkdtempSync(path.join(tmpdir(),'radio-signin-'));
  const db = openDatabase(root);
  const exchanges = [], codes = new Map();
  // Stub only the back-channel request. Leave codes reusable to check Radio's own replay protection.
  async function edisonFetch(url,opts) {
    const {code,verifier} = JSON.parse(opts.body);
    exchanges.push({url,opts,code,verifier});
    const approval = codes.get(code);
    if (approval?.challenge!==digest(verifier)) return new Response(null,{status:400});
    return approval.issue();
  }
  const server = createApp({db,origin,edisonFetch}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = (url,cookie='')=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,form={},cookie='',site=origin)=>fetch(base+url,{
    method:'POST',headers:{cookie,origin:site},body:new URLSearchParams(form),redirect:'manual'
  });
  const join = async email=>cookie(await post('/join',{invite:issueInvite(db),name:'Station',email,password}),sessionName);
  const local = await join(owner.email);
  async function invite() {
    const invitation = await post('/team/invite',{email:member.email},local);
    const code = /\/accept\/([a-f0-9]{64})/.exec(await invitation.text())[1];
    return cookie(await post('/accept',{email:member.email,password,code}),sessionName);
  }

  const keys = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(keys.publicKey.export({format:'jwk'}).x,'base64url').toString('hex');
  const binding = {association:token(),location:'selling-location',contact:'customer',offers:[]};
  let timestamp = Date.now();
  async function send(fields,key=keys.privateKey) {
    const body = JSON.stringify({...binding,timestamp:++timestamp,...fields});
    const signature = sign(null,Buffer.from(body),key).toString('hex');
    return fetch(base+'/edison/v1',{method:'POST',body,
      headers:{'Content-Type':'application/json','X-Edison-Signature':signature}});
  }
  async function pair(enabled=true,repair=false,station=1) {
    if (repair) binding.association = token();
    const code = createPairing(db,station,repair);
    const {email} = db.prepare('SELECT email FROM stations WHERE id=?').get(station);
    const customer = station===1 ? {} : {association:token(),contact:'customer-'+station};
    const result = await send({...customer,op:'pair',code,publicKey,email,edisonSignIn:enabled});
    assert.equal(result.status,200);
  }
  const read = (edisonSignIn,extra={},key)=>send({op:'read',station:1,edisonSignIn,...extra},key);

  async function begin(session='',identity=owner) {
    const response = session ? await post(sso+'link',{password},session) : await post(sso+'start');
    assert.equal(response.status,303);
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    const proof = cookie(response,verifierName);
    const verifier = proof.slice(verifierName.length+1);
    assert.match(verifier,/^[a-f0-9]{64}$/);
    const challenge = digest(verifier);
    redirected(response,issuer+'/account/radio?challenge='+challenge);
    const code = token();
    const issue = typeof identity==='function' ? identity : ()=>Response.json(identity);
    codes.set(code,{challenge,issue});
    const callback = (current=session,browser=proof,value=code)=>
      get(sso+'callback?code='+value,[current,browser].filter(Boolean).join('; '));
    return {callback,code,proof,verifier};
  }
  async function link(session=local,identity=owner) {
    redirected(await (await begin(session,identity)).callback(),'/security?edison=linked');
  }
  async function login(identity=owner) {
    const result = await (await begin('',identity)).callback();
    redirected(result,'/');
    return cookie(result,sessionName);
  }
  return {db,get,post,join,local,invite,pair,read,begin,link,login,exchanges};
}

test('only a signed current pairing or sync enables EDISON on the production origin',async t=>{
  const {get,post,local,join,pair,read} = await studio(t);
  assert.doesNotMatch(await (await get('/login')).text(),/sso\/edison/);
  assert.equal((await post(sso+'start')).status,403);
  await pair(false);
  const other = await join('other@example.test');
  assert.equal((await read(true,{},generateKeyPairSync('ed25519').privateKey)).status,403);
  assert.equal((await post(sso+'link',{password},local)).status,403);
  assert.equal((await read(true)).status,200);
  assert.equal((await read(false,{timestamp:Date.now()-60000})).status,409);
  for (const [url,session,action] of [['/login','','start'],['/security',local,'link']]) {
    const response = await get(url,session);
    assert.match(response.headers.get('content-security-policy'),/form-action 'self' https:\/\/smart1\.agency/);
    assert.ok((await response.text()).includes('action="'+sso+action+'"'));
  }
  assert.doesNotMatch((await get('/join')).headers.get('content-security-policy'),/smart1\.agency/);
  assert.doesNotMatch(await (await get('/security',other)).text(),/sso\/edison/);
  assert.equal((await post(sso+'link',{password},other)).status,403);
  const preview = await studio(t,'https://studio.example.test');
  await preview.pair();
  assert.doesNotMatch(await (await preview.get('/login')).text(),/sso\/edison/);
  assert.equal((await preview.post(sso+'link',{password},preview.local)).status,403);
});

test('EDISON sign-in needs a password-confirmed link, keeps member permissions and expires in an hour',async t=>{
  const {db,get,post,local,invite,pair,begin,link,login,exchanges} = await studio(t);
  await pair();
  const producer = await invite();
  denied(await (await begin('',owner)).callback());
  denied(await (await begin(producer,owner)).callback());
  assert.equal((await post(sso+'link',{password:'wrong'},producer)).status,401);
  for (const action of ['start','link','unlink']) {
    assert.equal((await post(sso+action,{password},action==='start'?'':producer,'https://other.test')).status,403);
  }
  assert.equal((await post(sso+'start',{},local)).status,409);
  await link(producer,member);
  assert.match(await (await get('/security',producer)).text(),/action="\/sso\/edison\/unlink"/);
  assert.doesNotMatch(await (await get('/security',local)).text(),/sso\/edison\/unlink/);
  const session = await login({...member,role:'owner',station:99});
  assert.match(await (await get('/team',session)).text(),/producer@example.test \(you\)/);
  assert.equal((await post('/team/invite',{email:'someone@example.test'},session)).status,403);
  assert.equal((await get('/admin',session)).status,403);
  assert.equal((await get('/billing',session)).status,403);
  const {url,opts,code,verifier} = exchanges.at(-1);
  assert.equal(url,issuer+'/account/radio/exchange');
  assert.equal(opts.method,'POST');
  assert.equal(opts.redirect,'error');
  assert.ok(opts.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(opts.body),{code,verifier});
  assert.equal(new Headers(opts.headers).has('cookie'),false);
  assert.equal(db.prepare('SELECT count(*) n FROM members').get().n,1);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(3600000);
  redirected(await get('/security',session),'/login');
  assert.equal((await get('/security',producer)).status,200);
});

test('one EDISON subject cannot claim a second workspace by changing its email',async t=>{
  const {get,post,pair,join,local,link,begin,login} = await studio(t);
  const second = {...owner,email:'second@example.test'};
  const other = await join(second.email);
  await pair();
  await pair(true,false,2);
  await link();
  await post('/spots',{title:'Private spot',brief:'First station'},local);
  denied(await (await begin(other,second)).callback());
  denied(await (await begin('',second)).callback());
  const independent = {...second,subject:token()};
  await link(other,independent);
  assert.equal((await get('/spots/1',await login(independent))).status,404);
  assert.equal((await get('/spots/1',await login())).status,200);
});

test('authorization is single-use and bound to the initiating browser and current Radio session',async t=>{
  const {get,post,local,pair,begin,exchanges} = await studio(t);
  await pair();
  const other = cookie(await post('/login',{email:owner.email,password}),sessionName);
  denied(await (await begin(local)).callback(other));
  denied(await (await begin(local)).callback(''));
  const expired = await begin(local);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(11*60000);
  denied(await expired.callback());
  const abandoned = await begin(local);
  await post('/logout',{},local);
  denied(await abandoned.callback());
  const active = await begin(other);
  denied(await active.callback(other,''));
  const count = exchanges.length;
  const results = await Promise.all([active.callback(),active.callback()]);
  assert.equal(exchanges.length,count+1);
  assert.equal(results.filter(r=>r.headers.get('location')==='/security?edison=linked').length,1);
  denied(await active.callback());
  const first = await begin(), second = await begin();
  denied(await first.callback('',second.proof));
  denied(await (await begin()).callback(other));
  const fresh = await begin();
  const signedIn = await fresh.callback();
  redirected(signedIn,'/');
  assert.equal(signedIn.headers.get('cache-control'),'no-store');
  assert.equal(signedIn.headers.get('referrer-policy'),'no-referrer');
  assert.ok(signedIn.headers.getSetCookie().some(line=>line.startsWith(verifierName+'=;')));
  denied(await fresh.callback());
  assert.equal((await get('/security',cookie(signedIn,sessionName))).status,200);
});

test('untrusted claims, malformed responses and failed exchanges never create a session',async t=>{
  const {get,local,pair,link,begin,login} = await studio(t);
  await pair();
  await link();
  for (const identity of [
    {...owner,audience:'https://preview.example.test'}, {...owner,issuer:'https://other.test'},
    {...owner,subject:token()}, {...owner,subject:''}, {...owner,email:member.email},
    ()=>new Response('malformed'), ()=>Response.json(owner,{status:503}), ()=>{throw new Error('Timeout');}
  ]) {
    const {callback} = await begin('',identity);
    denied(await callback());
    denied(await callback());
  }
  const {callback} = await begin();
  denied(await callback('',undefined,'bad&next=https://other.test'));
  const signedIn = await login();
  assert.equal((await get('/billing',signedIn)).status,200);
  assert.equal((await get('/security',local)).status,200);
});

test('callbacks honor trust changes during exchange and cannot bypass trial limits',async t=>{
  const {db,get,post,local,pair,begin,link,login} = await studio(t);
  await pair();
  const pending = await begin(local,async()=>{
    await pair(true,true);
    return Response.json(owner);
  });
  denied(await pending.callback());
  await link();
  const loginAttempt = await begin('',async()=>{
    await post(sso+'unlink',{password},local);
    return Response.json(owner);
  });
  denied(await loginAttempt.callback());
  await link();
  db.exec('UPDATE trial_periods SET ends=0 WHERE station=1');
  const session = await login();
  assert.equal((await get('/billing',session)).status,200);
  assert.equal((await post('/spots',{title:'Test',brief:'Test'},session)).status,403);
  redirected(await post(sso+'unlink',{password},session),'/login?edison=unlinked');
  redirected(await get('/',session),'/login');
  assert.equal((await get('/',local)).status,200);
});

test('unlinking and removing a member revoke only that person’s linked sessions',async t=>{
  const {get,post,pair,invite,local,link,login,begin} = await studio(t);
  await pair();
  const producer = await invite();
  await link();
  await link(producer,member);
  const ownerSSO = await login(), memberSSO = await login(member);
  assert.equal((await post(sso+'unlink',{password:'wrong'},local)).status,401);
  assert.equal((await get('/security',ownerSSO)).status,200);
  redirected(await post(sso+'unlink',{password},local),'/security?edison=unlinked');
  redirected(await get('/',ownerSSO),'/login');
  denied(await (await begin()).callback());
  assert.equal((await get('/',local)).status,200);
  assert.equal((await get('/',memberSSO)).status,200);
  assert.equal((await post('/team/remove',{member:1},local)).status,303);
  redirected(await get('/',memberSSO),'/login');
  await invite();
  denied(await (await begin('',member)).callback());
});

test('password resets, operator grants and workspace trust changes invalidate existing links',async t=>{
  const {db,get,post,pair,read,link,login,local,begin} = await studio(t);
  await pair();
  let session = local;
  for (const revoke of [
    async()=>{assert.equal((await read(false)).status,200); await read(true);},
    async()=>{assert.equal((await read()).status,200); await read(true);},
    ()=>pair(true,true),
    ()=>{disconnectSuite(db,1); return pair();},
    async()=>{
      setOperator(db,1,owner.email,true);
      session = cookie(await post('/login',{email:owner.email,password}),sessionName);
      assert.equal((await post(sso+'link',{password},session)).status,403);
      setOperator(db,1,owner.email,false);
    },
    async()=>{
      const code = ownerRescue(db,'1',owner.email);
      assert.equal((await post('/reset-password',{email:owner.email,code,password:'updated passphrase'})).status,200);
    }
  ]) {
    await link(session);
    const active = await login();
    await revoke();
    redirected(await get('/',active),'/login');
    denied(await (await begin()).callback());
  }
});
