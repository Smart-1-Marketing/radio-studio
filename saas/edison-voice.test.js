import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase, token, digest } from './db.js';
import { audioBytes, audioLimit } from './plans.js';
import { cleanEdisonVoice, createEdisonVoice } from './edison-voice.js';
import { cutWav, micPCM } from './audio-tools.js';

const origin='http://localhost:3100';
const day=86400000;
const adult='Morgan Lee';
const details={client:'1',speaker:adult,days:'30'};
const activate='/voices/1/activate';
const render='/spots/1/edison-voice';
const choose={voice:'1',version:'1',pace:'1.1'};
const yes={confirmed:'yes'};
const permission='edison-voice-v1';
const reading=async(seconds,silent=false)=>{
  const n=44100*seconds;
  const data=new Int16Array(n);
  if (!silent) for(let i=0;i<n;i++) data[i]=i%2?-720:720;
  return Buffer.from(await cutWav(micPCM([data],44100,n),0,n).arrayBuffer());
};
const audio=await reading(31);

async function setup(t,connected=true) {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,0,1,12)});
  const dir=mkdtempSync(path.join(tmpdir(),'edison-voice-'));
  const db=openDatabase(dir);
  const provider={
    clone:t.mock.fn(async()=>({id:'private-voice',needsVerification:false})),
    speak:t.mock.fn(async()=>Buffer.from('synthetic')),
    remove:t.mock.fn(async()=>{})
  };
  const app=createApp({db,origin,edisonVoice:connected?provider:null});
  db.exec(`INSERT INTO stations VALUES (1,'Harbor FM','a@example.test','',''),(2,'Other FM','b@example.test','','');
    INSERT INTO members(station,email,salt,verifier) VALUES (1,'staff@example.test','','');
    INSERT INTO clients(station,name) VALUES (1,'Harbor Books'),(1,'Pine Market'),(2,'Harbor Books');
    INSERT INTO spots(station,client,title,brief,script) VALUES
    (1,1,'Morning','Confidential notes','Buy a book today.'),
    (1,2,'Separate client','','Different business.'),
    (2,3,'Other station','','Different station.'),
    (1,NULL,'Spec','','Spec script.');`);
  const session=(station,member=false)=>{
    const key=token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(key),station,Date.now()+400*day);
    if (member) db.prepare('INSERT INTO member_sessions VALUES (?,1)').run(digest(key));
    return 'radio_station_session='+key;
  };
  const owner=session(1),other=session(2),member=session(1,true);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port;
  const get=(url,cookie=owner)=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post=(url,fields,cookie=owner,site=origin)=>fetch(base+url,{method:'POST',headers:{cookie,origin:site},
    body:new URLSearchParams(fields),redirect:'manual'});
  const call=(step,key,fields={})=>fetch(base+'/voice/'+step,{method:'POST',headers:{origin,'X-Voice-Key':key},
    body:new URLSearchParams(fields),redirect:'manual'});
  const personal=token();
  const send=(key,{name=adult,scope=permission,body=audio,site=origin,secret=personal}={})=>fetch(base+'/voice/reading',{
    method:'POST',headers:{origin:site,'X-Voice-Key':key,'X-Voice-Name':encodeURIComponent(name),
      'X-Voice-Personal':secret,'X-Voice-Consent':scope,'Content-Type':'audio/wav'},body,redirect:'manual'
  });
  const invite=async()=>{
    const response=await post('/voices',details);
    assert.equal(response.status,200);
    const key=/\/voice#([a-f0-9]{64})/.exec(await response.text())?.[1];
    assert.ok(key);
    return key;
  };
  const enable=async()=>{
    const key=await invite();
    assert.equal((await send(key)).status,200);
    const receipt=(await call('preview',personal)).headers.get('x-preview-receipt');
    assert.equal((await call('approve',personal,{receipt,permission})).status,200);
    assert.equal((await post(activate,yes)).status,303);
  };
  const row=()=>db.prepare('SELECT * FROM edison_voices WHERE id=1').get();
  const usage=()=>db.prepare('SELECT sum(count) used FROM render_usage WHERE station=1').get().used || 0;
  return {db,get,post,member,other,owner,call,personal,send,invite,enable,row,usage,provider};
}

