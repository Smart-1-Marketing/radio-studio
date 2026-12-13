import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, digest, issueInvite } from './db.js';
import { createApp } from './app.js';

const password = 'radio team passphrase';
const email = 'producer@example.com';

function cookie(response) {
  assert.equal(response.status,303);
  return response.headers.get('set-cookie').split(';')[0];
}

async function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(),'radio-team-'));
  const db = openDatabase(root);
  const origin = 'http://localhost:3100';
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const get = (url,cookie='') => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,form,cookie='') => fetch(base+url,{
    method:'POST',headers:{origin,cookie},body:new URLSearchParams(form),redirect:'manual'
  });
  const join = async name => cookie(await post('/join',{invite:issueInvite(db),name,email:name+'@example.com',password}));
  async function invite(owner, address=email) {
    const result = await post('/team/invite',{email:address},owner);
    assert.equal(result.status,200);
    const html = await result.text();
    assert.match(html,/Copy invite link/);
    const code = /http:\/\/localhost:3100\/accept\/([0-9a-f]{64})/.exec(html)[1];
    assert.ok(db.prepare('SELECT 1 FROM team_invites WHERE hash=?').get(digest(code)));
    return code;
  }
  return {db,get,post,join,invite};
}

test('teammates have independent sign-ins and share work until the owner removes them', async t => {
  const {db,get,post,join,invite} = await setup(t);
  const owner = await join('North');
  const other = await join('South');
  assert.equal((await get('/team')).headers.get('location'),'/login');
  assert.equal((await post('/team/invite',{email:'north@example.com'},other)).status,409);
  assert.equal((await post('/team/invite',{email:'invalid'},owner)).status,400);
  const elsewhere = await invite(other);
  const code = await invite(owner,'  PRODUCER@example.com  ');
  const acceptance = await (await get('/accept/'+code)).text();
  assert.match(acceptance,/Join North/);
  assert.ok(!acceptance.includes(email));
  assert.equal((await post('/accept',{code,email:'wrong@example.com',password})).status,403);
  assert.equal((await post('/accept',{code,email,password:'short'})).status,400);
  const attempts = await Promise.all([1,2].map(() => post('/accept',{code,email,password})));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[303,403]);
  const member = cookie(attempts.find(r=>r.status===303));
  const again = cookie(await post('/login',{email:email.toUpperCase(),password}));
  assert.equal((await post('/join',{invite:issueInvite(db),name:'East',email,password})).status,409);
  assert.equal((await post('/team/invite',{email},other)).status,409);
  assert.equal((await post('/clients',{name:'Owner client'},owner)).status,303);
  assert.match(await (await get('/clients',member)).text(),/Owner client/);
  const spot = (await post('/spots',{title:'Coffee spot',brief:'Coffee on sale'},again)).headers.get('location');
  assert.match(await (await get(spot,owner)).text(),/Coffee spot/);
  assert.equal((await get(spot,other)).status,404);
  const id = db.prepare('SELECT id FROM members WHERE email=?').get(email).id;
  const pending = await invite(owner,'sales@example.com');
  const inviteId = db.prepare('SELECT id FROM team_invites WHERE hash=?').get(digest(pending)).id;
  const team = await (await get('/team',owner)).text();
  assert.ok(team.includes('/security/member?member='+id));
  assert.ok(team.includes('sales@example.com') && !team.includes(pending));
  assert.doesNotMatch(await (await get('/team',member)).text(),/Manage access|Create invite link|sales@example.com/);
  assert.equal((await post('/team/invite',{email:'test@example.com'},member)).status,403);
  assert.equal((await post('/team/revoke',{invite:inviteId},member)).status,403);
  assert.equal((await post('/team/remove',{member:id},member)).status,403);
  assert.equal((await post('/team/remove',{member:id},other)).status,404);
  assert.equal((await post('/team/remove',{member:id},owner)).status,303);
  for (const session of [member,again]) assert.equal((await get('/',session)).headers.get('location'),'/login');
  assert.equal((await post('/login',{email,password})).status,401);
  assert.equal((await post('/accept',{code:elsewhere,email,password})).status,403);
  assert.equal((await get(spot,owner)).status,200);
});

test('replacing, revoking and expiring invitations invalidate their private links', async t => {
  const {db,get,post,join,invite} = await setup(t);
  const owner = await join('North');
  const other = await join('South');
  const replaced = await invite(owner);
  const revoked = await invite(owner);
  const id = db.prepare('SELECT id FROM team_invites WHERE hash=?').get(digest(revoked)).id;
  assert.equal((await post('/team/revoke',{invite:id},other)).status,404);
  assert.equal((await get('/accept/'+revoked)).status,200);
  assert.equal((await post('/team/revoke',{invite:id},owner)).status,303);
  const expired = await invite(owner);
  db.prepare('UPDATE team_invites SET expires=0 WHERE hash=?').run(digest(expired));
  for (const code of [replaced,revoked,expired]) {
    assert.equal((await get('/accept/'+code)).status,403);
    assert.equal((await post('/accept',{code,email,password})).status,403);
  }
});

test('trial expiry blocks new teammates but still allows owners to revoke access', async t => {
  const {db,get,post,join,invite} = await setup(t);
  const owner = await join('North');
  const active = await invite(owner);
  const session = cookie(await post('/accept',{code:active,email,password}));
  const pending = await invite(owner,'sales@example.com');
  const {id} = db.prepare('SELECT id FROM team_invites WHERE hash=?').get(digest(pending));
  db.prepare('UPDATE trial_periods SET ends=?').run(Date.now());
  assert.doesNotMatch(await (await get('/team',owner)).text(),/Create invite link/);
  assert.equal((await post('/team/invite',{email:'more@example.com'},owner)).status,403);
  assert.equal((await get('/accept/'+pending)).status,403);
  assert.equal((await post('/accept',{code:pending,email:'sales@example.com',password})).status,403);
  assert.equal((await post('/team/revoke',{invite:id},owner)).status,303);
  const member = db.prepare('SELECT id FROM members WHERE email=?').get(email).id;
  assert.equal((await post('/team/remove',{member},owner)).status,303);
  assert.equal((await get('/',session)).headers.get('location'),'/login');
});
