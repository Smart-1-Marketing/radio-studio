import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase,digest,token } from './db.js';
import { micPCM,cutWav } from './audio-tools.js';
import { audioBytes } from './plans.js';

async function setup(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'studio-mix-'));
  const db=openDatabase(dir);
  const origin='http://localhost:3100';
  const server=createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(done=>server.close(done));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(done=>server.once('listening',done));
  const session=token(), take=token(), key=token();
  const base='http://127.0.0.1:'+server.address().port;
  db.exec(`INSERT INTO stations VALUES(1,'North','n@example.test','',''),(2,'South','s@example.test','','');
    INSERT INTO clients VALUES(1,1,'Coffee');
    INSERT INTO spots(station,client,title,brief,script,target) VALUES(1,1,'Original','Brief','Copy',15);`);
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(session),1,Date.now()+60000);
  db.prepare("INSERT INTO takes VALUES(1,?,1,'audio/mpeg',?,?,?,'approved',NULL)")
    .run(take,Buffer.from('original'),key,Date.now()+60000);
  const cookie='radio_station_session='+session;
  const mixed=Buffer.from(await cutWav(micPCM([new Int16Array(48000)],48000,48000),0,48000).arrayBuffer());
  const get=url=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const save=({id=token(),spot=1,source=take,body=mixed,version=1,site=origin}={})=>
    fetch(base+'/spots/'+spot+'/mix?'+new URLSearchParams({take:source,version,request_id:id}),
      {method:'POST',headers:{cookie,origin:site,'Content-Type':'audio/wav'},body,redirect:'manual'});
  return {db,get,save,mixed,take,key};
}

test('a saved mix is an isolated new edition with its own audio, approval and storage',async t=>{
  const {db,get,save,mixed,key,take}=await setup(t);
  const id=token();
  const requests=await Promise.all([save({id}),save({id})]);
  assert.deepEqual(requests.map(r=>r.status).sort(),[200,201]);
  for (const r of requests) assert.equal((await r.json()).url,'/spots/2#recording');
  assert.equal(audioBytes(db,1),mixed.length+8);
  assert.deepEqual({...db.prepare('SELECT station,client,target,title,brief,script FROM spots WHERE id=2').get()},
    {station:1,client:1,target:15,title:'Original',brief:'Brief',script:'Copy'});
  assert.deepEqual({...db.prepare('SELECT original,source,edition FROM spot_versions').get()},{original:1,source:1,edition:2});
  const current=db.prepare('SELECT id,decision,review FROM takes WHERE spot=2').get();
  assert.notEqual(current.id,take);
  assert.equal(current.decision,null);
  assert.equal(current.review,null);
  assert.deepEqual(Buffer.from(await (await get('/spots/2/audio')).arrayBuffer()),mixed);
  assert.equal(await (await get('/review/'+key+'/download')).text(),'original');
  assert.equal((await save({spot:2,source:current.id})).status,409);
  const editor=await (await get('/spots/2')).text();
  assert.match(editor,/Open original voice/);
  assert.match(editor,/Check loudness/);
  assert.doesNotMatch(editor,/id="mix"/);
  const changed=Buffer.from(mixed);
  changed[60]++;
  assert.equal((await save({id,body:changed})).status,409);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM takes').get().n,2);
});

test('mixing checks station, exact take, version, Snap permissions, trial and canonical PCM',async t=>{
  const {db,save,get,mixed,take}=await setup(t);
  assert.equal((await save({site:'https://elsewhere.test'})).status,403);
  assert.equal((await save({source:token()})).status,409);
  assert.equal((await save({version:7})).status,409);
  for (const body of [Buffer.alloc(1),Buffer.of(...mixed.subarray(0,128)),Buffer.from(mixed).fill(0,24,28)])
    assert.equal((await save({body})).status,400);
  assert.match(await (await get('/spots/1')).text(),/id="mix"/);
  db.prepare("INSERT INTO snap_receipts VALUES(?,1,'recording-v1','North')").run(take);
  assert.doesNotMatch(await (await get('/spots/1')).text(),/id="mix"/);
  assert.equal((await save()).status,409);
  db.exec('DELETE FROM snap_receipts; UPDATE sessions SET station=2;');
  assert.equal((await save()).status,404);
  db.exec('UPDATE sessions SET station=1; INSERT INTO trial_periods VALUES(1,1);');
  assert.equal((await save()).status,403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM spots').get().n,1);
});

test('a failed mix save rolls back the new version and never overwrites the voice',async t=>{
  const {db,save,key,get}=await setup(t);
  db.exec("CREATE TRIGGER refuse_mix BEFORE INSERT ON mixed_recordings BEGIN SELECT RAISE(ABORT,'fail'); END;");
  assert.equal((await save()).status,500);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM spots').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM spot_versions').get().n,0);
  assert.equal(await (await get('/review/'+key+'/download')).text(),'original');
});
