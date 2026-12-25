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

test('new approvals, feedback and phone receipts update each teammate separately and never cross stations',async t=>{
  const {db,get,post,team,south,take,link}=await setup(t);
  const count=async cookie=>(await (await get('/updates/count',cookie)).json()).unread;
  assert.equal((await get('/updates','')).headers.get('location'),'/login');
  assert.equal(await count(),0);
  const reviewer='Private reviewer';
  db.prepare('INSERT INTO review_signoffs VALUES(?,?,?)').run(take,reviewer,Date.now());
  const inbox=await (await get('/updates')).text();
  assert.match(inbox,/Approved/);
  assert.match(inbox,/Book launch/);
  assert.doesNotMatch(inbox,new RegExp(reviewer+'|'+take+'|'+link+'|Private offer'));
  assert.equal(await count(),1);
  assert.equal(await count(team),1);
  assert.equal(await count(south),0);
  const through=inbox.match(/name="through" type="hidden" value="(\d+)"/)[1];
  assert.equal((await post('/updates/read',{through},south)).status,409);
  assert.equal((await post('/updates/read',{through:'1e3'})).status,400);
  assert.equal((await post('/updates/read',{through},team,'http://elsewhere.test')).status,403);
  const voice=token(),key=token();
  db.prepare("INSERT INTO takes VALUES(2,?,1,'audio/wav',zeroblob(10),?,?,null,null)").run(voice,key,Date.now()+60000);
  db.prepare("INSERT INTO snap_receipts VALUES(?,?,'v1','North')").run(voice,Date.now());
  const review='/review/'+key;
  assert.equal((await post(review,{decision:'changes',note:'Private comment'},'')).status,303);
  assert.equal(await count(),3);
  const response=await post('/updates/read',{through});
  assert.equal(response.status,303);
  assert.equal(await count(),2);
  assert.equal(await count(team),3);
  const changed=await (await get('/updates')).text();
  assert.match(changed,/Changes requested/);
  assert.match(changed,/Recording received/);
  assert.doesNotMatch(changed,/Private comment/);
  assert.doesNotMatch(await (await get('/updates',south)).text(),/Book launch|Coffee hour/);
  assert.doesNotMatch(await (await get(review,'')).text(),/id="updates-bell"/);
  db.prepare("DELETE FROM review_signoffs WHERE take=?").run(voice);
  assert.equal(await count(),1);
  db.prepare('DELETE FROM takes WHERE id=?').run(voice);
  assert.equal(await count(),0);
  assert.equal((await post('/updates/read',{through},team)).status,303);
  assert.equal(await count(team),0);
  db.exec('DELETE FROM members WHERE id=1');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM studio_seen WHERE person=1').get().n,0);
  assert.equal((await get('/updates/count',team)).status,303);
});

test('updates use stable paging, escaped names and a read marker that cannot move backwards',async t=>{
  const {db,get,post}=await setup(t);
  for(let i=0;i<32;i++){
    const id=db.prepare("INSERT INTO spots (station,title,script,brief) VALUES(1,?,'text','test')").run('New <spot> '+i).lastInsertRowid;
    const take=token();
    db.prepare("INSERT INTO takes (spot,id,version,mime,audio,decision) VALUES(?,?,1,'audio/wav',zeroblob(1),'approved')").run(id,take);
    db.prepare("INSERT INTO review_signoffs VALUES(?,'',?)").run(take,Date.now());
  }
  const inbox=await (await get('/updates')).text();
  assert.equal(inbox.match(/class="update-item unread"/g).length,30);
  assert.match(inbox,/New &lt;spot&gt; 31/);
  const cursor=inbox.match(/href="(\/updates\?before=\d+)"/)[1];
  const second=await (await get(cursor)).text();
  assert.equal(second.match(/class="update-item unread"/g).length,2);
  assert.doesNotMatch(second,/name="through"/);
  assert.equal((await post('/updates/read',{through:'32'})).status,303);
  assert.equal((await post('/updates/read',{through:'3'})).status,303);
  assert.deepEqual(await (await get('/updates/count')).json(),{unread:0});
});

test('script history keeps only the last ten edits and stays out of client links and exports',async t=>{
  const {db,get,post,south,team}=await setup(t);
  const url='/spots/2';
  for(let i=0;i<12;i++){
    const html=await (await get(url)).text();
    const fields=editFields(html,url+'/script');
    const saved=await post(url+'/script',{...fields,script:'Offer '+i+' <draft>'});
    assert.equal(saved.status,303);
  }
  const earlier=await (await get(url,team)).text();
  assert.match(earlier,/Earlier scripts \(10\)/);
  assert.match(earlier,/Offer 1 &lt;draft&gt;/);
  assert.doesNotMatch(earlier,/Offer 0 |Fresh coffee|<draft>/);
  assert.equal((await get(url,south)).status,404);
  assert.equal(await (await get(url+'/script.txt')).text(),'Offer 11 <draft>');
  const link=token();
  db.prepare(`INSERT INTO takes (spot,id,version,mime,audio,review,expires)
    VALUES(2,?,13,'audio/mpeg',zeroblob(1),?,?)`).run(token(),link,Date.now()+60000);
  const client=await (await get('/review/'+link,'')).text();
  assert.match(client,/Offer 11 &lt;draft&gt;/);
  assert.doesNotMatch(client,/Earlier scripts|Offer 1 |Offer 10 /);
  const fork=await post(url+'/script',{...editFields(earlier,url+'/script'),script:'Go back to an earlier offer.'});
  assert.notEqual(fork.headers.get('location').split('?')[0],url);
  assert.doesNotMatch(await (await get(fork.headers.get('location'))).text(),/Earlier scripts/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM script_history').get().n,10);
});

test('printable script is station-only, identifies the correct slot and contains no production controls or private notes',async t=>{
  const {get,team,south,link,take}=await setup(t);
  const route='/spots/1/copy-sheet';
  assert.equal((await get(route,'')).status,303);
  assert.equal((await get(route,south)).status,404);
  assert.equal((await get('/spots/4/copy-sheet',team)).status,404);
  const sheet=await get(route,team);
  assert.equal(sheet.status,200);
  assert.equal(sheet.headers.get('cache-control'),'no-store');
  const text=await sheet.text();
  assert.match(text,/North · Lantern Books/);
  assert.match(text,/Version 1 · 15s target/);
  assert.match(text,/Get 15% off &amp; save/);
  assert.doesNotMatch(text,new RegExp('Private offer|engineer@|/review/|<form|'+link+'|'+take));
});
