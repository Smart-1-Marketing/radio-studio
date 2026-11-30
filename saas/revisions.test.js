import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, digest, token } from './db.js';
import { createApp } from './app.js';

function hiddenFields(html, action) {
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(m=>m[0])
    .find(form=>form.includes(`action="${action}"`) && form.includes('name="request_id"'));
  assert.ok(form, 'Expected a version-aware form at '+action);
  return Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
    .map(([,name,value])=>[name,value]));
}

test('recorded commercial edits fork once, and library versions retain the approved review', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(),'studio-editions-'));
  const db = openDatabase(root);
  const origin = 'http://station.test';
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve)); db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const base = 'http://127.0.0.1:'+server.address().port;
  function owner(name) {
    const station = db.prepare('INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,?,?)').run(name,name,'','').lastInsertRowid;
    const raw = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),station,Date.now()+60000);
    return {station,cookie:'radio_station_session='+raw};
  }
  const east=owner('East'), west=owner('West');
  const get = (url,cookie=east.cookie)=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,data,cookie=east.cookie)=>fetch(base+url,{method:'POST',headers:{origin,cookie},body:new URLSearchParams(data),redirect:'manual'});
  const client=db.prepare('INSERT INTO clients(station,name) VALUES (?,?)').run(east.station,'Lantern Books').lastInsertRowid;
  const id=db.prepare('INSERT INTO spots(station,client,title,brief,script) VALUES (?,?,?,?,?)')
    .run(east.station,client,'Holiday promotion','The opening weekend','Visit Lantern Books on Saturday.').lastInsertRowid;
  const src='/spots/'+id;
  const approved=token();
  const audio=Buffer.from('test recording');
  db.prepare('INSERT INTO takes(spot,id,version,mime,audio,review,expires,decision) VALUES (?,?,?,?,?,?,?,?)')
    .run(id,token(),1,'audio/mpeg',audio,approved,Date.now()+60000,'approved');

  const sourcePage=await (await get(src)).text();
  const originalCopy=hiddenFields(sourcePage,src+'/script');
  const edit={...originalCopy,script:'Visit Lantern Books on Sunday.'};
  assert.equal((await post(src+'/script',edit,west.cookie)).status,404);
  const res=await post(src+'/script',edit);
  assert.equal(res.status,303);
  const versionTwo=new URL(res.headers.get('location'),base).pathname;
  assert.notEqual(versionTwo,src);
  assert.equal((await post(src+'/script',edit)).headers.get('location'),res.headers.get('location'));
  assert.equal((await post(src+'/script',{...edit,script:'Another offer'})).status,409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM spots').get().n,2);
  const child=db.prepare('SELECT * FROM spots WHERE id=?').get(versionTwo.split('/').at(-1));
  assert.equal(child.client,client);
  assert.equal(child.script,edit.script);
  assert.equal(child.brief,'The opening weekend');
  assert.equal((await get(versionTwo+'/audio')).status,404);
  assert.equal((await get(versionTwo,west.cookie)).status,404);
  assert.deepEqual(Buffer.from(await (await get('/review/'+approved+'/download','')).arrayBuffer()),audio);
  assert.equal(db.prepare('SELECT script FROM spots WHERE id=?').get(id).script,'Visit Lantern Books on Saturday.');

  const secondPage=await (await get(versionTwo)).text();
  assert.ok(secondPage.includes('href="'+src+'"'));
  const priorDraft=hiddenFields(secondPage,versionTwo+'/script');
  const mutable=hiddenFields(secondPage,versionTwo+'/details');
  db.prepare("INSERT INTO writing_jobs(spot,started,options) VALUES (?,1,'[]')").run(child.id);
  assert.equal((await post(versionTwo+'/details',{...mutable,title:'December weekend',brief:'New sale'})).headers.get('location'),versionTwo);
  assert.equal(db.prepare('SELECT options FROM writing_jobs WHERE spot=?').get(child.id),undefined);
  assert.equal((await post(versionTwo+'/script',{...priorDraft,script:'Old offer'})).status,409);
  assert.equal((await post(versionTwo+'/details',{...mutable,title:'Stale',brief:'Old'})).status,409);

  const explicit=hiddenFields(sourcePage,src+'/versions');
  const newDraft=await post(src+'/versions',explicit);
  assert.equal(newDraft.status,303);
  assert.notEqual(newDraft.headers.get('location'),versionTwo);
  assert.equal((await post(src+'/versions',explicit)).headers.get('location'),newDraft.headers.get('location'));
  const sourceDetails=hiddenFields(sourcePage,src+'/details');
  assert.equal((await post(src+'/details',{...sourceDetails,title:'New title',brief:'New promotion'},west.cookie)).status,404);
  const renamed=await post(src+'/details',{...sourceDetails,title:'New title',brief:'New promotion'});
  assert.equal(renamed.status,303);
  assert.notEqual(renamed.headers.get('location'),src);
  assert.match(await (await get('/review/'+approved,'')).text(),/Holiday promotion/);
  assert.deepEqual(db.prepare('SELECT edition FROM spot_versions ORDER BY edition').all().map(row=>row.edition),[2,3,4]);
});
