import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, issueInvite, openDatabase } from './db.js';
import { setOperator } from './operator.js';

const origin = 'http://localhost:3100';
const email = 'broadcaster+fm@example.test';
const owner = 'studio@example.test';
const password = 'private local passphrase';
const day = 86400000;

async function setup(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,0,1,12)});
  const dir = mkdtempSync(path.join(tmpdir(),'radio-trial-requests-'));
  const db = openDatabase(dir);
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const request = (url,fields,cookie='',site=origin) => fetch(base+url,{
    headers:{origin:site,cookie},redirect:'manual',
    ...(fields && {method:'POST',body:new URLSearchParams(fields)})
  });
  const join = (invite,email) => request('/join',{invite,email,password,name:'Station'});
  const ask = email => request('/trial/request',{email});
  const account = await join(issueInvite(db),owner);
  assert.equal(account.status,303);
  setOperator(db,1,owner,true);
  let admin;
  async function signIn() {
    admin = (await request('/login',{email:owner,password})).headers.get('set-cookie').split(';')[0];
  }
  await signIn();
  const dashboard = async()=> (await request('/admin',null,admin)).text();
  const decide = (id,action='approve') => request('/admin/trial/'+action,{id},admin);
  const pending = () => db.prepare('SELECT * FROM trial_requests ORDER BY id').all();
  return {db,admin,signIn,request,ask,join,dashboard,decide,pending};
}

test('manual trial fallback keeps requests private and issues a single address-bound invitation',async t=>{
  const {db,admin,request,ask,join,dashboard,decide,pending} = await setup(t);
  assert.match(await (await request('/trial')).text(),/action="\/trial\/request"/);
  assert.equal((await request('/trial/request',{email},'','https://elsewhere.test')).status,403);
  for (const invalid of ['<script>@example.test','a@x.test\nBCC:b@y.test','a@-example.test','a@@example.test'])
    assert.equal((await ask(invalid)).status,400);
  assert.equal(pending().length,0);
  const first = await ask(' '+email.toUpperCase()+' ');
  assert.equal(first.status,200);
  assert.equal(first.headers.get('set-cookie'),null);
  const html = await first.text();
  assert.ok(!html.includes(email));
  assert.match(html,/href="\/join"/);
  assert.match(html,/href="\/demo"/);
  const [row] = pending();
  assert.equal(row.email,email);
  assert.equal(row.expires,Date.now()+7*day);
  t.mock.timers.tick(day);
  assert.equal(await (await ask(email)).text(),html);
  assert.equal(await (await ask(owner)).text(),html);
  assert.deepEqual(pending(),[row]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stations').get().n,1);
  const page = await dashboard();
  assert.ok(page.includes(email));
  assert.match(page,/unverified/);
  assert.match(page,/action="\/admin\/trial\/approve"/);
  assert.match(page,/action="\/admin\/trial\/dismiss"/);
  const other = await join(issueInvite(db),'other@example.test');
  const cookie = other.headers.get('set-cookie').split(';')[0];
  for (const action of ['approve','dismiss']) {
    const url = '/admin/trial/'+action;
    assert.equal((await request(url,{id:row.id})).headers.get('location'),'/login');
    assert.equal((await request(url,{id:row.id},cookie)).status,403);
    assert.equal((await request(url,{id:row.id},admin,'https://elsewhere.test')).status,403);
    assert.equal((await decide('1.0',action)).status,400);
  }
  const approved = await decide(row.id);
  assert.equal(approved.headers.get('cache-control'),'no-store');
  const invite = await approved.text();
  assert.ok(invite.includes(email));
  const code = invite.match(/\/join\s+([a-f0-9]{64})/)[1];
  assert.deepEqual(pending(),[]);
  assert.equal((await decide(row.id)).headers.get('location'),'/admin?result=closed');
  assert.equal((await dashboard()).includes(code),false);
  assert.equal(db.prepare('SELECT email FROM trial_invitations WHERE hash=?').get(digest(code)).email,email);
  assert.equal((await join(code,'different@example.test')).status,403);
  const registered = await join(code,email.toUpperCase());
  assert.equal(registered.headers.get('location'),'/start?from=trial');
  assert.equal(db.prepare('SELECT ends FROM trial_periods WHERE station=3').get().ends,Date.now()+15*day);
  assert.equal((await join(code,email)).status,403);
  assert.equal(db.prepare('SELECT count(*) AS n FROM trial_invitations').get().n,0);
});

test('dismissed, expired, stale and superseded trial requests cannot grant access',async t=>{
  const {db,signIn,ask,join,dashboard,decide,pending} = await setup(t);
  await ask(email);
  const [first] = pending();
  assert.equal((await decide(first.id,'dismiss')).headers.get('location'),'/admin?result=dismissed');
  await ask(email);
  assert.equal((await decide(first.id)).headers.get('location'),'/admin?result=closed');
  const [second] = pending();
  t.mock.timers.tick(7*day);
  await signIn();
  assert.ok(!(await dashboard()).includes(email));
  assert.equal((await decide(second.id)).headers.get('location'),'/admin?result=closed');
  assert.equal(db.prepare('SELECT count(*) AS n FROM invites').get().n,0);
  const issue = async()=>{
    await ask(email);
    const response = await decide(pending()[0].id);
    return (await response.text()).match(/\/join\s+([a-f0-9]{64})/)[1];
  };
  const old = await issue();
  const current = await issue();
  assert.equal((await join(old,email)).status,403);
  assert.equal((await join(old,'different@example.test')).status,403);
  t.mock.timers.tick(7*day);
  assert.equal((await join(current,email)).status,403);
});

test('team invitations take priority before operator review and before signup',async t=>{
  const {admin,request,ask,join,dashboard,decide,pending} = await setup(t);
  const second = 'second@example.test';
  const html = await (await ask(email)).text();
  await ask(second);
  const [first,other] = pending();
  const code = (await (await decide(first.id)).text()).match(/\/join\s+([a-f0-9]{64})/)[1];
  for (const address of [email,second]) {
    assert.equal((await request('/team/invite',{email:address},admin)).status,200);
    assert.equal(await (await ask(address)).text(),html);
  }
  assert.deepEqual(pending(),[other]);
  assert.ok(!(await dashboard()).includes(second));
  assert.equal((await decide(other.id)).headers.get('location'),'/admin?result=closed');
  assert.equal((await join(code,email)).status,403);
});

test('anonymous trial requests have service-wide limits and a bounded lifetime',async t=>{
  const {db,ask,pending} = await setup(t);
  for (let i=0;i<10;i++) assert.equal((await ask(email)).status,200);
  assert.equal((await ask('new@example.test')).status,429);
  assert.equal(pending().length,1);
  const insert = db.prepare('INSERT INTO trial_requests(email,created,expires) VALUES (?,?,?)');
  for (let i=1;i<200;i++) insert.run(i+'@example.test',Date.now(),Date.now()+day);
  t.mock.timers.tick(61_000);
  for (const address of [email,owner,'new@example.test']) assert.equal((await ask(address)).status,503);
  t.mock.timers.tick(7*day);
  assert.equal((await ask('new@example.test')).status,200);
  assert.equal(pending().length,1);
});
