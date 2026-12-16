import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase, digest, token } from './db.js';
import { audioLimit } from './plans.js';

const origin = 'http://localhost:3100';
const day = 86400000;
const spot = '/spots/1';
const invite = spot+'/snap';
const revoke = invite+'/revoke';
const version = {version:'1'};
const consent = 'recording-v1';

// Two seconds of mono, 16-bit, 44.1 kHz PCM, with distinct samples for race tests.
function wav(sample) {
  const size = 2*44100*2;
  const bytes = Buffer.alloc(44+size);
  bytes.write('RIFF',0);
  bytes.writeUInt32LE(36+size,4);
  bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);
  bytes.writeUInt16LE(1,20);
  bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(44100,24);
  bytes.writeUInt32LE(88200,28);
  bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);
  bytes.write('data',36);
  bytes.writeUInt32LE(size,40);
  return bytes.fill(sample,44);
}
const audio = wav(1);

async function setup(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,0,1,12)});
  const dir = mkdtempSync(path.join(tmpdir(),'radio-snap-'));
  const db = openDatabase(dir);
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  function session(name) {
    const id = db.prepare("INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,'','')")
      .run(name,name+'@example.test').lastInsertRowid;
    const raw = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),id,Date.now()+15*day);
    return 'radio_station_session='+raw;
  }
  const owner = session('Harbor'), other = session('Summit');
  db.exec(`INSERT INTO clients(station,name) VALUES (1,'Coffee shop');
    INSERT INTO client_profiles VALUES (1,1,'Private contact','Private client notes',1);
    INSERT INTO spots(station,client,title,brief,script) VALUES
    (1,1,'Morning','Private brief','Meet us at <Harbor> & Main.'),
    (1,NULL,'Afternoon','More notes','Visit us after school.'),
    (2,NULL,'Evening','Private notes','Other station script.');`);
  const get = (url,cookie=owner)=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,data,cookie=owner,site=origin)=>fetch(base+url,{
    method:'POST',headers:{origin:site,cookie},body:new URLSearchParams(data),redirect:'manual'
  });
  const open = key=>post('/snap/open',{key},'');
  const send = (key,{body=audio,approval=consent,site=origin,query='version=1&take='}={})=>{
    const headers = {'Content-Type':'audio/wav'};
    if (key) headers['X-Recording-Key'] = key;
    if (approval) headers['X-Recording-Consent'] = approval;
    if (site) headers.origin = site;
    return fetch(base+'/snap/audio?'+query,{method:'POST',headers,body,redirect:'manual'});
  };
  const issue = async()=>{
    const response = await post(invite,version);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const html = await response.text();
    const key = /\/snap#([a-f0-9]{64})/.exec(html)?.[1];
    assert.ok(key && html.includes(origin+'/snap#'+key));
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM snap_requests').all()).includes(key));
    const editor = await (await get(spot)).text();
    assert.ok(!editor.includes(key));
    const request_id = /action="\/spots\/1\/snap\/revoke"[^]*?name="request_id" value="([a-f0-9]{64})"/.exec(editor)?.[1];
    assert.ok(request_id && request_id!==key);
    return {key,request_id};
  };
  const take = ()=>db.prepare('SELECT * FROM takes WHERE spot=1').get();
  return {db,base,owner,other,get,post,open,send,issue,take};
}

function refused(response) {
  assert.ok(response.status>=400 && response.status<500,'Expected 4xx, received '+response.status);
}

test('a Snap guest sees only the script and can submit one recording without a workspace login',async t=>{
  const {db,other,get,post,open,send,issue,take} = await setup(t);
  const {key,request_id} = await issue();
  const landing = await get('/snap','');
  assert.equal(landing.status,200);
  assert.match(landing.headers.get('x-robots-tag'),/noindex/);
  assert.doesNotMatch(await landing.text(),/Harbor|Meet us|Private brief/);
  refused(await post(invite,version));
  refused(await open(request_id));
  refused(await open('not-a-key'));
  const malformed = await open(key+'"><script>probe</script>');
  refused(malformed);
  assert.doesNotMatch(await malformed.text(),/probe/);
  const guest = await open(key);
  assert.equal(guest.status,200);
  assert.equal(guest.headers.get('set-cookie'),null);
  assert.equal(guest.headers.get('cache-control'),'no-store');
  const html = await guest.text();
  assert.match(html,/Meet us at &lt;Harbor&gt; &amp; Main\./);
  assert.match(html,/id="snap-consent"/);
  assert.match(html,/does not authorize voice cloning/);
  assert.match(guest.headers.get('content-security-policy'),/media-src 'self' blob:/);
  assert.doesNotMatch(html,/Private brief|Private contact|Private client notes|example\.test|Other station script|Visit us after school/);
  assert.equal((await send(key)).status,201);
  assert.equal(take().mime,'audio/wav');
  assert.equal(take().review,null);
  const receipt = db.prepare('SELECT take,received,consent,studio FROM snap_receipts').get();
  assert.deepEqual({...receipt},{take:take().id,received:Date.now(),consent,studio:'Harbor'});
  assert.match(await (await get(spot)).text(),/Received via Smart 1 Snap/);
  refused(await open(key));
  refused(await send(key,{body:wav(2)}));
  refused(await post(invite,version));
  assert.equal((await get(spot+'/audio',other)).status,404);
  assert.equal((await get(spot+'/audio','')).headers.get('location'),'/login');
  refused(await get('/review/'+key,''));
  assert.deepEqual(Buffer.from(await (await get(spot+'/audio')).arrayBuffer()),audio);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM snap_requests').all()).includes(key));
  assert.equal(db.prepare('SELECT count(*) n FROM render_usage').get().n,0);
});

