import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createApp } from './app.js';
import { openDatabase, token, digest } from './db.js';
import { dailyLimit } from './plans.js';

const origin='http://localhost:3100';
const homepage={text:'We roast coffee every morning. Open seven days a week.',url:'https://store.example.com/'};
const form={website:'store.example.com'};

async function studio(t,read=async()=>homepage) {
  const directory=mkdtempSync(path.join(tmpdir(),'studio-site-import-'));
  const db=openDatabase(directory);
  const calls=[];
  const readHomepage=async hostname=>{
    calls.push(hostname);
    return read(hostname);
  };
  const server=createApp({db,origin,readHomepage}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(directory,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  db.exec(`INSERT INTO stations VALUES(1,'North','north@example.test','',''),(2,'South','south@example.test','','');
    INSERT INTO members VALUES(1,1,'producer@example.test','','')`);
  function login(station,member=false) {
    const raw=token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(raw),station,Date.now()+300000);
    if (member) db.prepare('INSERT INTO member_sessions VALUES(?,1)').run(digest(raw));
    return 'radio_station_session='+raw;
  }
  const owner=login(1),member=login(1,true),other=login(2);
  const endpoint='http://127.0.0.1:'+server.address().port+'/research/site';
  const post=(fields=form,cookie=owner,site=origin)=>fetch(endpoint,{
    method:'POST',redirect:'manual',headers:{cookie,origin:site},body:new URLSearchParams(fields)
  });
  const usage=()=>['writing_usage','render_usage','extra_credits'].map(table=>
    db.prepare('SELECT * FROM '+table+' ORDER BY 1,2').all());
  return {db,calls,post,owner,member,other,usage};
}

test('website import accepts a hostname or HTTP(S) URL and sends only the hostname to the reader',async t=>{
  const {db,calls,post,member,usage}=await studio(t);
  // Import remains available even when the daily writing allowance is exhausted.
  db.prepare('INSERT INTO writing_usage VALUES(1,?,?)').run(new Date().toISOString().slice(0,10),dailyLimit);
  db.exec("INSERT INTO extra_credits VALUES(1,'writing',3)");
  const before=usage();
  for (const website of ['store.example.com','http://STORE.Example.com/offer?code=private#details',
    'https://store.example.com/account?email=private']) {
    const result=await post({website,client:'2',brief:'Private notes'},member);
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),homepage);
  }
  assert.deepEqual(calls,Array(3).fill('store.example.com'));
  assert.deepEqual(usage(),before);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,0);
});

test('sign-in, origin and trial checks happen before reading any homepage',async t=>{
  const {db,calls,post,owner}=await studio(t);
  const guest=await post(form,'');
  assert.equal(guest.status,303);
  assert.equal(guest.headers.get('location'),'/login');
  assert.equal((await post(form,owner,'https://other.example.com')).status,403);
  db.prepare('INSERT INTO trial_periods VALUES(1,?)').run(Date.now()-1);
  assert.equal((await post()).status,403);
  assert.deepEqual(calls,[]);
});

test('non-domain, ambiguous and disallowed website fields never reach the reader',async t=>{
  const {calls,post}=await studio(t);
  for (const fields of [{},{website:' '},{website:'A coffee shop'},{website:'http://localhost'},
    {website:'http://127.0.0.1'},{website:'file:///notes'},{website:'https://user:pass@store.example.com'},
    {website:'https://store.example.com:8443'},[['website','store.example.com'],['website','example.com']]]) {
    assert.equal((await post(fields)).status,400,JSON.stringify(fields));
  }
  assert.deepEqual(calls,[]);
});

test('failed imports return a safe message without spending credits',async t=>{
  const {calls,post,usage}=await studio(t,async()=>{throw new Error('private reader details');});
  const before=usage();
  const result=await post();
  assert.equal(result.status,502);
  const body=await result.json();
  assert.ok(body.error);
  assert.doesNotMatch(JSON.stringify(body),/private reader details/);
  assert.deepEqual(calls,['store.example.com']);
  assert.deepEqual(usage(),before);
});

test('access is rechecked after a homepage read if the member, session or trial changed',async t=>{
  let revoke;
  const {db,calls,post,owner,member,other}=await studio(t,async()=>{
    await setImmediate();
    db.exec(revoke);
    return homepage;
  });
  for (const [cookie,sql] of [
    [member,'DELETE FROM members WHERE id=1'],
    [owner,'UPDATE sessions SET expires=1 WHERE station=1'],
    [other,'INSERT INTO trial_periods VALUES(2,1)']
  ]) {
    revoke=sql;
    const response=await post(form,cookie);
    assert.equal(response.status,403);
    const body=await response.text();
    assert.ok(!body.includes(homepage.text) && !body.includes(homepage.url));
  }
  assert.equal(calls.length,3);
});

test('ten imports per minute are shared by teammates and isolated between workspaces',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {post,calls,owner,member,other}=await studio(t);
  for (let i=0;i<10;i++) assert.equal((await post(form,i%2?owner:member)).status,200);
  now+=59999;
  assert.equal((await post(form,member)).status,429);
  assert.equal((await post(form,owner)).status,429);
  assert.equal(calls.length,10);
  assert.equal((await post(form,other)).status,200);
  now+=2;
  assert.equal((await post(form,member)).status,200);
  assert.equal(calls.length,12);
});
