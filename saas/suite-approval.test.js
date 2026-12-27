import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase,token,digest } from './db.js';
import { createApp } from './app.js';
import { dispatchApprovalMail } from './approval-mail.js';
import { createSuiteApprovalSender } from './suite-approval.js';
import { radioOrigin as origin,edisonIssuer } from './edison-sso.js';

const env={RADIO_SAAS_SUITE_APPROVALS:'1'};
const accepted=()=>new Response(null,{status:204});
const available=()=>new Response(null,{status:204,headers:{allow:'OPTIONS, POST'}});

async function setup(t,{probe=available,deliver}={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'radio-suite-review-'));
  const db=openDatabase(dir);
  const calls=[],deliveries=[];
  const sender=createSuiteApprovalSender(origin,env,async (url,params)=>{
    calls.push({url,...params});
    if (params.method==='OPTIONS') return probe();
    const body=JSON.parse(params.body);
    if (deliver) return deliver(body,dispatch,db);
    const result=await dispatch(body);
    deliveries.push(await result.json());
    return accepted();
  });
  const config={db,origin,sendApprovalMail:sender};
  const server=createApp(config).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port;
  db.exec(`INSERT INTO stations VALUES(1,'Studio','owner@example.test','','');
    INSERT INTO clients VALUES(1,1,'Private customer');
    INSERT INTO spots(id,station,client,title,brief,script) VALUES(42,1,1,'Monday <live>','Private strategy','Private script.');
    INSERT INTO station_branding VALUES(1,'FM & Co','The "best" hour','mint',NULL,'revision');`);
  const session=token(),take=token(),cookie='radio_station_session='+session;
  db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES(42,?,1,'audio/wav',X'00')").run(take);
  db.prepare('INSERT INTO sessions VALUES(?,1,?)').run(digest(session),Date.now()+60000);
  const url='/spots/42/approval-mail';
  const post=(path,fields)=>fetch(base+path,{method:'POST',headers:{cookie,origin},body:new URLSearchParams(fields),redirect:'manual'});
  const draft={version:'1',take,request_id:token(),channel:'suite',email:'test+radio@example.com',delivery:'1',notify:'1',reminder:'1'};
  const invite=changes=>post(url,{...draft,...changes});
  const dispatch=(body,headers={})=>fetch(base+'/approval-mail/dispatch',{method:'POST',
    headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),redirect:'manual'});
  const editor=async()=> (await fetch(base+'/spots/42',{headers:{cookie}})).text();
  const job=()=>db.prepare("SELECT * FROM approval_mail_jobs WHERE kind='invite'").get();
  const flush=(time,sendApprovalMail=sender)=>dispatchApprovalMail({...config,now:time,sendApprovalMail});
  return {invite,editor,dispatch,job,flush,calls,deliveries,db,post,draft};
}

test('Suite approval mail needs explicit setup on the registered Radio origin',async t=>{
  assert.equal(createSuiteApprovalSender('https://local.test',env),undefined);
  assert.equal(createSuiteApprovalSender(origin,{}),undefined);
  const {editor,invite,calls,job}=await setup(t,{probe:()=>new Response('',{status:200})});
  assert.doesNotMatch(await editor(),/mail-invite/);
  assert.equal((await invite()).status,503);
  assert.equal(calls.length,1);
  assert.equal(job(),undefined);
});

