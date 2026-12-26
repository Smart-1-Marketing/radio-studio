import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, token, digest } from './db.js';
import { createApp } from './app.js';
import { initPlans, startTrial, approveRequest } from './plans.js';
import { setOperator } from './operator.js';
import { initLaunch, launchMetrics } from './launch-metrics.js';

const origin='http://localhost:3100';
const day=86_400_000;
const dashboard='/operator/launch';

async function workspace(t,beforeApp) {
  const dir=mkdtempSync(path.join(tmpdir(),'radio-launch-'));
  const db=openDatabase(dir);
  function station(name) {
    const email=token().slice(0,10)+'@example.test';
    const id=db.prepare("INSERT INTO stations(name,email,salt,verifier) VALUES(?,?,'','')").run(name,email).lastInsertRowid;
    return {id,email};
  }
  const admin=station('Studio admin'),client=station('Local <FM>');
  if (beforeApp) beforeApp(db,client);
  const server=createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  function session({id},member) {
    const raw=token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(raw),id,Date.now()+60_000);
    if (member) {
      const record=db.prepare("INSERT INTO members(station,email,salt,verifier) VALUES(?,?,'','')")
        .run(id,'member@example.test');
      db.prepare('INSERT INTO member_sessions VALUES(?,?)').run(digest(raw),record.lastInsertRowid);
    }
    return 'radio_station_session='+raw;
  }
  setOperator(db,admin.id,admin.email,true);
  const operator=session(admin),owner=session(client),teammate=session(admin,true);
  const get=(url,cookie=operator,options={})=>fetch(base+url,{redirect:'manual',...options,headers:{cookie,...options.headers}});
  const post=(url,fields,cookie=operator,site=origin)=>get(url,cookie,{
    method:'POST',headers:{origin:site},body:new URLSearchParams(fields)
  });
  return {db,station,admin,client,get,post,operator,owner,teammate};
}

test('dashboard and cost assumptions are reserved for designated operators and expose no creative data',async t=>{
  const {db,get,post,admin,client,owner,operator,teammate}=await workspace(t);
  const fields={writing:'0.0125',render:'0.07',version:'0',days:'7'};
  assert.equal((await get(dashboard,'')).headers.get('location'),'/login');
  for (const cookie of [owner,teammate]) {
    assert.equal((await get(dashboard,cookie)).status,403);
    assert.equal((await get(dashboard+'.css',cookie)).status,403);
    assert.equal((await post(dashboard+'/rates',fields,cookie)).status,403);
  }
  assert.equal((await post(dashboard+'/rates',fields,operator,'https://other.test')).status,403);
  db.prepare("INSERT INTO clients VALUES(1,?,'Secret client')").run(client.id);
  db.prepare("INSERT INTO spots(station,client,title,brief,script) VALUES(?,1,'Private spot','Private brief','Private text')").run(client.id);
  db.prepare("INSERT INTO plan_requests(id,station,kind,requested) VALUES(17,?,'activate',1)").run(client.id);
  const page=await get(dashboard);
  assert.equal(page.headers.get('cache-control'),'no-store');
  const html=await page.text();
  assert.match(html,/Launch dashboard/);
  assert.match(html,/Local &lt;FM&gt;/);
  assert.match(html,/href="\/admin#pending-17"/);
  assert.match(html,/Set rates/);
  assert.doesNotMatch(html,/Private spot|Private brief|Private text|Secret client|@example/);
  const adminPage=await (await get('/admin')).text();
  assert.match(adminPage,/href="\/operator\/launch"/);
  assert.match(adminPage,/id="pending-17"/);
  assert.match(adminPage,/id="workspace-2"/);
  setOperator(db,admin.id,admin.email,false);
  assert.equal((await get(dashboard)).status,403);
  assert.equal((await post(dashboard+'/rates',fields)).status,403);
});

