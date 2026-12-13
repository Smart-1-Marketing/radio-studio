import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digest, issueInvite, openDatabase } from './db.js';
import { createApp } from './app.js';
import { approveRequest } from './plans.js';

const day = 86400000;
const login = {email:'owner@example.test',password:'test station passphrase'};
const session = response => response.headers.get('set-cookie').split(';')[0];
const draft = {title:'Drive time',brief:'Morning coffee'};

async function workspace(t, providers = {}) {
  // Exercise the refresh at exactly midnight UTC without waiting on the clock.
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,0,1,23,59)});
  const root = mkdtempSync(path.join(tmpdir(),'radio-plans-'));
  const db = openDatabase(root);
  db.prepare('INSERT INTO stations VALUES (1,?,?,?,?)').run('Legacy','legacy@example.test','','');
  const legacy = '1'.repeat(64);
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(legacy),1,Date.now()+day);
  const origin = 'http://localhost:3100';
  const server = createApp({db,origin,...providers}).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = (url,cookie='') => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,form,cookie='') => fetch(base+url,{
    method:'POST',headers:{origin,cookie},body:new URLSearchParams(form),redirect:'manual'
  });
  const join = await post('/join',{...login,name:'New station',invite:issueInvite(db)});
  assert.equal(join.status,303);
  return {db,post,get,owner:session(join),legacy:'radio_station_session='+legacy};
}

test('only new workspaces get a 15-day trial, then read access until activation', async t => {
  const {db,get,post,legacy,owner} = await workspace(t,{renderVoice:async()=>Buffer.from('take')});
  assert.equal(db.prepare('SELECT count(*) n FROM trial_periods').get().n,1);
  assert.equal(db.prepare('SELECT ends FROM trial_periods WHERE station=2').get().ends,Date.now()+15*day);
  assert.match(await (await get('/usage',legacy)).text(),/No trial deadline/);
  assert.equal((await post('/spots',draft,legacy)).status,303);
  assert.equal((await get('/usage')).headers.get('location'),'/login');
  const overview = await (await get('/usage',owner)).text();
  assert.match(overview,/15-day trial/);
  assert.match(overview,/midnight UTC/);
  assert.match(overview,/128 MiB/);
  assert.match(overview,/provider is not connected/);
  assert.equal((await post('/usage/request',{kind:'writing'},owner)).status,503);
  const manual = (await post('/spots',draft,owner)).headers.get('location');
  assert.equal((await post(manual+'/options',{advertiser:'Cafe'},owner)).status,503);
  assert.equal(db.prepare('SELECT count(*) n FROM writing_usage').get().n,0);

  t.mock.timers.tick(15*day-1);
  const renewed = session(await post('/login',login));
  const client = (await post('/clients',{name:'Cafe'},renewed)).headers.get('location');
  const spot = (await post('/spots',draft,renewed)).headers.get('location');
  assert.equal((await post(spot+'/script',{version:1,script:'Fresh roast.'},renewed)).status,303);
  assert.equal((await post(spot+'/render',{version:2,take:''},renewed)).status,303);
  const take = db.prepare('SELECT id FROM takes').get().id;
  assert.equal((await post(spot+'/share',{version:2,take},renewed)).status,303);
  const {review} = db.prepare('SELECT review FROM takes').get();
  assert.equal((await post('/usage/request',{kind:'render'},renewed)).status,303);

  t.mock.timers.tick(1);
  for (const url of ['/spots','/clients',client,spot+'/script',spot+'/versions',spot+'/audio',
    spot+'/render',spot+'/options',spot+'/share','/team/invite','/usage/request']) {
    assert.equal((await post(url,{...draft,kind:'writing'},renewed)).status,403,url);
  }
  const html = await (await get(spot,renewed)).text();
  assert.match(html,/Fresh roast\./);
  assert.match(html,/Download recording/);
  assert.doesNotMatch(html,/Save script|Record with microphone|Start a new version|Attach spot/);
  assert.doesNotMatch(await (await get('/',renewed)).text(),/href="\/spots\/new"/);
  const profile = await (await get(client,renewed)).text();
  assert.match(profile,/Cafe/);
  assert.doesNotMatch(profile,/Edit client details|Start a spot/);
  assert.equal(await (await get(spot+'/audio',renewed)).text(),'take');
  assert.match((await get(spot+'/audio?download=1',renewed)).headers.get('content-disposition'),/attachment.*\.mp3/);
  assert.equal((await post(spot+'/revoke',{version:2,take,review},renewed)).status,303);
  assert.equal((await get('/review/'+review)).status,404);
  const expired = await (await get('/usage',renewed)).text();
  assert.match(expired,/1 voice attempt/);
  assert.match(expired,/<dt>Clients<\/dt><dd>1<\/dd>/);
  assert.match(expired,/<dt>Spots &amp; versions<\/dt><dd>2<\/dd>/);
  assert.match(expired,/<dt>Recordings<\/dt><dd>1<\/dd>/);
  assert.match(expired,/aria-label="Audio storage used" value="4"/);
  assert.doesNotMatch(expired,/Request 5 extra/);
  const pack = db.prepare("SELECT id FROM plan_requests WHERE kind='render'").get();
  assert.throws(()=>approveRequest(db,pack.id),{status:409});
  assert.equal((await post('/usage/request',{kind:'activate'},renewed)).status,303);
  const request = db.prepare("SELECT id FROM plan_requests WHERE kind='activate' AND station=2").get();
  assert.equal(approveRequest(db,request.id),true);
  assert.equal(approveRequest(db,request.id),false);
  assert.equal(db.prepare('SELECT * FROM trial_periods WHERE station=2').get(),undefined);
  assert.equal(approveRequest(db,pack.id),true);
  assert.equal((await post('/spots',draft,renewed)).status,303);
  assert.equal((await post('/logout',{},renewed)).status,303);
});

