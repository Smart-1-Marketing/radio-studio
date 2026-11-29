import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, issueInvite } from './db.js';
import { createApp } from './app.js';

test('two pilot stations can write scripts and keep their work private', async t => {
  const root = mkdtempSync(path.join(tmpdir(),'radio-workspaces-'));
  const db = openDatabase(root);
  const origin = 'http://localhost:3100';
  let calls = 0;
  const app = createApp({db,origin,writeScripts:async ({toneId}) => {
    calls++;
    return {thirty:{script:'Local coffee in the '+toneId+' style.'}};
  }});
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve)); db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const post = (url,form,cookie='',site=origin) => fetch(base+url,{
    method:'POST',headers:{origin:site,cookie},body:new URLSearchParams(form),redirect:'manual'
  });
  const get = (url,cookie) => fetch(base+url,{headers:{cookie},redirect:'manual'});
  const password = 'station passphrase 2026';
  async function join(name) {
    const form = {invite:issueInvite(db),name,email:name+'@example.com',password};
    const resp = await post('/join',form);
    assert.equal(resp.status,303);
    assert.equal((await post('/join',form)).status,403);
    return resp.headers.get('set-cookie').split(';')[0];
  }
  const a = await join('North');
  const b = await join('South');
  assert.equal((await post('/clients',{name:'Acme'},a,'https://elsewhere.example')).status,403);
  assert.equal((await post('/clients',{name:'Acme'},a)).status,303);
  assert.equal((await post('/clients',{name:'ACME'},a)).status,409);
  const draft = {title:'Coffee shop',brief:'Tell listeners about locally roasted coffee.',client:'1'};
  assert.equal((await post('/spots',draft,b)).status,404);
  const spot = (await post('/spots',draft,a)).headers.get('location');
  assert.match(spot,/^\/spots\/\d+$/);
  assert.equal((await get(spot,b)).status,404);
  assert.equal((await post(spot+'/script',{script:'Other',version:1},b)).status,404);
  assert.equal((await post(spot+'/options',{},b)).status,404);
  assert.doesNotMatch(await (await get('/',b)).text(),/Coffee shop|Acme/);
  const spec = await post('/spots',{...draft,client:''},b);
  assert.equal(spec.status,303);
  const attach = spec.headers.get('location')+'/attach';
  assert.equal((await post(attach,{client:'1'},b)).status,404);
  assert.equal((await post('/clients',{name:'South Coffee'},b)).status,303);
  assert.equal((await post(attach,{client:'2'},b)).status,303);
  assert.equal((await post(attach,{client:'2'},b)).status,409);
  assert.equal((await post(spot+'/options',{},a)).status,303);
  assert.equal((await post(spot+'/options',{},a)).status,303);
  assert.equal(calls,3);
  const options = await (await get(spot,a)).text();
  assert.match(options,/Local coffee in the playful style/);
  assert.equal((await post(spot+'/script',{script:'Local coffee in the playful style.',version:1},a)).status,303);
  assert.equal((await post(spot+'/script',{script:'Outdated',version:1},a)).status,409);
  assert.equal((await post('/logout',{},a)).status,303);
  assert.equal((await get(spot,a)).headers.get('location'),'/login');
  assert.equal((await post('/login',{email:'North@example.com',password:'wrong'})).status,401);
  const login = await post('/login',{email:'North@example.com',password});
  const renewed = login.headers.get('set-cookie').split(';')[0];
  assert.match(await (await get(spot,renewed)).text(),/Local coffee in the playful style\.<\/textarea>/);
  const reopened = openDatabase(root);
  assert.equal(reopened.prepare('SELECT script FROM spots WHERE id=1').get().script,'Local coffee in the playful style.');
  reopened.close();
});
