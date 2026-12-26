import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, digest, token } from './db.js';
import { createApp } from './app.js';

const origin='http://localhost:3100';
const form={name:'Harbor Coffee',contact:'client@example.test',version:1};

async function studio(t) {
  const folder=mkdtempSync(path.join(tmpdir(),'radio-spec-client-'));
  const db=openDatabase(folder);
  const server=createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(folder,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  db.exec(`INSERT INTO stations VALUES (1,'Day','day@example.test','',''),(2,'Night','night@example.test','','');
    INSERT INTO clients VALUES(1,2,'Harbor Coffee');
    INSERT INTO spots(station,title,brief,script) VALUES
      (1,'Spec','First line of the brief
Second line of the brief','Original script'),
      (2,'Other','Other brief','Other script')`);
  const auth=[token(),token()];
  auth.forEach((key,i)=>db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(key),i+1,Date.now()+60000));
  const request=(route,station,opts={},site=origin)=>fetch('http://127.0.0.1:'+server.address().port+route,{
    headers:{cookie:station?'radio_station_session='+auth[station-1]:'',origin:site},redirect:'manual',...opts
  });
  const get=(route,station=1)=>request(route,station);
  const post=(route,fields,station=1,site=origin)=>request(route,station,{method:'POST',body:new URLSearchParams(fields)},site);
  const html=async route=>(await get(route)).text();
  const start=async advertiser=>(await post('/start',{client:'spec',advertiser,tone:'custom',script:'Bring a friend.',request_id:token()})).headers.get('location');
  return {db,post,get,html,start};
}

test('the first client can be saved from a recorded spec without changing scripts, approval or private links',async t=>{
  const {db,get,post,html}=await studio(t);
  const take=token(),review=token();
  db.prepare(`INSERT INTO takes(spot,id,version,mime,audio,decision,review,expires)
    VALUES(1,?,1,'audio/wav',?,'approved',?,?)`).run(take,Buffer.from('Original audio'),review,Date.now()+60000);
  db.prepare('INSERT INTO review_signoffs VALUES(?,?,?)').run(take,'Sam',Date.now());
  const before=db.prepare('SELECT * FROM spots WHERE id=1').get();
  const editor=await html('/spots/1');
  assert.match(editor,/Save spec to a client/);
  assert.match(editor,/action="\/spots\/1\/new-client"/);
  assert.doesNotMatch(editor,/action="\/spots\/1\/attach"|Harbor Coffee/);
  assert.match(editor,/name="name"[^>]+value=""/);
  const response=await post('/spots/1/new-client',form);
  assert.equal(response.status,303);
  assert.equal(response.headers.get('location'),'/spots/1');
  const after=db.prepare('SELECT * FROM spots WHERE id=1').get();
  assert.deepEqual({...after},{...before,client:after.client});
  const client=db.prepare('SELECT * FROM clients WHERE station=1').get();
  assert.equal(after.client,client.id);
  assert.equal(client.name,form.name);
  assert.equal(db.prepare('SELECT contact FROM client_profiles WHERE station=1 AND client=?').get(client.id).contact,form.contact);
  assert.match(await html('/clients/'+client.id),/href="\/spots\/1/);
  assert.equal(await (await get('/review/'+review+'/download')).text(),'Original audio');
  assert.equal(db.prepare('SELECT reviewer FROM review_signoffs WHERE take=?').get(take).reviewer,'Sam');
  assert.doesNotMatch(await html('/review/'+review),/client@example.test|Harbor Coffee/);
  assert.doesNotMatch(await html('/spots/1'),/Save spec to a client/);
  assert.equal((await post('/spots/1/new-client',{...form,name:'Other'})).status,409);
  assert.equal(db.prepare('SELECT count(*) n FROM clients WHERE station=1').get().n,1);
});

test('a Quickstart spec suggests its recorded advertiser and prefers an existing legacy client',async t=>{
  const {db,start,html,post}=await studio(t);
  const url=await start('Café & Co.');
  const editor=await html(url);
  assert.match(editor,/name="name"[^>]*value="Café &amp; Co\."/);
  db.exec("INSERT INTO clients VALUES(2,1,'CAFÉ & Co.')");
  const matched=await html(url);
  assert.match(matched,/option value="2" selected>CAFÉ &amp; Co\./);
  const name='Cafe\u0301   & co.';
  assert.equal((await post(url+'/new-client',{name,version:1})).status,409);
  assert.equal((await post(url+'/attach',{client:2})).status,303);
  assert.equal(db.prepare('SELECT count(*) n FROM client_profiles').get().n,0);
  assert.doesNotMatch(await html(url),/id="spec-client"/);
  const second=await start('Quoted "Shop" <tag>');
  assert.match(await html(second),/name="name"[^>]*value="Quoted &quot;Shop&quot; &lt;tag&gt;"/);
  db.prepare('UPDATE spots SET version=2 WHERE id=?').run(second.split('/').at(-1));
  assert.match(await html(second),/name="name"[^>]*value=""/);
});

test('spec client creation requires a current spec, valid input and access to this workspace',async t=>{
  const {db,post,html}=await studio(t);
  const route='/spots/1/new-client';
  assert.equal((await post(route,form,0)).headers.get('location'),'/login');
  assert.equal((await post(route,form,2)).status,404);
  assert.equal((await post(route,form,1,'https://other.test')).status,403);
  assert.equal((await post(route,{...form,version:2})).status,409);
  for (const invalid of [{name:'  '},{name:'x'.repeat(121)},{name:'A\nB'},{name:'Bad\0Name'},
    {contact:'x'.repeat(161)},{contact:'first\rsecond'}])
    assert.equal((await post(route,{...form,...invalid})).status,400);
  assert.equal((await post(route,[['name','A'],['name','B'],['version',1]])).status,400);
  db.prepare('INSERT INTO trial_periods VALUES(1,?)').run(Date.now()-1);
  assert.equal((await post(route,form)).status,403);
  assert.doesNotMatch(await html('/spots/1'),/id="spec-client"/);
  assert.equal(db.prepare('SELECT count(*) n FROM clients WHERE station=1').get().n,0);
  assert.equal(db.prepare('SELECT client FROM spots WHERE id=1').get().client,null);
});

test('a failed attachment leaves no client or contact, and competing saves attach once',async t=>{
  const {db,post}=await studio(t);
  db.exec("CREATE TRIGGER block_attach BEFORE UPDATE OF client ON spots BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.equal((await post('/spots/1/new-client',form)).status,500);
  assert.equal(db.prepare('SELECT count(*) n FROM clients WHERE station=1').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM client_profiles').get().n,0);
  db.exec('DROP TRIGGER block_attach');
  const responses=await Promise.all([post('/spots/1/new-client',form),post('/spots/1/new-client',{version:1,name:'Other'})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[303,409]);
  assert.equal(db.prepare('SELECT count(*) n FROM clients WHERE station=1').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM client_profiles').get().n,1);
});
