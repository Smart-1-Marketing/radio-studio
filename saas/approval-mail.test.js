import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase,token,digest } from './db.js';
import { createApp } from './app.js';
import { dispatchApprovalMail,createApprovalSender,startApprovalWorker } from './approval-mail.js';

const day=86400000;
const origin='https://radio.example.test';
const route='/spots/1/approval-mail';
const recipient='buyer@example.test';

async function setup(t,{disabled=false,respond}={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'radio-mail-'));
  const db=openDatabase(dir);
  const sent=[];
  const sendApprovalMail=disabled?null:async item=>{sent.push(item); await respond?.(item);};
  const options={db,origin,sendApprovalMail};
  const server=createApp(options).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  db.exec(`INSERT INTO stations VALUES(1,'Private workspace','owner@example.test','',''),(2,'Elsewhere','other@example.test','','');
    INSERT INTO members VALUES(1,1,'producer@example.test','','');
    INSERT INTO clients VALUES(1,1,'Confidential client');
    INSERT INTO client_profiles VALUES(1,1,'buyer@example.test','Secret notes',1);
    INSERT INTO station_branding VALUES(1,'Maple & Lake','Local voices','mint',NULL,'revision');
    INSERT INTO spots(id,station,client,title,brief,script) VALUES(1,1,1,'Fall <Sale>','Private strategy','Listen to the morning show.');
    INSERT INTO trial_periods VALUES(1,${Date.now()+15*day});`);
  const take=token();
  db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES(1,?,1,'audio/wav',?)").run(take,Buffer.from('audio'));
  function session(id,member=false) {
    const key=token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(key),id,Date.now()+60000);
    if (member) db.prepare('INSERT INTO member_sessions VALUES(?,1)').run(digest(key));
    return 'radio_station_session='+key;
  }
  const owner=session(1), other=session(2),staff=session(1,true);
  const post=(url,fields,cookie=owner,site=origin)=>fetch(base+url,{
    method:'POST',headers:{cookie,origin:site},body:new URLSearchParams(fields),redirect:'manual'
  });
  const get=(url,cookie='')=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const editor=async()=>(await get('/spots/1',owner)).text();
  const form={version:'1',take,request_id:token(),email:recipient,delivery:'1',notify:'1',reminder:'2'};
  const review=()=>db.prepare('SELECT review FROM takes WHERE spot=1').get()?.review;
  const send=async(fields={},cookie)=>post(route,{...form,...fields},cookie);
  const due=(kind)=>db.prepare('SELECT due FROM approval_mail_jobs WHERE kind=?').get(kind)?.due;
  async function flush(now=Date.now()+100) {
    for(let n=0;n<15;n++) if (!await dispatchApprovalMail({...options,now})) return;
    assert.fail('mail queue did not settle');
  }
  return {db,dir,sent,options,staff,owner,other,form,send,post,get,editor,review,due,flush};
}

