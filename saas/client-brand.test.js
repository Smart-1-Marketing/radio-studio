import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase,token,digest } from './db.js';

const sample = {
  name:'Lakeside Café',contact:'Maya Chen',brief_notes:'Private brand facts',
  cta:'Visit us today.',tone:'direct',target:'15',pronunciation:'Lake-side',disclaimer:'Two drinks per customer.'
};

async function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'studio-brand-'));
  const db = openDatabase(dir);
  const origin = 'http://localhost:3100';
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const station = name=>{
    const {lastInsertRowid:id} = db.prepare("INSERT INTO stations(name,email,salt,verifier) VALUES(?,?,'','')").run(name,name+'@example.test');
    const raw = token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(raw),id,Date.now()+60000);
    const cookie = 'radio_station_session='+raw;
    return {
      get:async url=>(await fetch(base+url,{headers:{cookie},redirect:'manual'})).text(),
      post:(url,data)=>fetch(base+url,{headers:{origin,cookie},method:'POST',redirect:'manual',body:new URLSearchParams(data)})
    };
  };
  return {db,first:station('First'),second:station('Second')};
}

test('one profile supplies reusable script details and protects private contacts',async t=>{
  const {db,first,second} = await setup(t);
  assert.equal((await first.post('/clients',sample)).status,303);
  assert.match(await first.get('/clients?q=chen'),/Lakeside Café/);
  assert.doesNotMatch(await second.get('/clients?q=maya'),/Lakeside Café/);
  assert.doesNotMatch(await second.get('/start'),/Maya Chen|Lake-side|Two drinks|Lakeside Café/);
  const selected = await first.get('/start?client=1');
  assert.match(selected,/name="target" value="15" checked/);
  assert.match(selected,/name="tone" value="direct" checked/);
  assert.match(selected,/Visit us today/);
  assert.doesNotMatch(selected,/Maya Chen/);
  const response = await first.post('/start',{client:'1',offer:'Coffee on Saturday.',request_id:token(),tone:'direct',target:'15',cta:sample.cta});
  assert.equal(response.status,303);
  const spot = db.prepare('SELECT script,target FROM spots WHERE id=1').get();
  assert.equal(spot.target,15);
  assert.match(spot.script,/Two drinks per customer/);
  assert.doesNotMatch(spot.script,/Maya Chen|Lake-side|Private brand facts/);
  const legacy = {name:'Harbor Coffee',revision:'1',contact:'Maya',brief_notes:'Updated'};
  assert.equal((await first.post('/clients/1',legacy)).status,303);
  assert.equal(db.prepare('SELECT disclaimer FROM client_brands').get().disclaimer,sample.disclaimer);
  assert.equal((await first.post('/clients/1',{...sample,revision:'1',disclaimer:'stale'})).status,409);
  assert.equal((await first.post('/clients/1',{...sample,revision:'2',disclaimer:'',target:'',tone:''})).status,303);
  assert.deepEqual({...db.prepare('SELECT target,tone,disclaimer FROM client_brands').get()},{target:null,tone:'',disclaimer:''});
  assert.equal(db.prepare('SELECT script FROM spots WHERE id=1').get().script,spot.script);
});

test('invalid default edits roll back the client, brand and revision together',async t=>{
  const {db,first,second} = await setup(t);
  assert.equal((await first.post('/clients',{...sample,tone:'unsupported'})).status,400);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,0);
  assert.equal((await first.post('/clients',sample)).status,303);
  for (const change of [{tone:'constructor'},{target:'45'},{cta:'x'.repeat(501)},
    {pronunciation:'x'.repeat(301)},{disclaimer:'x'.repeat(1001)}]) {
    const patch = {...sample,revision:'1',name:'Different',...change};
    assert.equal((await first.post('/clients/1',patch)).status,400);
  }
  assert.equal((await second.post('/clients/1',{...sample,revision:'1',cta:'other studio'})).status,404);
  assert.equal(db.prepare('SELECT revision FROM client_profiles').get().revision,1);
  assert.equal(db.prepare('SELECT name FROM clients').get().name,sample.name);
  assert.equal(db.prepare('SELECT cta FROM client_brands').get().cta,sample.cta);
});

test('commercial list shows current review states, escapes notes and retains read-only playback on expiry',async t=>{
  const {db,first,second} = await setup(t);
  const attack = '</textarea><script>probe()</script>';
  await first.post('/clients',{...sample,disclaimer:attack});
  for (const [name,decision,expiry] of [['Launch','approved',0],['Summer','changes',0],['Final',null,60000],['Early',null,0]]) {
    const {lastInsertRowid:id} = db.prepare("INSERT INTO spots(station,client,title,brief,script) VALUES(1,1,?,'Brief','Script')").run(name);
    db.prepare(`INSERT INTO takes(spot,id,version,mime,audio,review,expires,decision,note)
      VALUES(?,?,1,'audio/wav',zeroblob(1),?,?,?,?)`).run(id,token(),token(),Date.now()+expiry,decision,decision==='changes'?attack:null);
  }
  const profile = await first.get('/clients/1');
  assert.doesNotMatch(profile,/<script>probe/);
  assert.match(profile,/&lt;script&gt;probe/);
  for (const state of ['Approved','Changes requested','In review','Review expired']) assert.ok(profile.includes(state));
  assert.match(profile,/action="\/spots\/1\/versions"/);
  assert.doesNotMatch(await second.get('/clients/1'),/probe|Lakeside Café|Launch/);
  db.prepare('INSERT INTO trial_periods VALUES(1,?)').run(Date.now());
  const closed = await first.get('/clients/1');
  assert.doesNotMatch(closed,/\/versions|\/start\?client|Save client changes/);
  assert.match(closed,/\/spots\/1\/audio\?download=1/);
  assert.equal((await first.post('/clients/1',{...sample,revision:'1'})).status,403);
});
