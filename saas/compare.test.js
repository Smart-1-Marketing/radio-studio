import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digest, token, openDatabase } from './db.js';
import { createApp } from './app.js';

async function setup(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'compare-audio-'));
  const db=openDatabase(dir);
  const server=createApp({db,origin:'http://localhost:3100'}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  db.exec(`INSERT INTO stations(name,email,salt,verifier) VALUES ('East','east@test.com','',''),('West','west@test.com','','');
    INSERT INTO spots(station,title,brief,script,target) VALUES
      (1,'Summer "sale" <test>','Shop','Weekend',15),(1,'Weekend','Shop','Saturday',30),
      (1,'Full read','Shop','Sunday',60),(2,'Hidden title','Shop','Private',30);
    INSERT INTO spot_versions(spot,source,original,edition,request_id,fingerprint) VALUES
      (2,1,1,2,'a','a'),(3,2,1,3,'b','b'),(4,1,1,4,'c','c');`);
  const auth=[token(),token()];
  auth.forEach((value,index)=>db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(value),index+1,Date.now()+60000));
  const get=(route,station=1)=>fetch('http://127.0.0.1:'+server.address().port+route,{
    headers:{cookie:'radio_station_session='+auth[station-1]},redirect:'manual'
  });
  function save(spot,state=null) {
    const key=token();
    db.prepare(`INSERT OR REPLACE INTO takes(spot,id,version,mime,audio,review,expires,decision)
      VALUES (?,?,1,'audio/wav',?,?,?,?)`).run(spot,key,Buffer.from('take'+spot),state?token():null,
      state==='expired'?0:Date.now()+60000,['approved','changes'].includes(state)?state:null);
    return key;
  }
  const html=async(id,station)=>(await get('/spots/'+id,station)).text();
  return {db,html,get,save};
}

test('compare only matching workspace recordings up through this edition and pin each player to its take',async t=>{
  const {html,get,save}=await setup(t);
  const first=save(1,'approved');
  const second=save(2,'changes');
  const third=save(3,'review');
  const privateKey=save(4);
  assert.doesNotMatch(await html(1),/class="compare-takes"/);
  const earlier=await html(2);
  assert.doesNotMatch(earlier,new RegExp(third+'|'+privateKey+'|Hidden title'));
  assert.doesNotMatch(await html(4,2),/class="compare-takes"/);
  const panel=(await html(3)).match(/<details class="compare-takes">[^]*?<\/details>/)?.[0];
  assert.ok(panel);
  assert.match(panel,/Compare recordings \(3\)/);
  assert.match(panel,/href="\/spots\/1#recording">Version 1 · Summer &quot;sale&quot; &lt;test&gt;/);
  assert.match(panel,/In review/);
  assert.match(panel,/Changes requested/);
  assert.match(panel,/Approved/);
  assert.doesNotMatch(panel,/autoplay|<script|<test>|\/review\//i);
  assert.equal(panel.match(/<audio controls preload="none"/g)?.length,3);
  for (const [id,key] of [[1,first],[2,second],[3,third]]) {
    const url='/spots/'+id+'/audio?take='+key;
    assert.ok(panel.includes(url));
    assert.equal(await (await get(url)).text(),'take'+id);
    assert.equal((await get(url,2)).status,404);
  }
  save(2);
  assert.equal((await get('/spots/2/audio?take='+second)).status,409);
});

test('drafts and paused workspaces can audition prior versions, and stale audio stays hidden',async t=>{
  const {db,html,save}=await setup(t);
  save(3);
  assert.doesNotMatch(await html(3),/class="compare-takes"/);
  save(1,'expired');
  const draft=await html(2);
  assert.match(draft,/Listen to the previous recording/);
  assert.match(draft,/Review expired/);
  db.prepare('INSERT INTO trial_periods VALUES (?,?)').run(1,Date.now()-1);
  const paused=await html(3);
  assert.match(paused,/Compare recordings \(2\)/);
  assert.doesNotMatch(paused,/Record a new version/);
  db.exec('UPDATE takes SET version=2 WHERE spot=1');
  assert.doesNotMatch(await html(3),/class="compare-takes"/);
});
