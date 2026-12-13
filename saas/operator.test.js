import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, issueInvite, openDatabase, token } from './db.js';
import { setOperator } from './operator.js';

test('only designated owners can monitor usage, approve requests and issue trials', async t => {
  const root = mkdtempSync(path.join(tmpdir(),'radio-operators-'));
  const db = openDatabase(root);
  const origin = 'http://localhost:3100';
  const server = createApp({db,origin,writeScripts:async () => {}}).listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const request = (path,cookie,form) => fetch(base+path,{
    headers:{origin,cookie},redirect:'manual',
    ...(form && {method:'POST',body:new URLSearchParams(form)})
  });
  const password = 'a private passphrase';
  const email = 'studio@example.com';
  const ownerSession = async (path,fields) => {
    const response = await request(path,'',{password,...fields});
    assert.equal(response.status,303);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const before = await ownerSession('/join',{invite:issueInvite(db),name:'Studio',email});
  const other = await ownerSession('/join',{invite:issueInvite(db),name:'A <B>',email:'station@example.com'});
  db.prepare('INSERT INTO members(station,email,salt,verifier) VALUES (1,?,?,?)').run('member@example.com','salt','pass');
  const raw = token();
  const member = 'radio_station_session='+raw;
  db.prepare('INSERT INTO sessions VALUES (?,1,?)').run(digest(raw),Date.now()+60000);
  db.prepare('INSERT INTO member_sessions VALUES (?,1)').run(digest(raw));
  assert.equal((await request('/admin',before)).status,403);
  assert.throws(() => setOperator(db,2,email,true),/match/);
  assert.throws(() => setOperator(db,'1.0',email,true));
  assert.throws(() => setOperator(db,1,email,'false'));
  setOperator(db,'1','STUDIO@example.com',true);
  assert.equal((await request('/admin',before)).headers.get('location'),'/login');
  const admin = await ownerSession('/login',{email});
  assert.match(await (await request('/usage',admin)).text(),/href="\/admin"/);
  await request('/spots',other,{title:'Private pitch',brief:'Private brief'});
  assert.equal((await request('/usage/request',other,{kind:'writing'})).status,303);
  assert.equal((await request('/usage/request',other,{kind:'activate'})).status,303);
  for (const unauthorized of [member,other]) {
    assert.equal((await request('/admin',unauthorized)).status,403);
    assert.equal((await request('/admin/invite',unauthorized,{})).status,403);
    assert.equal((await request('/admin/approve',unauthorized,{request:1})).status,403);
  }
  const page = await (await request('/admin',admin)).text();
  assert.match(page,/station@example.com/);
  assert.match(page,/A &lt;B&gt;/);
  assert.doesNotMatch(page,/Private pitch|Private brief/);
  assert.match(page,/Add 5 script batches/);
  assert.equal((await request('/admin/approve',admin,{request:'1.0'})).status,400);
  for (const id of [1,1,2]) {
    assert.equal((await request('/admin/approve',admin,{request:id})).status,303);
  }
  assert.equal(db.prepare('SELECT balance FROM extra_credits WHERE station=2 AND kind=?').get('writing').balance,5);
  assert.equal(db.prepare('SELECT ends FROM trial_periods WHERE station=2').get(),undefined);
  const invitation = await (await request('/admin/invite',admin,{})).text();
  const code = invitation.match(/\/join\s+([0-9a-f]{64})/)[1];
  assert.ok(db.prepare('SELECT expires FROM invites WHERE hash=?').get(digest(code)).expires>Date.now());
  await ownerSession('/join',{invite:code,name:'New trial',email:'trial@example.com'});
  assert.ok(db.prepare('SELECT ends FROM trial_periods WHERE station=3').get().ends>Date.now());
  setOperator(db,1,email,false);
  assert.equal((await request('/admin',admin)).status,403);
  assert.equal((await request('/admin/invite',admin,{})).status,403);
});