for (const kind of ['writing','render']) test(kind+' limits are shared, with one-time grants and daily refresh', async t => {
  let calls = 0;
  const fail = async () => { calls++; throw new Error('provider failure'); };
  const {db,get,post,owner,legacy} = await workspace(t,{writeScripts:fail,renderVoice:fail});
  const email = 'member@example.test';
  const invite = await (await post('/team/invite',{email},owner)).text();
  const code = invite.match(/\/accept\/([a-f0-9]{64})/)[1];
  const member = session(await post('/accept',{code,email,password:login.password}));
  const dashboard = async cookie => (await get('/usage',cookie)).text();
  assert.doesNotMatch(await dashboard(member),/action="\/usage\/request"/);
  assert.equal((await post('/usage/request',{kind},member)).status,403);
  assert.equal((await post('/usage/request',{kind:'unknown'},owner)).status,400);

  const spot = (await post('/spots',draft,owner)).headers.get('location');
  await post(spot+'/script',{version:1,script:'Coffee.'},owner);
  const generate = (cookie,url=spot) => kind==='writing'
    ? post(url+'/options',{advertiser:'Cafe'},cookie)
    : post(url+'/render',{version:2,take:''},cookie);
  const providerCalls = kind==='writing' ? 3 : 1;
  const table = kind==='writing' ? 'writing_usage' : 'render_usage';
  db.prepare('INSERT INTO '+table+' VALUES (2,?,9)').run('2030-01-01');
  const balance = () => db.prepare('SELECT balance FROM extra_credits WHERE station=2 AND kind=?').get(kind).balance;
  const used = () => db.prepare('SELECT count FROM '+table+' WHERE station=2 AND day=?').get(new Date().toISOString().slice(0,10)).count;
  assert.match(await dashboard(member),/Running low/);
  assert.match(await (await get(spot,member)).text(),/1 left/);
  assert.equal((await generate(member)).status,502);
  assert.equal((await generate(owner)).status,429);
  assert.equal(used(),10);
  assert.equal(calls,providerCalls);
  assert.match(await dashboard(owner),/Limit reached/);
  const next = (await post('/spots',draft,member)).headers.get('location');
  assert.equal((await post(next+'/script',{version:1,script:'Manual draft.'},member)).status,303);

  for (let i=0; i<2; i++) assert.equal((await post('/usage/request',{kind,station:'1',amount:'999'},owner)).status,303);
  const requests = db.prepare('SELECT id,station FROM plan_requests WHERE kind=? AND approved IS NULL').all(kind);
  assert.equal(requests.length,1);
  assert.equal(requests[0].station,2);
  assert.match(await dashboard(owner),/Request pending approval/);
  assert.equal(approveRequest(db,requests[0].id),true);
  assert.equal(approveRequest(db,requests[0].id),false);
  assert.equal(balance(),5);
  assert.match(await dashboard(member),/10 used today · 5 extra left/);
  assert.doesNotMatch(await dashboard(legacy),/5 extra left/);
  assert.equal((await get(spot,legacy)).status,404);
  assert.equal((await generate(member)).status,502);
  assert.equal(used(),11);
  assert.equal(balance(),4);

  t.mock.timers.tick(60000);
  assert.equal((await generate(owner)).status,502);
  assert.equal(used(),1);
  assert.equal(balance(),4);
  assert.match(await dashboard(owner),/1 used today · 4 extra left/);
  db.prepare('UPDATE '+table+' SET count=10 WHERE station=2 AND day=?').run('2030-01-02');
  for (let i=0; i<3; i++) assert.equal((await generate(owner)).status,502);
  const last = await Promise.all([generate(owner),generate(member,next)]);
  assert.deepEqual(last.map(r=>r.status).sort(),[429,502]);
  assert.equal((await generate(member)).status,429);
  assert.equal(used(),14);
  assert.equal(balance(),0);
  assert.equal(calls,7*providerCalls);
});
