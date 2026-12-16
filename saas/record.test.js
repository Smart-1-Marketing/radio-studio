import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { requireAudioSpace } from './plans.js';
import { createApp } from './app.js';
import { openDatabase, digest, token } from './db.js';

async function fixture(t,renderVoice) {
  const dir = mkdtempSync(path.join(tmpdir(),'radio-record-'));
  const db = openDatabase(dir);
  const origin = 'http://localhost:3100';
  const server = createApp({db,origin,renderVoice}).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const session = token();
  const cookie = 'radio_station_session='+session;
  db.exec("INSERT INTO stations(name,email,salt,verifier) VALUES ('Harbor','radio@example.test','','')");
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(session),1,Date.now()+60000);
  db.prepare('INSERT INTO spots(station,title,brief,script) VALUES (1,?,?,?)')
    .run('Weekend','Read slowly','Meet us at <Harbor> & Main.');
  const get = (url)=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,data)=>fetch(base+url,{method:'POST',headers:{origin,cookie},
    body:new URLSearchParams(data),redirect:'manual'});
  return {db,get,post};
}

test('the recorder prompts with saved copy and keeps previews local to the editor', async t => {
  const {get} = await fixture(t);
  const editor = await get('/spots/1');
  const html = await editor.text();
  assert.match(html,/id="prompter"[^]*?Meet us at &lt;Harbor&gt; &amp; Main\.<\/p>/);
  assert.match(html,/id="record"[^]*?id="record-time"[^]*?id="record-preview" hidden[^]*?<audio controls/);
  assert.match(html,/id="save-take"[^]*?id="discard-take"[^]*?id="download-take" download="spot-1-take\.wav"/);
  assert.match(html,/<details id="record-options">[^]*?id="upload"/);
  assert.doesNotMatch(html,/action="\/spots\/1\/render"/);
  assert.match(editor.headers.get('content-security-policy'),/media-src 'self' blob:;/);
  assert.doesNotMatch((await get('/')).headers.get('content-security-policy'),/blob:/);
  for (const asset of ['/record.js','/microphone.js']) assert.equal((await get(asset)).status,200);
});

test('client approval during a voice render preserves the original recording and blocks stale retries', async t => {
  const take = token();
  const form = {version:'1',take};
  let review;
  const {db,get,post} = await fixture(t,async () => {
    // A different tab shared this take while the provider worked.
    await post('/spots/1/share',form);
    review = '/review/'+db.prepare('SELECT review FROM takes').get().review;
    await post(review,{decision:'approved'});
    return Buffer.from('replacement');
  });
  db.prepare('INSERT INTO takes(spot,id,version,mime,audio) VALUES (1,?,1,?,?)')
    .run(take,'audio/mpeg',Buffer.from('original'));
  const editor = await (await get('/spots/1')).text();
  assert.match(editor,/Record a new version/);
  assert.match(editor,/Replace this recording[^]*?action="\/spots\/1\/render"/);
  assert.equal((await post('/spots/1/render',form)).status,409);
  assert.equal(await (await get(review+'/download')).text(),'original');
  assert.doesNotMatch((await get(review)).headers.get('content-security-policy'),/blob:/);
  const shared = await (await get('/spots/1')).text();
  assert.match(shared,/id="client-review"[^]*?Approved for download/);
  assert.doesNotMatch(shared,/id="record-actions"/);
  assert.equal((await post('/spots/1/render',form)).status,409);
  db.exec('UPDATE takes SET expires=0');
  assert.equal((await post('/spots/1/render',form)).status,409);
  assert.equal(db.prepare('SELECT sum(count) attempts FROM render_usage').get().attempts,1);
  assert.equal(await (await get('/spots/1/audio')).text(),'original');
});

test('a full shared volume pauses new audio with space left for existing work',async t=>{
  const {db} = await fixture(t);
  const mib = 1024*1024;
  assert.throws(()=>requireAudioSpace(db,1,1,mib,65*mib),{status:503});
  assert.doesNotThrow(()=>requireAudioSpace(db,1,1,mib,66*mib));
});
