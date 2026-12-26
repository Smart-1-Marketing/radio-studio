import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, digest, token } from './db.js';
import { createApp } from './app.js';

async function studio(t) {
  const folder=mkdtempSync(path.join(tmpdir(),'studio-feedback-'));
  const db=openDatabase(folder);
  const server=createApp({db,origin:'http://localhost:3100'}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(folder,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  db.exec(`INSERT INTO stations VALUES (1,'Day','day@example.test','',''),(2,'Night','night@example.test','','');
    INSERT INTO clients VALUES(1,1,'Roast'),(2,1,'Toast');
    INSERT INTO spots(station,client,title,brief,script) VALUES
      (1,1,'First take','Break','First script'),
      (1,1,'Revised take','Break','New script'),
      (1,2,'Unrelated take','Breakfast','Tea'),
      (2,NULL,'Elsewhere','Dinner','Pie');
    INSERT INTO spot_versions VALUES (2,1,1,2,'a','b'),(3,1,1,3,'b','c'),(4,1,1,4,'c','d');`);
  const first=token(),second=token(),review=token();
  db.prepare(`INSERT INTO takes(spot,id,version,audio,mime,decision,note,review,expires)
    VALUES(1,?,1,?,'audio/wav','changes',?,NULL,NULL),
      (2,?,1,?,'audio/mpeg',NULL,NULL,?,?)`).run(first,Buffer.from('First recording'),
      '[0:02] Slow down. [0:04] <audio src="fake"> & check.',second,Buffer.from('New recording'),review,Date.now()+60000);
  const auth=[token(),token()];
  auth.forEach((key,i)=>db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(key),i+1,Date.now()+60000));
  const get=(route,station=1)=>fetch('http://127.0.0.1:'+server.address().port+route,{
    headers:{cookie:'radio_station_session='+auth[station-1]},redirect:'manual'
  });
  const html=async(id,station)=>(await get('/spots/'+id,station)).text();
  return {db,get,html,first,second,review};
}

const panel=html=>html.match(/<details class="revision-feedback"[^]*?<\/details>/)?.[0];

test('revision feedback keeps readable timestamps and plays the exact earlier take beside the new script',async t=>{
  const {db,get,html,first,second,review}=await studio(t);
  const source='/spots/1/audio?take='+first;
  const original=await html(1);
  assert.ok(original.includes(source));
  assert.match(original,/Revise with feedback[^]*<details class="restart-review">[^]*Restart review/);
  assert.match(original,/\[0:02\] Slow down\. \[0:04\] &lt;audio src=&quot;fake&quot;&gt; &amp; check\./);
  const current=await html(2);
  assert.ok(current.includes('/spots/2/audio?take='+second));
  const feedback=panel(current);
  assert.ok(feedback.includes(source));
  assert.match(feedback,/Client feedback on version 1/);
  assert.match(feedback,/\[0:02\] Slow down\. \[0:04\] &lt;audio/);
  assert.match(feedback,/controls preload="metadata" aria-label="Listen to version 1"/);
  assert.doesNotMatch(feedback,/autoplay|<audio src="fake"/);
  assert.ok(!feedback.includes(second));
  assert.equal(await (await get(source)).text(),'First recording');
  assert.equal((await get(source,2)).status,404);
  assert.equal(await (await get('/spots/2/script.txt')).text(),'New script');
  const clientView=await (await get('/review/'+review)).text();
  assert.doesNotMatch(clientView,/Slow down|revision-feedback|\/spots\//);
  assert.ok(!clientView.includes(first));
  db.prepare('UPDATE takes SET id=? WHERE spot=1').run(token());
  assert.equal((await get(source)).status,409);
});

test('the previous player is scoped to one client, the source version and outstanding feedback',async t=>{
  const {db,html}=await studio(t);
  assert.doesNotMatch(await html(3),/revision-feedback|Slow down/);
  assert.doesNotMatch(await html(4,2),/revision-feedback|Slow down/);
  db.exec("UPDATE takes SET note='Check the offer.' WHERE spot=1");
  assert.match(panel(await html(2)),/preload="none"/);
  db.exec("UPDATE takes SET decision='approved' WHERE spot=2");
  assert.equal(panel(await html(2)),undefined);
  db.exec("UPDATE takes SET decision=NULL WHERE spot=2; UPDATE takes SET version=2 WHERE spot=1");
  assert.equal(panel(await html(2)),undefined);
  db.exec("UPDATE takes SET version=1,decision=NULL WHERE spot=1");
  assert.equal(panel(await html(2)),undefined);
});
