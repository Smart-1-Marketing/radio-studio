import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase, issueInvite } from './db.js';
import { createResetSender, ownerRescue } from './recovery.js';

const origin = 'http://localhost:3100';
const ownerEmail = 'north@example.com', memberEmail = 'producer@example.com';
const password = 'original station password', nextPassword = 'replacement station password';

async function setup(t,sendReset) {
  const root = mkdtempSync(path.join(tmpdir(),'radio-recovery-'));
  const db = openDatabase(root);
  const server = createApp({db,origin,sendReset}).listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const get = (url,cookie='') => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,form,cookie='') => fetch(base+url,{
    method:'POST',headers:{cookie,origin},body:new URLSearchParams(form),redirect:'manual'
  });
  const cookie = response => {
    assert.equal(response.status,303);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const login = async email => cookie(await post('/login',{email,password}));
  const join = async email => cookie(await post('/join',{invite:issueInvite(db),email,name:'Studio',password}));
  const reset = (email,code) => post('/reset-password',{email,code,password:nextPassword});
  const backup = async session => extractCode(await post('/security',{password},session));
  const owner = await join(ownerEmail);
  const invitation = await post('/team/invite',{email:memberEmail},owner);
  const code = /\/accept\/([a-f0-9]{64})/.exec(await invitation.text())[1];
  const member = cookie(await post('/accept',{email:memberEmail,password,code}));
  return {db,get,post,join,login,owner,member,reset,backup};
}

async function extractCode(response) {
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const html = await response.text();
  assert.match(html,/Copy code/);
  return /id="review-link"[^>]*value="([a-f0-9-]+)"/.exec(html)[1];
}

test('backup codes rotate, work once, and end only the correct user’s sessions',async t => {
  const {db,get,post,login,owner,member,reset,backup} = await setup(t);
  const another = await login(ownerEmail);
  assert.equal((await get('/security')).headers.get('location'),'/login');
  assert.doesNotMatch(await (await get('/forgot-password')).text(),/Email me a reset code/);
  assert.equal((await post('/security',{password:'wrong'},owner)).status,401);
  const previous = await backup(owner);
  const code = await backup(owner);
  const memberCode = await backup(member);
  assert.ok(!(await (await get('/security',owner)).text()).includes(code));
  assert.equal(db.prepare('SELECT count(*) AS n FROM recovery_codes').get().n,2);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM recovery_codes').all()).includes(code.replaceAll('-','')));
  assert.equal((await reset(ownerEmail,previous)).status,400);
  assert.equal((await reset(memberEmail,code)).status,400);
  assert.equal((await post('/reset-password',{email:ownerEmail,code,password:'short'})).status,400);
  const race = await Promise.all([reset(ownerEmail,code),reset(ownerEmail,code)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,400]);
  for (const stale of [owner,another]) assert.equal((await get('/security',stale)).headers.get('location'),'/login');
  assert.equal((await get('/security',member)).status,200);
  assert.equal((await post('/login',{email:ownerEmail,password})).status,401);
  assert.equal((await post('/login',{email:ownerEmail,password:nextPassword})).status,303);
  assert.equal((await reset(memberEmail,memberCode)).status,200);
  assert.equal((await get('/security',member)).headers.get('location'),'/login');
});

test('owners can issue expiring reset codes only for their own teammates',async t => {
  const {db,get,post,join,login,owner,member,reset,backup} = await setup(t);
  const other = await join('south@example.com');
  const another = await login(memberEmail);
  const fallback = await backup(member);
  const form = {member:'1',recipient:memberEmail,password};
  const route = '/security/member';
  for (const denied of [member,other]) {
    assert.equal((await get(route+'?member=1',denied)).status,404);
    assert.equal((await post(route,form,denied)).status,404);
  }
  assert.match(await (await get(route+'?member=1',owner)).text(),/producer@example.com/);
  assert.equal((await post(route,{...form,password:'wrong'},owner)).status,401);
  assert.equal((await post(route,{...form,recipient:ownerEmail},owner)).status,404);
  const issue = async () => extractCode(await post(route,form,owner));
  const expired = await issue();
  db.exec("UPDATE recovery_codes SET expires=0 WHERE kind='owner'");
  assert.equal((await reset(memberEmail,expired)).status,400);
  const code = await issue();
  assert.equal((await reset(ownerEmail,code)).status,400);
  assert.equal((await reset(memberEmail,code)).status,200);
  assert.equal((await reset(memberEmail,fallback)).status,400);
  for (const stale of [member,another]) assert.equal((await get('/security',stale)).headers.get('location'),'/login');
  assert.equal((await get('/security',owner)).status,200);
  assert.equal((await post('/login',{email:memberEmail,password:nextPassword})).status,303);
});

