import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase } from './db.js';

test('saved clients carry their commercials and reusable brief through a rename', async t => {
  const dir=mkdtempSync(path.join(tmpdir(),'radio-client-library-'));
  const db=openDatabase(dir);
  const origin='http://localhost:3100';
  function station(name) {
    const {lastInsertRowid:id}=db.prepare('INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,?,?)')
      .run(name,name+'@example.test','','');
    const raw=String(id).repeat(64);
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),id,Date.now()+60000);
    return {id,cookie:'radio_station_session='+raw};
  }
  const north=station('North'), south=station('South');
  // An account with saved clients and spots before optional profiles existed.
  const legacy=db.prepare('INSERT INTO clients(station,name) VALUES (?,?)').run(north.id,'Original cafe').lastInsertRowid;
  db.prepare('INSERT INTO spots(station,client,title,brief) VALUES (?,?,?,?)').run(north.id,legacy,'Morning drive','Open at seven');
  const app=createApp({db,origin});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve)); db.close(); rmSync(dir,{recursive:true,force:true});
  });
  const root='http://127.0.0.1:'+server.address().port;
  const get=(path,station=north)=>fetch(root+path,{headers:{cookie:station.cookie},redirect:'manual'});
  const post=(path,data,station=north)=>fetch(root+path,{
    headers:{cookie:station.cookie,origin},method:'POST',body:new URLSearchParams(data),redirect:'manual'
  });
  const url='/clients/'+legacy;
  assert.equal((await get(url,south)).status,404);
  assert.equal((await post(url,{name:'Wrong station',revision:'0'},south)).status,404);
  const update={name:'Harbor Cafe',contact:'Rita',brief_notes:'Pronounce our name Harbor.',revision:'0'};
  assert.equal((await post(url,update)).status,303);
  assert.equal((await post(url,{...update,name:'Stale edit'})).status,409);
  const rendered=await (await get(url)).text();
  assert.match(rendered,/Harbor Cafe/);
  assert.match(rendered,/Morning drive/);
  assert.match(rendered,/<textarea[^>]+name="brief"[^>]*>Pronounce our name Harbor\./);
  const directory=await (await get('/clients?q=HARBOR')).text();
  assert.match(directory,/Harbor Cafe/);
  assert.doesNotMatch(await (await get('/clients?q=unmatched')).text(),/Harbor Cafe/);
  assert.doesNotMatch(await (await get('/clients',south)).text(),/Harbor Cafe/);
  const saved=await post('/clients',{name:'Lila’s Blooms',contact:'Lila',brief_notes:'Flower delivery.'});
  assert.equal(saved.status,303);
  assert.match(await (await get(saved.headers.get('location'))).text(),/Flower delivery\./);
  assert.equal((await post(url,{...update,name:'Lila’s Blooms',revision:'1'})).status,409);
  assert.equal((await post('/clients',{name:'Harbor Cafe'},south)).status,303);
  const web={...update,name:'Harbor Cafe',revision:'1',website:'https://Harbor.com/spring?key=secret'};
  assert.equal((await post(url,web)).status,303);
  const profile=await (await get(url)).text();
  assert.match(profile,/name="website".*value="harbor.com"/);
  assert.doesNotMatch(profile,/key=secret/);
  assert.equal((await post(url,{...web,revision:'2',website:'127.0.0.1'})).status,400);
  assert.equal((await post(url,{...update,revision:'2'})).status,303);
  assert.match(await (await get('/start')).text(),/data-website="harbor.com"/);
  assert.doesNotMatch(await (await get('/start',south)).text(),/harbor.com/);
  assert.equal((await post(url,{...web,revision:'3',website:''})).status,303);
  assert.doesNotMatch(await (await get('/start')).text(),/harbor.com/);
  const reopened=openDatabase(dir);
  assert.equal(reopened.prepare('SELECT contact FROM client_profiles WHERE station=? AND client=?').get(north.id,legacy).contact,'Rita');
  reopened.close();
});
