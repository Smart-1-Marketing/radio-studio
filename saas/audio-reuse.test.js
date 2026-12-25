import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase, token } from './db.js';
import { cutWav, micPCM } from './audio-tools.js';

test('WAV reuse is bound to the exact previous take, script, workspace and guest permission',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'studio-reuse-'));
  const db=openDatabase(dir);
  const server=createApp({db,origin:'http://localhost:3100'}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const session=token(), take=token();
  db.exec(`
    INSERT INTO stations(name,email,salt,verifier) VALUES('North','n@example.test','',''),('South','s@example.test','','');
    INSERT INTO spots(station,title,brief,script) VALUES (1,'Original','Sale','Visit today.'),
      (1,'Copy','Sale','Visit today.'),(1,'Edited','Sale','Visit now.'),(2,'Other','Sale','Visit today.');
    INSERT INTO spot_versions(spot,source,original,edition,request_id,fingerprint) VALUES
      (2,1,1,2,'a','a'),(3,1,1,3,'b','b'),(4,1,1,4,'c','c');
  `);
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(session),1,Date.now()+60000);
  const audio=await cutWav(micPCM([new Int16Array(44100)],44100,44100),0,44100).arrayBuffer();
  db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES (1,?,1,'audio/wav',?)").run(take,Buffer.from(audio));
  const get=url=>fetch('http://127.0.0.1:'+server.address().port+url,{
    headers:{cookie:'radio_station_session='+session}, redirect:'manual'
  });
  const editor=async id=>(await get('/spots/'+id)).text();
  assert.match(await editor(2),/id="load-audio"/);
  assert.ok((await editor(2)).includes('/spots/1/audio?take='+take));
  assert.doesNotMatch(await editor(3),/id="load-audio"/);
  assert.equal((await get('/spots/1/audio?take='+take)).status,200);
  assert.equal((await get('/spots/1/audio?take='+token())).status,409);
  db.prepare("INSERT INTO snap_receipts VALUES (?,?,'recording-v1','North')").run(take,Date.now());
  assert.doesNotMatch(await editor(2),/id="load-audio"/);
  db.exec('DELETE FROM snap_receipts');
  db.prepare('UPDATE sessions SET station=2').run();
  assert.doesNotMatch(await editor(4),/id="load-audio"/);
  assert.equal((await get('/spots/1/audio?take='+take)).status,404);
});