test('a key, same-origin submission, explicit consent and matching PCM audio are all required',async t=>{
  const {get,post,open,send,issue,take} = await setup(t);
  const {key} = await issue();
  const external = 'https://elsewhere.test';
  refused(await post('/snap/open',{key},'',external));
  refused(await send(''));
  refused(await send(token()));
  const wrongRate = wav(4);
  wrongRate.writeUInt32LE(48000,24);
  wrongRate.writeUInt32LE(96000,28);
  for (const bad of [{site:external},{site:''},{approval:''},{approval:'yes'},{query:'version=2&take='},
    {query:'version=1&take=stale'},{body:Buffer.from('not a WAV')},{body:audio.subarray(0,100)},{body:wrongRate}]) {
    refused(await send(key,bad));
  }
  assert.equal(take(),undefined);
  assert.equal((await open(key)).status,200);
  const files = [audio,wav(2)];
  const results = await Promise.all(files.map(body=>send(key,{body})));
  const winner = results.findIndex(r=>r.status===201);
  assert.notEqual(winner,-1);
  refused(results[1-winner]);
  assert.deepEqual(Buffer.from(await (await get(spot+'/audio')).arrayBuffer()),files[winner]);
});

test('only the owning workspace can issue or revoke a request, and stale revocations cannot close a replacement',async t=>{
  const {db,other,get,post,open,send,issue} = await setup(t);
  assert.equal((await post(invite,version,'')).headers.get('location'),'/login');
  assert.equal((await post(invite,version,other)).status,404);
  refused(await post(invite,{version:2}));
  db.exec("UPDATE spots SET script='' WHERE id=2");
  refused(await post('/spots/2/snap',version));
  const first = await issue();
  assert.equal((await get(spot,other)).status,404);
  assert.equal((await post(revoke,{request_id:first.request_id},other)).status,404);
  assert.equal((await open(first.key)).status,200);
  assert.equal((await post(revoke,{request_id:first.request_id})).status,303);
  refused(await open(first.key));
  refused(await send(first.key));
  const next = await issue();
  assert.notEqual(first.key,next.key);
  refused(await post(revoke,{request_id:first.request_id}));
  assert.equal((await open(next.key)).status,200);
  refused(await send(first.key));
  assert.equal((await send(next.key)).status,201);
});

test('seven-day expiry and a paused trial block guests, while workspace revocation remains available',async t=>{
  const {db,get,post,open,send,issue,take} = await setup(t);
  const first = await issue();
  t.mock.timers.tick(7*day-1);
  assert.equal((await open(first.key)).status,200);
  t.mock.timers.tick(1);
  refused(await open(first.key));
  refused(await send(first.key));
  const next = await issue();
  db.prepare('INSERT INTO trial_periods VALUES(1,?)').run(Date.now());
  refused(await open(next.key));
  refused(await send(next.key));
  refused(await post('/spots/2/snap',version));
  assert.ok((await (await get(spot)).text()).includes('action="'+revoke+'"'));
  assert.equal((await post(revoke,{request_id:next.request_id})).status,303);
  db.exec('DELETE FROM trial_periods');
  refused(await send(next.key));
  assert.equal(take(),undefined);
});

test('changed copy and a studio take both close an outstanding request without exposing the new work',async t=>{
  const {base,owner,get,post,open,send,issue,take} = await setup(t);
  const first = await issue();
  assert.equal((await post(spot+'/script',{version:1,script:'Revised coffee spot.'})).status,303);
  refused(await open(first.key));
  refused(await send(first.key));
  refused(await post(invite,version));
  const replacement = await post(invite,{version:2});
  assert.equal(replacement.status,200);
  const key = /\/snap#([a-f0-9]{64})/.exec(await replacement.text())[1];
  assert.match(await (await open(key)).text(),/Revised coffee spot/);
  const local = wav(3);
  const upload = await fetch(base+spot+'/audio?version=2&take=',{
    method:'POST',headers:{cookie:owner,origin,'Content-Type':'audio/wav'},body:local
  });
  assert.equal(upload.status,201);
  refused(await open(key));
  refused(await send(key,{query:'version=2&take='}));
  const form = {version:2,take:take().id};
  assert.equal((await post(spot+'/share',form)).status,303);
  const review = '/review/'+take().review;
  assert.equal((await post(review,{decision:'approved'},'')).status,303);
  refused(await post(invite,{version:2}));
  refused(await send(key,{query:'version=2&take='+form.take}));
  assert.deepEqual(Buffer.from(await (await get(review+'/download','')).arrayBuffer()),local);
});

test('storage is checked on upload against the correct station, even after a link was opened',async t=>{
  const {db,open,send,issue,take} = await setup(t);
  const {key} = await issue();
  assert.equal((await open(key)).status,200);
  // Represent a full archive with a one-byte fixture, avoiding a 128 MiB test database.
  db.function('length',value=>value instanceof Uint8Array && value.length===1 ? audioLimit : value?.length ?? null);
  const fill = db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES (?,?,1,'audio/wav',zeroblob(1))");
  fill.run(2,token());
  refused(await send(key));
  assert.equal(take(),undefined);
  db.exec('DELETE FROM takes WHERE spot=2');
  fill.run(3,token());
  assert.equal((await send(key)).status,201);
});