test('only one review ticket per job and only public template fields reach EDISON',async t=>{
  const {editor,invite,calls,deliveries,db,post,flush,job,dispatch}=await setup(t);
  assert.match(await editor(),/Smart 1 Suite sends/);
  assert.equal((await invite({channel:''})).status,409);
  assert.equal((await invite()).status,303);
  assert.equal((await invite()).status,303);
  assert.equal(deliveries.length,1);
  assert.equal(job().status,'sent');
  const {review,expires}=db.prepare('SELECT review,expires FROM takes').get();
  const payload={kind:'invite',to:'test+radio@example.com',brand:'FM & Co',title:'Monday <live>',
    slogan:'The "best" hour',theme:'mint',expires,spot:42,review};
  assert.deepEqual(deliveries[0],payload);
  assert.equal(calls.length,2);
  for (const item of calls) {
    assert.equal(item.url,edisonIssuer+'/account/radio/review');
    assert.equal(item.redirect,'error');
  }
  assert.match(calls[1].body,/^\{"ticket":"[0-9a-f]{64}"\}$/);
  assert.equal((await dispatch(JSON.parse(calls[1].body))).status,403);
  const future=Date.now()+86400001;
  assert.equal(await flush(future),true);
  assert.deepEqual(deliveries[1],{...payload,kind:'reminder'});
  assert.equal((await post('/review/'+review,{decision:'approved'})).status,303);
  await flush(future);
  await flush(future);
  assert.deepEqual(deliveries.find(d=>d.kind==='approved'),{...payload,to:'owner@example.test',kind:'approved',review:''});
  assert.deepEqual(deliveries.find(d=>d.kind==='delivery'),{...payload,kind:'delivery'});
});

test('no replay after Suite receives a ticket even when acknowledgement is lost',async t=>{
  const codes=[];
  const {invite,flush,job,editor}=await setup(t,{deliver:async(body,dispatch)=>{
    codes.push((await dispatch(body,{origin})).status,(await dispatch({...body,to:'other@example.test'})).status);
    const r=await dispatch(body);
    codes.push(r.status,r.headers.get('cache-control'),(await dispatch(body)).status);
    throw new Error('Lost acknowledgement');
  }});
  await invite();
  assert.deepEqual(codes,[403,403,200,'no-store',403]);
  assert.equal(job().status,'unconfirmed');
  assert.match(await editor(),/delivery unconfirmed/);
  assert.equal(await flush(Date.now()+600000),false);
});

test('temporary failure before redemption can retry only through the chosen service',async t=>{
  let attempts=0;
  const {invite,flush,job,dispatch,calls}=await setup(t,{deliver:async (body,redeem)=>{
    if (++attempts===1) throw new Error('Network offline');
    await redeem(body);
    return accepted();
  }});
  await invite();
  assert.equal(job().status,'queued');
  assert.equal((await dispatch(JSON.parse(calls[1].body))).status,403);
  const other=t.mock.fn();
  assert.equal(await flush(job().due,other),false);
  assert.equal(other.mock.callCount(),0);
  assert.equal(await flush(job().due),true);
  assert.equal(job().status,'sent');
  assert.equal(attempts,2);
});

test('revoking a review during handoff prevents any recipient disclosure',async t=>{
  let result;
  const {invite,job}=await setup(t,{deliver:async(body,dispatch,db)=>{
    db.exec('UPDATE takes SET review=NULL,expires=NULL');
    result=await dispatch(body);
    return accepted();
  }});
  await invite();
  assert.equal(result.status,403);
  assert.doesNotMatch(await result.text(),/example.com/);
  assert.notEqual(job().status,'sent');
});

test('an approval while the provider is acknowledging the invite triggers one delivery and no reminder',async t=>{
  let studio;
  studio=await setup(t,{deliver:async(body,dispatch)=>{
    const payload=await (await dispatch(body)).json();
    if (payload.kind==='invite') await studio.post('/review/'+payload.review,{decision:'approved'});
    return accepted();
  }});
  await studio.invite();
  assert.equal(studio.job().status,'sent');
  const jobs=studio.db.prepare("SELECT kind FROM approval_mail_jobs WHERE status='queued' ORDER BY kind").all();
  assert.deepEqual(jobs.map(j=>j.kind),['approved','delivery']);
});

test('an account removed while the ticket is pending receives no details or mail',async t=>{
  let response;
  const {invite,job}=await setup(t,{deliver:async (body,dispatch,db)=>{
    db.exec("UPDATE stations SET email='different@example.test'");
    response=await dispatch(body);
    return accepted();
  }});
  await invite();
  assert.equal(response.status,403);
  assert.doesNotMatch(await response.text(),/example.com/);
  assert.notEqual(job().status,'sent');
});