test('email recovery uses private, short-lived codes, hides registration, and limits delivery',async t => {
  const outbox = [];
  const {db,get,post,owner,member,reset,backup} = await setup(t,message=>outbox.push(message));
  assert.equal(createResetSender({}),undefined);
  assert.match(await (await get('/forgot-password')).text(),/Email me a reset code/);
  const request = email => post('/forgot-password',{email});
  const unknown = 'unregistered@example.com';
  const absent = await (await request(unknown)).text();
  const known = await (await request(ownerEmail)).text();
  assert.equal(absent.replaceAll(unknown,''),known.replaceAll(ownerEmail,''));
  await request(ownerEmail);
  assert.equal(outbox.length,1);
  assert.equal(outbox[0].to,ownerEmail);
  assert.equal(outbox[0].url,origin+'/forgot-password');
  assert.ok(!known.includes(outbox[0].code));
  db.exec("UPDATE recovery_codes SET expires=0 WHERE kind='email'");
  assert.equal((await reset(ownerEmail,outbox[0].code)).status,400);
  const backupCode = await backup(owner);
  await request(ownerEmail);
  assert.equal((await reset(ownerEmail,outbox[1].code)).status,200);
  assert.equal((await reset(ownerEmail,backupCode)).status,400);
  await request(memberEmail);
  assert.equal(outbox[2].to,memberEmail);
  const signedIn = await post('/login',{email:ownerEmail,password:nextPassword});
  const current = signedIn.headers.get('set-cookie').split(';')[0];
  const [rescue,removal] = await Promise.all([
    post('/security/member',{member:'1',recipient:memberEmail,password:nextPassword},current),
    post('/team/remove',{member:'1'},current)
  ]);
  // Whatever the order of the concurrent requests, no code may survive removal.
  assert.ok([200,404].includes(rescue.status));
  assert.equal(removal.status,303);
  assert.equal(db.prepare('SELECT count(*) AS n FROM recovery_codes').get().n,0);
  assert.equal((await get('/security',member)).headers.get('location'),'/login');
  assert.equal((await reset(memberEmail,outbox[2].code)).status,400);
});

test('a delivery failure revokes the code and returns the same message',async t => {
  let failed;
  const {db,post,reset} = await setup(t,async message => {
    failed = message.code;
    throw new Error('Mail unavailable');
  });
  const response = await post('/forgot-password',{email:memberEmail});
  assert.equal(response.status,200);
  assert.match(await response.text(),/If that email is registered/);
  assert.ok(failed);
  assert.equal(db.prepare('SELECT count(*) AS n FROM recovery_codes').get().n,0);
  assert.equal((await reset(memberEmail,failed)).status,400);
});

test('service support can recover a verified owner by workspace and email',async t => {
  const {db,reset,get,owner,member} = await setup(t);
  assert.throws(()=>ownerRescue(db,'1',memberEmail),/match/);
  assert.throws(()=>ownerRescue(db,'2',ownerEmail),/match/);
  const previous = ownerRescue(db,'1',ownerEmail);
  const code = ownerRescue(db,'1',ownerEmail);
  const {expires,issued} = db.prepare("SELECT expires,issued FROM recovery_codes WHERE kind='support'").get();
  assert.equal(expires-issued,900000);
  assert.equal((await reset(ownerEmail,previous)).status,400);
  assert.equal((await reset(memberEmail,code)).status,400);
  assert.equal((await reset(ownerEmail,code)).status,200);
  assert.equal((await reset(ownerEmail,code)).status,400);
  assert.equal((await get('/',owner)).headers.get('location'),'/login');
  assert.equal((await get('/',member)).status,200);
});