test('send a branded review once, remind once, then deliver only after approval',async t=>{
  const {db,sent,staff,send,post,get,review,due,editor,flush}=await setup(t);
  const html=await editor();
  assert.match(html,/class="mail-invite"/);
  assert.match(html,/value="buyer@example.test"/);
  assert.match(html,/No reminder/);
  assert.match(html,/Advanced options/);
  const responses=await Promise.all([send({},staff),send({},staff)]);
  assert.deepEqual(responses.map(r=>r.status),[303,303]);
  assert.equal(responses[0].headers.get('location'),'/spots/1#client-review');
  assert.equal(sent.length,1);
  const link='/review/'+review();
  const invite=sent[0];
  assert.equal(invite.to,recipient);
  assert.match(invite.subject,/Maple & Lake/);
  assert.match(invite.html,/Maple &amp; Lake/);
  assert.match(invite.html,/Local voices/);
  assert.match(invite.html,/Fall &lt;Sale&gt;/);
  assert.match(invite.html,/#79dabe/);
  assert.ok(invite.text.includes(origin+link));
  assert.ok(invite.html.includes(origin+link));
  assert.doesNotMatch(JSON.stringify(invite),/Private|Confidential|Secret|morning show|producer@|owner@|\/spots\//);
  assert.doesNotMatch(await (await get(link)).text(),/buyer@|producer@|owner@/);
  assert.equal((await get(link+'/download')).status,403);
  const reminder=due('reminder');
  assert.ok(reminder>Date.now()+day);
  await flush(reminder-1);
  assert.equal(sent.length,1);
  await Promise.all([flush(reminder),flush(reminder)]);
  assert.equal(sent.length,2);
  assert.match(sent[1].subject,/waiting for review/);
  assert.equal(sent[1].to,recipient);
  assert.match(await editor(),/Reminder sent/);
  assert.equal((await post(link,{decision:'approved',reviewer:'Reviewer'},'')).status,303);
  assert.equal((await post(link,{decision:'approved'},'')).status,409);
  await flush();
  assert.equal(sent.length,4);
  assert.equal(new Set(sent.map(m=>m.idempotencyKey)).size,4);
  const delivery=sent.find(m=>m.subject.startsWith('Your approved'));
  assert.equal(delivery.to,recipient);
  assert.ok(delivery.text.includes(origin+link));
  assert.doesNotMatch(JSON.stringify(delivery),/Reviewer|\/spots\/|attachments/);
  assert.equal((await get(link+'/download')).status,200);
  const producer=sent.find(m=>m.to==='producer@example.test');
  assert.ok(producer.text.includes(origin+'/spots/1#client-review'));
  assert.doesNotMatch(producer.html,/\/review\//);
  assert.equal(db.prepare('SELECT count(*) n FROM approval_mail').get().n,1);
});

test('a change decision via the collection cancels reminders and tells only the producer',async t=>{
  const {db,sent,send,post,form,flush}=await setup(t);
  await send();
  assert.equal((await post('/approvals',{client:1,take:form.take})).status,303);
  const {token:key,id}=db.prepare('SELECT token,i.id FROM approval_boards b JOIN approval_items i ON i.board=b.id').get();
  assert.equal((await post('/listen/'+key+'/'+id,{decision:'changes',reviewer:'Sam',note:'Secret changes'},'')).status,303);
  await flush(Date.now()+3*day);
  assert.equal(sent.length,2);
  assert.equal(sent[1].to,'owner@example.test');
  assert.match(sent[1].subject,/Changes requested/);
  assert.doesNotMatch(JSON.stringify(sent[1]),/buyer@|Sam|Secret|\/review\//);
});

test('disabling email keeps all manual actions and creates no link or job',async t=>{
  const {db,sent,send,editor,review}=await setup(t,{disabled:true});
  const html=await editor();
  assert.match(html,/Create review link/);
  assert.match(html,/Automated emails/);
  assert.match(html,/connect a verified sender/);
  assert.doesNotMatch(html,/Send review/);
  assert.equal((await send()).status,503);
  assert.equal(sent.length,0);
  assert.equal(review(),null);
  assert.equal(db.prepare('SELECT count(*) n FROM approval_mail').get().n,0);
  assert.equal(createApprovalSender({RESEND_API_KEY:'test',RADIO_RESET_FROM:'reset@example.test'}),undefined);
});

test('one matching link, exact take, recipient, access and sender are required',async t=>{
  const {send,review,form,other,post,sent}=await setup(t);
  assert.equal((await send({},other)).status,404);
  assert.equal((await send({},'')).headers.get('location'),'/login');
  assert.equal((await post(route,form,undefined,'https://foreign.example.test')).status,403);
  for (const email of ['', 'x@test', 'buyer@invalid..net', 'buyer@abc.test,other@test.test','a@test.test\nCc: someone']) {
    assert.equal((await send({email})).status,400);
  }
  for (const bad of [{delivery:'yes'},{notify:'false'},{reminder:'4'},{request_id:'bad'},{review:'bad'}])
    assert.equal((await send(bad)).status,400);
  for (const stale of [{take:token()},{version:2},{review:token()}]) assert.equal((await send(stale)).status,409);
  assert.equal(review(),null);
  assert.equal(sent.length,0);
  await post('/spots/1/share',form);
  assert.equal((await send()).status,409);
  const current=review();
  assert.equal((await send({review:current})).status,303);
  assert.equal(review(),current);
  assert.equal((await send({review:current,email:'different@example.test'})).status,409);
  assert.equal((await send({review:current,request_id:token()})).status,409);
  assert.equal(sent.length,1);
});

test('recipient can stop follow-ups without disabling approval or producer update',async t=>{
  const {sent,send,post,get,review,flush}=await setup(t);
  await send();
  const link='/review/'+review();
  assert.match(await (await get(link)).text(),/Stop follow-up emails/);
  assert.equal((await post(link+'/mute',{},'')).status,303);
  assert.match(await (await get(link)).text(),/Follow-up emails stopped/);
  await flush(Date.now()+3*day);
  assert.equal(sent.length,1);
  await post(link,{decision:'approved'},'');
  await flush();
  assert.equal(sent.length,2);
  assert.equal(sent[1].to,'owner@example.test');
  assert.equal((await get(link+'/download')).status,200);
});

test('producer can cancel the schedule while keeping the review active',async t=>{
  const {sent,send,post,review,flush,form,other}=await setup(t);
  await send();
  const url=route+'/stop';
  assert.equal((await post(url,form,other)).status,404);
  assert.equal((await post(url,form)).status,303);
  assert.equal((await post('/review/'+review(),{decision:'approved'},'')).status,303);
  await flush(Date.now()+3*day);
  assert.equal(sent.length,1);
});

test('advanced settings can turn off every follow-up',async t=>{
  const {sent,send,post,review,flush,get}=await setup(t);
  await send({delivery:'0',notify:'0',reminder:'0'});
  const link='/review/'+review();
  assert.doesNotMatch(await (await get(link)).text(),/follow-up emails/);
  await post(link,{decision:'approved'},'');
  await flush(Date.now()+3*day);
  assert.equal(sent.length,1);
});

test('link revocation, rotation, take replacement, trial expiry or member removal suppress pending work',async t=>{
  for (const action of ['revoke','rotate','version','expires','member','trial']) {
    const {db,form,staff,review,send,sent,post,flush}=await setup(t);
    await send({},staff);
    const old=review();
    await post('/review/'+old,{decision:'approved'},'');
    let now=Date.now()+day;
    if (action==='revoke' || action==='rotate') {
      await post('/spots/1/revoke',{...form,review:old});
      if (action==='rotate') await post('/spots/1/share',form);
    }
    if (action==='version') db.exec('UPDATE spots SET version=2 WHERE id=1');
    if (action==='expires') now+=7*day;
    if (action==='member') db.exec('DELETE FROM members WHERE id=1');
    if (action==='trial') db.exec('UPDATE trial_periods SET ends=1');
    await flush(now);
    assert.equal(sent.length,1,action);
  }
});

test('provider timeouts retry the same private message across restart, then schedule one reminder',async t=>{
  let attempt=0;
  const {db,dir,options,sent,send,due,editor}=await setup(t,{respond:()=>{ if (!attempt++) throw new Error('timeout'); }});
  await send();
  assert.match(await editor(),/waiting to retry/);
  const when=due('invite');
  assert.equal(due('reminder'),undefined);
  db.exec("UPDATE station_branding SET display_name='Changed branding'");
  const next=openDatabase(dir);
  try {
    const after={...options,db:next};
    assert.equal(await dispatchApprovalMail({...after,now:when-1}),false);
    assert.equal(await dispatchApprovalMail({...after,now:when}),true);
    assert.equal(await dispatchApprovalMail({...after,now:when}),false);
    assert.deepEqual(sent[0],sent[1]);
    assert.equal(due('reminder'),when+2*day);
  } finally {next.close();}
});

test('bounded retry and cleanup retain neither stale messages nor private review tokens',async t=>{
  const {db,options,sent,send,due,flush,review,editor}=await setup(t,{respond:()=>{ throw new Error('timeout'); }});
  await send();
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM approval_mail').get()).includes(review()));
  for (let i=0;i<3;i++) await flush(due('invite'));
  assert.equal(sent.length,4);
  assert.match(await editor(),/could not be sent/);
  assert.equal(due('reminder'),undefined);
  db.exec('UPDATE approval_mail SET expires=1,created=0');
  const timer=startApprovalWorker(options);
  clearInterval(timer);
  assert.equal(db.prepare('SELECT count(*) n FROM approval_mail_jobs').get().n,0);
});

test('Resend adapter supplies only a single recipient, provider key and stable idempotency header',async()=>{
  const messages=[];
  const sender=createApprovalSender({RESEND_API_KEY:'test',RADIO_APPROVAL_FROM:'studio@example.test'},async(url,options)=>{
    messages.push({url,options});
    return {ok:false,status:400};
  });
  await assert.rejects(()=>sender({to:recipient,subject:'Review',text:'Hello',html:'<p>Hello</p>',idempotencyKey:'radio-1'}),
    err=>err.temporary===false);
  assert.equal(messages.length,1);
  assert.equal(messages[0].url,'https://api.resend.com/emails');
  assert.equal(messages[0].options.headers['Idempotency-Key'],'radio-1');
  assert.equal(messages[0].options.redirect,'error');
  assert.deepEqual(JSON.parse(messages[0].options.body).to,[recipient]);
});

test('a rejected invitation cannot trigger later delivery to the rejected address',async t=>{
  const {send,sent,review,post,flush,editor}=await setup(t,{respond:message=>{
    if (message.to===recipient) throw Object.assign(new Error('Rejected'),{temporary:false});
  }});
  await send();
  assert.match(await editor(),/Review could not be sent/);
  await post('/review/'+review(),{decision:'approved'},'');
  await flush(Date.now()+day);
  assert.equal(sent.length,2);
  assert.equal(sent[1].to,'owner@example.test');
});

test('closing links between sends does not bypass the per-recipient rate limit',async t=>{
  const {send,sent,review,form,post}=await setup(t);
  for(let n=0;n<10;n++) {
    assert.equal((await send({request_id:token()})).status,303);
    await post('/spots/1/revoke',{...form,review:review()});
  }
  assert.equal((await send({request_id:token()})).status,429);
  assert.equal(review(),null);
  assert.equal(sent.length,10);
});

test('existing near-expiry links reject reminders that would arrive too late',async t=>{
  const {send,db,form,review,post,sent}=await setup(t);
  await post('/spots/1/share',form);
  db.prepare('UPDATE takes SET expires=?').run(Date.now()+day);
  assert.equal((await send({review:review(),reminder:'1'})).status,409);
  assert.equal((await send({review:review(),reminder:'0'})).status,303);
  assert.equal(sent.length,1);
});
