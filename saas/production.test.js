import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest,openDatabase,token } from './db.js';

const temporaryWorkspace = ()=>mkdtempSync(path.join(tmpdir(),'studio-productions-'));

const origin = 'http://localhost:3100';
async function setup(t) {
  const root = temporaryWorkspace();
  const db = openDatabase(root);
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  db.exec(`INSERT INTO stations VALUES(1,'North','north@example.test','',''),(2,'South','south@example.test','','');
    INSERT INTO members VALUES(1,1,'engineer@example.test','','');
    INSERT INTO clients VALUES (1,1,'Lantern Books'),(2,2,'Private business');
    INSERT INTO spots(id,station,client,title,brief,script,target) VALUES
      (1,1,1,'Book launch','Private offer','Get 15% off & save with our library card.',15),
      (2,1,NULL,'Coffee hour','Sunday','Fresh coffee, every day.',30),
      (3,2,2,'Private project','Other station','Library card for South',60),
      (4,1,1,'Signing event','Details','',60);`);
  function session(station,member=false) {
    const raw=token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),station,Date.now()+60000);
    if (member) db.prepare('INSERT INTO member_sessions VALUES (?,1)').run(digest(raw));
    return 'radio_station_session='+raw;
  }
  const north=session(1),team=session(1,true),south=session(2);
  const get=(url,cookie=north)=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post=(url,body,cookie=north,site=origin)=>fetch(base+url,{
    method:'POST',headers:{cookie,origin:site},body:new URLSearchParams(body),redirect:'manual'
  });
  const link=token(),take=token();
  db.prepare(`INSERT INTO takes(spot,id,version,mime,audio,review,expires,decision) VALUES
    (1,?,1,'audio/mpeg',?,?,?,'approved')`).run(take,Buffer.from('sample take'),link,Date.now()+60000);
  const library=async (params={},cookie=north)=>(await get('/?'+new URLSearchParams(params),cookie)).text();
  return {db,get,post,library,north,team,south,link,take};
}

const titles = html=>[...html.matchAll(/class="spot-title"[^>]*>([^<]+)</g)].map(m=>m[1]).sort();
const favorite = {field:'favorite',value:'1'};
const archive = {field:'archived',value:'1'};
const organize = '/library/1/organize';

test('favorites and archives are shared by the team and preserve approvals, downloads and filter context',async t=>{
  const {library,post,get,team,south,link,take}=await setup(t);
  const context={view:'favorites',status:'approved',q:'15% off & save'};
  assert.deepEqual(titles(await library(context)),[]);
  const marked=await post(organize,{...favorite,...context},team);
  assert.equal(marked.status,303);
  const location=new URL(marked.headers.get('location'),origin);
  assert.equal(location.origin,origin);
  assert.equal(location.hash,'#commercials');
  assert.deepEqual(Object.fromEntries(location.searchParams),context);
  assert.equal((await post(organize,favorite)).status,303);
  assert.deepEqual(titles(await library(context)),['Book launch']);
  assert.deepEqual(titles(await library({view:'favorites'},south)),[]);
  assert.match(await library(),/Unfavorite · Book launch/);
  assert.equal((await post(organize,archive,team)).status,303);
  const home=await library();
  assert.doesNotMatch(home,/Book launch/);
  assert.match(home,/Approved<b>0<\/b>/);
  assert.deepEqual(titles(await library({view:'favorites'})),[]);
  const archived=await library({...context,view:'archive'},team);
  assert.deepEqual(titles(archived),['Book launch']);
  assert.match(archived,/Restore · Book launch/);
  assert.equal(await (await get('/review/'+link+'/download','')).text(),'sample take');
  assert.equal((await get('/spots/1/package?take='+take)).status,200);
  assert.equal((await post(organize,{...archive,value:'0'})).status,303);
  assert.deepEqual(titles(await library({view:'favorites'},team)),['Book launch']);
  assert.equal((await post(organize,{...favorite,value:'0'})).status,303);
  assert.deepEqual(titles(await library({view:'favorites'})),[]);
  assert.deepEqual(titles(await library({view:'archive'})),[]);
  assert.match(await library(),/Approved<b>1<\/b>/);
});

test('script search uses literal text and composes with status, client and workspace boundaries',async t=>{
  const {db,library,south}=await setup(t);
  assert.deepEqual(titles(await library({q:'  LIBRARY CARD '})),['Book launch']);
  assert.deepEqual(titles(await library({q:'library card'},south)),['Private project']);
  assert.deepEqual(titles(await library({q:'%'})),['Book launch']);
  assert.deepEqual(titles(await library({q:'lantern'})),['Book launch','Signing event']);
  assert.deepEqual(titles(await library({q:'lantern',status:'draft'})),['Signing event']);
  assert.deepEqual(titles(await library({status:'scripted'})),['Coffee hour']);
  assert.deepEqual(titles(await library({q:'Private offer'})),[]);
  const malformed=await library({q:'"><img src=x>',status:'constructor',view:'bad'});
  assert.doesNotMatch(malformed,/<img src=x>|Private project|Private business/);
  assert.match(malformed,/&lt;img src=x&gt;/);
  db.prepare('INSERT INTO snap_requests VALUES(2,?,1,?)').run(token(),Date.now()+30000);
  assert.deepEqual(titles(await library({status:'waiting'})),['Coffee hour']);
  db.exec('UPDATE snap_requests SET expires=1');
  assert.deepEqual(titles(await library({status:'waiting'})),[]);
  assert.deepEqual(titles(await library({status:'scripted'})),['Coffee hour']);
  db.prepare(`INSERT INTO takes(spot,id,version,mime,audio,review,expires)
    VALUES(2,?,1,'audio/wav',zeroblob(1),?,?)`).run(token(),token(),Date.now()+60000);
  assert.deepEqual(titles(await library({status:'review'})),['Coffee hour']);
  db.exec('UPDATE takes SET expires=1');
  assert.deepEqual(titles(await library({status:'expired'})),['Coffee hour']);
  assert.deepEqual(titles(await library({status:'approved'})),['Book launch']);
  db.exec("UPDATE takes SET decision='changes' WHERE spot=2");
  assert.deepEqual(titles(await library({status:'changes'})),['Coffee hour']);
  assert.deepEqual(titles(await library({status:'expired'})),[]);
});

