import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase } from './db.js';

async function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(),'studio-library-'));
  const db = openDatabase(root);
  const server = createApp({db,origin:'http://localhost'}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve));
    db.close(); rmSync(root,{recursive:true,force:true});
  });
  const station = db.prepare("INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,'','')");
  station.run('North','north@example.test'); station.run('South','south@example.test');
  const session = 'a'.repeat(64);
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(session),1,Date.now()+60000);
  db.prepare('INSERT INTO clients(id,station,name) VALUES (1,1,?)').run('Blue Coffee');
  const save = db.prepare('INSERT INTO spots(station,client,title,brief,script) VALUES (?,?,?,?,?)');
  const get = async query => (await fetch('http://127.0.0.1:'+server.address().port+'/'+query,{
    headers:{cookie:'radio_station_session='+session}
  })).text();
  return { db, save, get };
}

test('a station can find its approved archive after a client link expires', async t => {
  const { db, save, get } = await setup(t);
  const id = save.run(1,1,'Summer campaign','Brief','July coffee').lastInsertRowid;
  save.run(1,1,'Winter campaign','Brief','');
  save.run(2,null,'Private South commercial','Brief','');
  db.prepare('INSERT INTO takes(spot,id,version,mime,audio,review,expires,decision) VALUES (?,?,1,?,?,?,?,?)')
    .run(id,'audio1','audio/wav',Buffer.from('fixture'),'closed-link',Date.now()-1,'approved');
  const home = await get('');
  assert.match(home,/Summer campaign/); assert.match(home,/Winter campaign/);
  assert.ok(!home.includes('Private South commercial'));
  const approved = await get('?q=cOFfee&status=approved');
  assert.match(approved,/class="spot-title"[^>]*>Summer campaign/);
  assert.doesNotMatch(approved,/Winter campaign/);
  assert.match(approved,/state-approved">Approved/);
  assert.match(approved,/preload="none"/);
  const empty = await get('?q=absent');
  assert.match(empty,/No commercials match these filters/);
});

test('only variations link to their own campaign in the library', async t => {
  const { db, save, get } = await setup(t);
  const source = save.run(1,1,'Original','Brief','Coffee').lastInsertRowid;
  const cut = save.run(1,1,'Summer & fall','Brief','Coffee').lastInsertRowid;
  const other = save.run(1,1,'Winter','Brief','Coffee').lastInsertRowid;
  const campaign = db.prepare('INSERT INTO campaigns(station,source,name,request_id,fingerprint) VALUES(1,?,?,?,?)');
  const item = db.prepare('INSERT INTO campaign_items(campaign,spot,slot) VALUES(?,?,30)');
  item.run(campaign.run(source,'Warm months','first','a').lastInsertRowid,cut);
  item.run(campaign.run(source,'Cold months','second','b').lastInsertRowid,other);
  assert.doesNotMatch(await get('?q=Original'),/View campaign/);
  const home = await get('');
  assert.equal(home.match(/class="library-campaign"/g)?.length,2);
  assert.match(home,/href="\/campaigns\/1" aria-label="View campaign for Summer &amp; fall">View campaign/);
  assert.match(home,/href="\/campaigns\/2" aria-label="View campaign for Winter">View campaign/);
});