test('metering handles UTC periods and missing rates, rejects invalid or stale price assumptions',async t=>{
  const {db,post,get,client}=await workspace(t);
  const now=Date.UTC(2026,0,3,0,0,5);
  const at=delta=>new Date(now+delta*day).toISOString().slice(0,10);
  const writing=db.prepare('INSERT INTO writing_usage VALUES(?,?,?)');
  for (const [d,n] of [[0,10],[-6,2],[-7,3],[-89,4],[-90,5],[1,1]]) writing.run(client.id,at(d),n);
  db.prepare('INSERT INTO render_usage VALUES(?,?,2)').run(client.id,at(0));
  const week=launchMetrics(db,7,now);
  assert.equal(week.usage.estimate,null);
  assert.equal(week.usage.writing,12);
  assert.equal(week.usage.render,2);
  assert.equal(week.usage.daily[0].day,at(-6));
  assert.equal(week.usage.daily.at(-1).day,at(0));
  assert.equal(week.attention[0].issues[0],'Daily AI limit reached');
  db.prepare("INSERT INTO extra_credits VALUES(?,'writing',1)").run(client.id);
  assert.equal(launchMetrics(db,30,now).attention.length,0);
  assert.equal(launchMetrics(db,30,now).usage.writing,15);
  assert.equal(launchMetrics(db,90,now).usage.writing,19);
  const fields={writing:'0.0125',render:'0.07',version:'0',days:'7'};
  for (const bad of [{writing:'10000'},{render:'-5'},{render:''},{writing:'1e3'},{writing:'0.0000001'},{version:'1.0'}])
    assert.equal((await post(dashboard+'/rates',{...fields,...bad})).status,400);
  assert.equal((await post(dashboard+'/rates',fields)).headers.get('location'),dashboard+'?days=7&saved=rates#activity');
  assert.equal(launchMetrics(db,7,now).usage.estimate,.29);
  assert.equal((await post(dashboard+'/rates',fields)).status,409);
  assert.equal((await post(dashboard+'/rates',{...fields,version:'1',writing:'0',render:'0'})).status,303);
  assert.equal(launchMetrics(db,7,now).usage.estimate,0);
  const html=await (await get(dashboard+'?days=99999')).text();
  assert.match(html,/aria-current="true">30 days/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM plan_requests').get().n,0);
});

test('Suite renewals count once per paid period and conversions exclude free activation, packs and test orders',async t=>{
  const {db,get,client,station}=await workspace(t);
  const now=Date.now();
  const customer=station('Direct'),sandbox=station('Sandbox'),manual=station('Manual'),lapsed=station('Lapsed');
  for (const s of [client,customer,sandbox,manual,lapsed]) startTrial(db,s.id,now-(s===lapsed?16:2)*day);
  const pending=db.prepare("INSERT INTO plan_requests(station,kind,requested) VALUES(?,'activate',?)")
    .run(manual.id,now-100);
  approveRequest(db,pending.lastInsertRowid);
  db.prepare(`INSERT INTO suite_links VALUES(?,'abc','key','location','contact',?,'[]',?,0,NULL,NULL,NULL)`)
    .run(client.id,client.email,now-720_000);
  const order=db.prepare(`INSERT INTO suite_orders(id,station,association,kind,revision,amount,created,until,state,subscription,status,periodEnd)
    VALUES(?,?,'abc',?,'r',?,?,?, ?,?,?,?)`);
  order.run('plan',client.id,'subscription',9900,now-20*day,now,'paid','sub','active',now+3*day);
  order.run('pack',client.id,'writing',1000,now-1,now,'paid',null,'paid',0);
  order.run('open',client.id,'render',500,now-1,now,'pending',null,null,null);
  const paid=db.prepare('INSERT INTO suite_receipts VALUES(?,?,?)');
  paid.run('first','plan',now-day);
  paid.run('second','plan',now+3*day);
  paid.run('repeat','plan',now+3*day);
  paid.run('one-off','pack',0);
  for (const s of [customer,sandbox]) {
    const key=String(s.id);
    db.prepare('INSERT INTO billing_customers VALUES(?,?,?,?)').run(s.id,'nonce'+key,Number(s===customer),'cus'+key);
    db.prepare("INSERT INTO billing_orders VALUES(?,?,'subscription','price',5000,?,NULL,?,'paid')")
      .run('order'+key,s.id,now,'sub'+key);
    db.prepare("INSERT INTO billing_subscriptions VALUES(?,?,'active',?,0)").run(s.id,'sub'+key,now+day);
  }
  const metric=launchMetrics(db,30,now);
  assert.equal(metric.gross,25800);
  assert.deepEqual(metric.sources.suite,{subscription:19800,credits:1000});
  assert.equal(metric.totals.converted,2);
  assert.equal(metric.totals.trials,5);
  assert.equal(metric.totals.paid,2);
  assert.equal(metric.totals.active,1);
  assert.equal(metric.totals.expired,1);
  assert.equal(metric.totals.stale,1);
  assert.equal(metric.attention[0].href,'/admin#workspace-'+client.id);
  const html=await (await get(dashboard)).text();
  assert.match(html,/40%/);
  assert.match(html,/\$258.00/);
  assert.match(html,/EDISON sync overdue/);
  db.exec("UPDATE suite_orders SET status='canceled',periodEnd=0 WHERE id='plan'");
  const later=launchMetrics(db,30,now);
  assert.equal(later.totals.paid,1);
  assert.equal(later.totals.converted,2);
  assert.equal(later.gross,25800);
});

test('preserves historical trials but measures first review timing only after launch, including collection links',async t=>{
  const now=Date.now();
  const {db,admin,client,station}=await workspace(t,(db,client)=>{
    initPlans(db);
    startTrial(db,client.id,now-day);
  });
  const owner=station('Another');
  startTrial(db,admin.id,now-5*60_000);
  startTrial(db,owner.id,now-3*day);
  initLaunch(db);
  db.prepare("INSERT INTO clients VALUES(1,?,'Books')").run(admin.id);
  db.prepare("INSERT INTO spots(id,station,client,title,brief) VALUES(1,?,1,'One','Test')").run(admin.id);
  db.exec("INSERT INTO takes(spot,id,version,mime,audio) VALUES(1,'first',1,'audio/wav',zeroblob(32))");
  db.prepare("INSERT INTO approval_boards VALUES(1,?,1,'key',?)").run(admin.id,now+day);
  db.exec(`INSERT INTO approval_items VALUES(1,1,'first');
    DELETE FROM approval_boards WHERE id=1;
    UPDATE takes SET review='other', expires=1 WHERE spot=1;
    UPDATE takes SET review=NULL, expires=NULL WHERE spot=1`);
  const data=launchMetrics(db,30,now);
  assert.equal(data.totals.trials,3);
  assert.equal(data.totals.tracked,2);
  assert.equal(data.activated,1);
  assert.equal(data.withinTen,1);
  assert.ok(Math.abs(data.median-5*60_000)<30_000);
  assert.equal(data.attention.length,1);
  assert.equal(data.attention[0].id,owner.id);
  assert.equal(db.prepare('SELECT tracked FROM launch_trials WHERE station=?').get(client.id).tracked,0);
});

test('delivery counts full public approved downloads once across single and collection links',async t=>{
  const {db,admin,get,post}=await workspace(t);
  const now=Date.now(),key=token(),board=token();
  startTrial(db,admin.id,now-60_000);
  db.prepare("INSERT INTO clients VALUES(1,?,'Books')").run(admin.id);
  db.prepare("INSERT INTO approval_boards VALUES(1,?,1,?,?)").run(admin.id,board,now+day);
  for (let i=1;i<=4;i++) {
    db.prepare("INSERT INTO spots(id,station,client,title,brief,script) VALUES(?,?,1,'One','Test','Read')").run(i,admin.id);
    db.prepare("INSERT INTO takes(spot,id,version,mime,audio,decision) VALUES(?,?,1,'audio/wav',zeroblob(120),?)")
      .run(i,'take'+i,i<4?'approved':null);
    db.prepare('INSERT INTO approval_items(board,take) VALUES(1,?)').run('take'+i);
  }
  assert.equal((await post('/spots/1/share',{take:'take1',version:'1'})).status,303);
  db.prepare('UPDATE takes SET review=? WHERE spot=1').run(key);
  const single='/review/'+key,collection='/listen/'+board;
  const downloads=()=>launchMetrics(db).production.downloads;
  for (const [url,cookie,config,status] of [
    [single+'/audio','',{},200],[single+'/download','',{method:'HEAD'},200],
    [single+'/download','',{headers:{range:'bytes=0-3'}},206],
    [single+'/download','',{headers:{range:'bytes=1000-'}},416],
    [collection+'/4/download','',{},403],[collection+'/approved.zip','',{method:'HEAD'},200],
    ['/spots/1/audio?download=1',undefined,{},200],['/approvals/1/approved.zip',undefined,{},200]
  ]) {
    const res=await get(url,cookie,config);
    assert.equal(res.status,status);
    await res.arrayBuffer();
    assert.equal(downloads(),0);
  }
  for (const [url,total] of [
    [single+'/download',1],[single+'/download',1],[collection+'/2/download',2],
    [collection+'/approved.zip',3],[collection+'/approved.zip',3]
  ]) {
    const res=await get(url,'');
    assert.equal(res.status,200);
    await res.arrayBuffer();
    assert.equal(downloads(),total);
  }
  assert.deepEqual({...launchMetrics(db).production},{spots:4,recordings:4,approved:3,downloads:3});
});

test('repeat usage excludes linked revisions and storage includes private Edison Voice preview bytes',async t=>{
  const {db,client}=await workspace(t);
  startTrial(db,client.id);
  db.prepare("INSERT INTO clients VALUES(1,?,'Store')").run(client.id);
  const add=db.prepare("INSERT INTO spots(id,station,client,title,brief) VALUES(?,?,1,'Spot','Test')");
  add.run(1,client.id);
  add.run(2,client.id);
  db.exec("INSERT INTO spot_versions VALUES(2,1,1,2,'one','one')");
  const first=launchMetrics(db);
  assert.equal(first.totals.repeat,0);
  add.run(3,client.id);
  db.prepare(`INSERT INTO edison_voices(station,client,studio,advertiser,speaker,state,created,deadline,days,preview)
    VALUES(?,1,'Station','Business','Talent','preview',1,100,1,zeroblob(201))`).run(client.id);
  db.exec("INSERT INTO takes(spot,id,version,mime,audio) VALUES(1,'take',1,'audio/wav',zeroblob(320))");
  initLaunch(db);
  const next=launchMetrics(db);
  assert.equal(next.totals.repeat,1);
  assert.equal(next.totals.bytes,521);
  assert.equal(next.tracking,first.tracking);
});