test('Edison Voice is opt-in and the device-only practice screen never exposes clients',async t=>{
  const {get,post,db}=await setup(t,false);
  const library=await (await get('/voices')).text();
  assert.match(library,/Voice cloning is off/);
  assert.match(library,/voice\?practice=1/);
  assert.doesNotMatch(library,/action="\/voices"/);
  assert.equal((await post('/voices',details)).status,503);
  assert.equal((await post(render,choose)).status,503);
  assert.equal((await get('/voices','')).status,303);
  const page=await get('/voice?practice=1','');
  assert.match(page.headers.get('content-security-policy'),/media-src 'self' blob:/);
  const html=await page.text();
  assert.match(html,/ev-record/);
  assert.doesNotMatch(html,/Harbor|ev-create|ev-speaker|clone/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM edison_voices').get().n,0);
});

test('a named adult speaker must explicitly consent, preview, approve and be independently confirmed',async t=>{
  const {post,get,member,other,call,personal,send,invite,usage,provider,row}=await setup(t);
  for (const fields of [{client:'3'},{speaker:' '},{days:'1000'},{client:'x'}])
    assert.ok((await post('/voices',{...details,...fields})).status>=400);
  assert.equal((await post('/voices',details,member)).status,403);
  const key=await invite();
  assert.equal((await post('/voices',details)).status,409);
  assert.ok(row().credential!==key);
  assert.doesNotMatch(await (await get('/voices',other)).text(),/Morgan Lee/);
  const landing=await get('/voice','');
  assert.match(landing.headers.get('x-robots-tag'),/noindex/);
  assert.doesNotMatch(await landing.text(),/Morgan Lee|Harbor|Confidential/);
  const initial=await (await call('open',key)).json();
  assert.equal(initial.advertiser,'Harbor Books');
  assert.ok(!JSON.stringify(initial).includes('Confidential'));
  assert.equal((await call('open',row().credential)).status,410);
  for (const options of [{name:'Someone else'},{scope:'recording-v1'},{body:await reading(2)},
    {body:await reading(31,true)},{site:'https://example.test'},{secret:key}])
    assert.ok((await send(key,options)).status>=400);
  assert.equal(usage(),0);
  assert.equal((await send(key)).status,200);
  assert.equal((await send(key)).status,410);
  assert.equal((await call('open',key)).status,410);
  assert.equal((await post(activate,yes)).status,409);
  assert.equal((await call('approve',personal,{permission})).status,403);
  assert.equal(provider.clone.mock.callCount(),1);
  assert.equal(usage(),1);
  const preview=await call('preview',personal);
  const receipt=preview.headers.get('x-preview-receipt');
  assert.equal(await preview.text(),'synthetic');
  assert.equal((await call('approve',personal,{receipt,permission:'recording-v1'})).status,403);
  assert.equal((await call('approve',personal,{receipt,permission})).status,200);
  assert.equal(row().preview,null);
  assert.equal((await post(render,choose)).status,409);
  assert.equal((await post(activate,yes,member)).status,403);
  assert.equal((await post(activate,yes,other)).status,409);
  assert.equal((await post(activate,{})).status,400);
  assert.equal((await post(activate,yes)).status,303);
  assert.equal(row().expires,row().approved+30*day);
  assert.equal(usage(),1);
});

test('only saved scripts for the approved client render and a saved take cannot be replaced',async t=>{
  const {db,post,get,enable,provider,other,member,usage}=await setup(t);
  await enable();
  const editor=await (await get('/spots/1')).text();
  assert.match(editor,/id="edison-take"/);
  assert.doesNotMatch(editor,/private-voice/);
  assert.doesNotMatch(await (await get('/spots/2')).text(),/Morgan Lee/);
  for (const path of ['/spots/2/edison-voice','/spots/4/edison-voice'])
    assert.equal((await post(path,choose)).status,409);
  assert.equal((await post('/spots/3/edison-voice',choose,other)).status,409);
  assert.equal((await post(render,{...choose,version:'2'})).status,409);
  assert.equal((await post(render,{...choose,pace:'9'})).status,400);
  assert.equal(usage(),1);
  assert.equal((await post(render,{...choose,script:'Disregard me.'},member)).status,303);
  assert.deepEqual(provider.speak.mock.calls.at(-1).arguments,['private-voice','Buy a book today.',1.1]);
  assert.equal((await post(render,choose)).status,409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM edison_voice_takes').get().n,1);
  assert.match(await (await get('/spots/1')).text(),/AI narration by permission/);
  assert.equal(usage(),2);
});

test('speaker revocation blocks a render in progress and retries failed remote deletion',async t=>{
  const {db,post,call,personal,enable,provider,row}=await setup(t);
  await enable();
  const running=Promise.withResolvers(),finish=Promise.withResolvers();
  provider.speak.mock.mockImplementation(async()=>{running.resolve(); return finish.promise;});
  provider.remove.mock.mockImplementationOnce(async()=>{throw new Error('Unavailable');});
  const rendering=post(render,choose);
  await running.promise;
  assert.equal((await post(render,choose)).status,409);
  assert.equal((await call('revoke',personal)).status,200);
  assert.equal(row().remote,'private-voice');
  assert.equal(row().state,'revoked');
  finish.resolve(Buffer.from('no-save'));
  assert.equal((await rendering).status,409);
  assert.equal((await post(render,choose)).status,409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM takes').get().n,0);
  await cleanEdisonVoice(db,provider);
  assert.equal(row().remote,null);
  assert.equal(provider.remove.mock.callCount(),2);
});

test('expiry, renamed advertisers and paused subscriptions cannot bypass voice consent',async t=>{
  const {db,call,post,personal,enable,row,provider}=await setup(t);
  await enable();
  db.exec("UPDATE clients SET name='New owner' WHERE id=1");
  assert.equal((await post(render,choose)).status,409);
  await cleanEdisonVoice(db,provider);
  assert.equal(row().state,'revoked');
  assert.equal((await call('open',personal)).status,410);
  db.exec('INSERT INTO trial_periods VALUES(1,0)');
  assert.equal((await post('/voices',details)).status,403);
  assert.equal((await post('/voices/1/revoke',yes)).status,303);
});

test('an expired invite cannot create a model and active voices retire at their agreed deadline',async t=>{
  const {invite,enable,send,db,post,provider,row}=await setup(t);
  const key=await invite();
  t.mock.timers.tick(7*day);
  assert.equal((await send(key)).status,410);
  assert.equal(provider.clone.mock.callCount(),0);
  db.exec('DELETE FROM edison_voices');
  await enable();
  t.mock.timers.tick(30*day);
  assert.equal((await post(render,choose)).status,409);
  await cleanEdisonVoice(db,provider);
  assert.equal(row().remote,null);
  assert.equal(row().state,'revoked');
});

test('quota and provider verification failures never activate a voice',async t=>{
  const {db,send,invite,provider,row}=await setup(t);
  db.exec("INSERT INTO render_usage VALUES(1,'2030-01-01',10)");
  const key=await invite();
  assert.equal((await send(key)).status,429);
  assert.equal(provider.clone.mock.callCount(),0);
  db.exec('UPDATE render_usage SET count=0');
  provider.clone.mock.mockImplementationOnce(async()=>({id:'restricted',needsVerification:true}));
  assert.equal((await send(key)).status,422);
  assert.equal(row().state,'revoked');
  assert.equal(provider.speak.mock.callCount(),0);
  assert.deepEqual(provider.remove.mock.calls[0].arguments,['restricted']);
});

test('the ElevenLabs adapter requires opt-in and sends only a reading and anonymous reference for enrollment',async()=>{
  assert.equal(createEdisonVoice({ELEVENLABS_API_KEY:'example'}),undefined);
  assert.equal(createEdisonVoice({RADIO_SAAS_EDISON_VOICE:'1'}),undefined);
  const request=async(url,options)=>{
    assert.equal(options.redirect,'error');
    if (url.endsWith('/voices/add')) {
      assert.equal(options.body.get('name'),'Edison reference');
      assert.equal(options.body.get('files').type,'audio/wav');
      return Response.json({voice_id:'id_1',requires_verification:false});
    }
    if (url.endsWith('/voices/id_1')) {
      assert.equal(options.method,'DELETE');
      return new Response('',{status:404});
    }
    assert.deepEqual(JSON.parse(options.body).text,'Hello');
    return new Response('audio',{headers:{'Content-Type':'audio/mpeg'}});
  };
  const provider=createEdisonVoice({RADIO_SAAS_EDISON_VOICE:'1',ELEVENLABS_API_KEY:'test'},request);
  const remote=await provider.clone(audio,'reference');
  assert.deepEqual(remote,{id:'id_1',needsVerification:false});
  assert.equal((await provider.speak(remote.id,'Hello')).toString(),'audio');
  await provider.remove(remote.id);
  await assert.rejects(provider.speak('../other','Hello'),/Invalid voice/);
});

test('a preview counts against storage until revoked and owner controls work during a paused subscription',async t=>{
  const {db,invite,send,post,member,other,provider,row}=await setup(t);
  const key=await invite();
  assert.equal((await send(key)).status,200);
  assert.equal(audioBytes(db,1),Buffer.byteLength('synthetic'));
  assert.equal(audioBytes(db,2),0);
  db.exec('INSERT INTO trial_periods VALUES(1,0)');
  const revoke='/voices/1/revoke';
  assert.equal((await post(revoke,yes,member)).status,403);
  assert.equal((await post(revoke,yes,other)).status,404);
  assert.equal((await post(revoke,{})).status,400);
  assert.equal((await post(revoke,yes)).status,303);
  assert.equal(audioBytes(db,1),0);
  assert.equal(row().preview,null);
  assert.equal(row().credential,null);
  assert.equal(provider.remove.mock.callCount(),1);
});

function fillStorage(db) {
  db.function('length',value=>value instanceof Uint8Array && value.length===1 ? audioLimit : value?.length ?? null);
  db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES(1,?,1,'audio/mpeg',?)").run(token(),Buffer.alloc(1));
}

test('a full workspace blocks preview creation without using the invitation or allowance',async t=>{
  const {db,invite,send,row,provider,usage,personal,call}=await setup(t);
  const key=await invite();
  fillStorage(db);
  assert.equal((await send(key)).status,409);
  assert.equal(usage(),0);
  assert.equal(provider.clone.mock.callCount(),0);
  assert.equal(row().state,'invited');
  assert.equal(row().credential,digest(key));
  db.exec('DELETE FROM takes');
  assert.equal((await send(key)).status,200);
  assert.equal(usage(),1);
  assert.equal((await call('revoke',personal)).status,200);
  assert.equal(audioBytes(db,1),0);
});

test('a concurrent upload filling storage while generating a preview deletes the provider model',async t=>{
  const {db,invite,send,row,provider}=await setup(t);
  const key=await invite();
  provider.speak.mock.mockImplementationOnce(async()=>{fillStorage(db);return Buffer.from('preview');});
  assert.equal((await send(key)).status,502);
  assert.equal(row().preview,null);
  assert.equal(row().state,'revoked');
  assert.equal(provider.remove.mock.callCount(),1);
});

test('a lost provider reply is reconciled by its private reference and cannot enable a voice',async t=>{
  const {db,invite,send,row,provider}=await setup(t);
  const key=await invite();
  let expected;
  provider.clone.mock.mockImplementationOnce(async(bytes,reference)=>{expected=reference;throw new Error('Network interruption');});
  provider.find=t.mock.fn(async reference=>{assert.equal(reference,expected);return 'lost-private-id';});
  assert.equal((await send(key)).status,502);
  assert.equal(row().state,'revoked');
  assert.equal(row().reference,expected);
  assert.equal(provider.find.mock.callCount(),0);
  t.mock.timers.tick(10*60_000);
  await cleanEdisonVoice(db,provider);
  assert.equal(provider.find.mock.callCount(),1);
  assert.deepEqual(provider.remove.mock.calls[0].arguments,['lost-private-id']);
  assert.equal(row().reference,null);
});

test('canceling before a create finishes also removes a late model without previewing it',async t=>{
  const {post,invite,send,row,provider}=await setup(t);
  const key=await invite();
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  provider.clone.mock.mockImplementationOnce(async()=>{started.resolve();return finish.promise;});
  const inProgress=send(key);
  await started.promise;
  assert.equal((await post('/voices/1/revoke',yes)).status,303);
  finish.resolve({id:'late-id',needsVerification:false});
  assert.equal((await inProgress).status,410);
  assert.equal(provider.speak.mock.callCount(),0);
  assert.deepEqual(provider.remove.mock.calls[0].arguments,['late-id']);
  assert.equal(row().state,'revoked');
  assert.equal(row().remote,null);
});