test('organization changes are scoped and validated even when someone guesses an existing spot ID',async t=>{
  const {db,post,library,north,south,team}=await setup(t);
  assert.equal((await post(organize,archive,'')).headers.get('location'),'/login');
  assert.equal((await post(organize,archive,north,'https://elsewhere.example.test')).status,403);
  for (const form of [{field:'station',value:1},{field:'archived',value:2},{field:'favorite'},
    [['field','favorite'],['field','archived'],['value','1']]]) {
    assert.equal((await post(organize,form)).status,400);
  }
  assert.equal((await post('/library/999/organize',favorite)).status,404);
  assert.equal((await post('/library/3/organize',favorite)).status,404);
  assert.equal((await post(organize,archive,south)).status,404);
  assert.equal(db.prepare('SELECT count(*) n FROM spot_organization').get().n,0);
  assert.equal((await post(organize,favorite)).status,303);
  assert.equal((await post(organize,archive,south)).status,404);
  db.prepare('INSERT INTO trial_periods VALUES (1,?)').run(Date.now());
  for (const cookie of [north,team]) {
    assert.equal((await post(organize,archive,cookie)).status,403);
    const html=await library({view:'favorites'},cookie);
    assert.deepEqual(titles(html),['Book launch']);
    assert.doesNotMatch(html,/\/library\/1\/organize/);
    assert.match(html,/Download Book launch/);
  }
});

function editFields(html,route) {
  const form=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(m=>m[0])
    .find(form=>form.includes('action="'+route+'"') && form.includes('name="request_id"'));
  assert.ok(form,route);
  return Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)]
    .map(([,name,value])=>[name,value]));
}

test('target changes preserve the original approved take, fork idempotently and reject stale edits',async t=>{
  const {db,get,post,link,south}=await setup(t);
  const original=await (await get('/spots/1')).text();
  const fork='/spots/1/versions';
  const details='/spots/2/details';
  const fields=editFields(original,fork);
  const draft=await (await get('/spots/2')).text();
  const edit={...editFields(draft,details),title:'Coffee hour',brief:'Sunday'};
  for (const target of ['','0','45','15.0','015','60sec','-30']) {
    assert.equal((await post(fork,{...fields,target})).status,400);
    assert.equal((await post(details,{...edit,target})).status,400);
  }
  const next={...fields,target:60};
  assert.equal((await post(fork,next,south)).status,404);
  assert.equal((await post(fork,next)).headers.get('location'),'/spots/5');
  assert.equal((await post(fork,next)).headers.get('location'),'/spots/5');
  assert.equal((await post(fork,{...next,target:30})).status,409);
  assert.equal((await post(details,{...edit,target:15})).headers.get('location'),'/spots/2');
  assert.equal((await post(details,{...edit,target:60})).status,409);
  const copy={...editFields(original,'/spots/1/script'),script:'Our spring book sale is here.'};
  assert.equal((await post('/spots/1/script',copy)).status,303);
  const change={...editFields(original,'/spots/1/details'),title:'Book launch',brief:'Private offer',target:30};
  assert.equal((await post('/spots/1/details',change)).headers.get('location'),'/spots/7');
  assert.deepEqual(db.prepare('SELECT target FROM spots ORDER BY id').all().map(r=>r.target),[15,15,60,60,60,15,30]);
  assert.equal(await (await get('/review/'+link+'/download','')).text(),'sample take');
  assert.match(await (await get('/review/'+link,'')).text(),/Version 1 · 15 sec target/);
});

test('opening a pre-target workspace preserves saved copy and audio and migrates only once',t=>{
  const root=temporaryWorkspace();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const legacy=openDatabase(root);
  try {
    legacy.exec(`ALTER TABLE spots DROP COLUMN target;
      INSERT INTO stations VALUES(1,'North','north@example.test','','');
      INSERT INTO spots VALUES (9,1,NULL,'Historic','Previous brief','Original',4);`);
    legacy.prepare(`INSERT INTO takes (spot,id,version,mime,audio) VALUES (9,?,4,'audio/wav',?)`)
      .run(token(),Buffer.from('previous recording'));
  } finally { legacy.close(); }
  for (const target of [30,60]) {
    const db=openDatabase(root);
    try {
      const spot=db.prepare('SELECT target,script,version FROM spots WHERE id=9').get();
      assert.deepEqual({...spot},{target,script:'Original',version:4});
      assert.equal(Buffer.from(db.prepare('SELECT audio FROM takes WHERE spot=9').get().audio).toString(),'previous recording');
      if (target===30) {
        db.exec('UPDATE spots SET target=60 WHERE id=9');
        assert.throws(()=>db.exec('UPDATE spots SET target=45 WHERE id=9'),/CHECK constraint/);
      }
    } finally { db.close(); }
  }
});
