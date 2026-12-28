import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { radioOrigin } from './edison-sso.js';
import { checkAccess, checkProduction } from './production-check.js';
import { createDirector } from './director.js';

const scripts={conversational:'Juniper Coffee on Saturday.',playful:'Wake up!',direct:'Bring a friend.'};
const audio=Buffer.alloc(2048);
audio.set([0x49,0x44,0x33,4,0,0,0,0,0,2,0,0,0xff,0xfb,0x90,0]);

// The persistent DB deliberately has no customer schema. All user-facing
// requests must go through the isolated studio, including anonymous approvals.
function setup(t,intercept) {
  const dir=mkdtempSync(join(tmpdir(),'production-check-test-'));
  const file=join(dir,'check.sqlite');
  const db=new DatabaseSync(file);
  t.after(()=>{
    if (db.isOpen) db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const requests=[];
  const local=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const {hostname,pathname,origin}=new URL(url);
    requests.push({hostname,path:pathname.replace(/[a-f0-9]{64}/,'key'),cookie:!!options.headers.cookie,origin});
    if (hostname!=='127.0.0.1' || options.redirect!=='manual') throw new Error('Unexpected request');
    const response=await local(url,options);
    return intercept?.(pathname,response) ?? response;
  });
  const lines=[];
  const args={db,origin:radioOrigin,env:{RADIO_SAAS_CHECK_RUN:'juniper-1'},log:line=>lines.push(line),
    director:t.mock.fn(async()=>scripts),renderVoice:t.mock.fn(async()=>audio)};
  return {args,file,lines,requests};
}

test('disabled unless explicitly requested on the production origin with both providers',async t=>{
  const {args,requests,lines}=setup(t);
  for (const changes of [{env:{}},{env:{RADIO_SAAS_CHECK_RUN:'juniper-2'}},{origin:radioOrigin+'/'},
    {origin:'http://localhost:3100'},{director:null},{renderVoice:undefined}])
    await checkProduction({...args,...changes});
  assert.equal(args.db.prepare('SELECT count(*) AS n FROM sqlite_master').get().n,0);
  assert.deepEqual(requests,[]);
  assert.deepEqual(lines,[]);
});

test('one batch and stock read survive concurrent starts and a restart without another attempt',async t=>{
  const {args,requests,lines,file}=setup(t);
  const second=new DatabaseSync(file);
  try {
    await Promise.all([checkProduction(args),checkProduction({...args,db:second})]);
  } finally { second.close(); }
  args.db.close();
  const restarted=new DatabaseSync(file);
  try {
    await checkProduction({...args,db:restarted});
    assert.equal(restarted.prepare('SELECT count(*) n FROM production_checks').get().n,1);
  } finally { restarted.close(); }
  assert.deepEqual(lines,['Radio production check PASS director save render share approval download bytes=2048']);
  assert.equal(args.director.mock.callCount(),1);
  const brief=args.director.mock.calls[0].arguments[0];
  assert.equal(brief.advertiser,'Juniper Coffee');
  assert.equal(brief.seconds,15);
  assert.equal(args.renderVoice.mock.callCount(),1);
  assert.deepEqual(args.renderVoice.mock.calls[0].arguments,[scripts.conversational,'natural']);
  assert.deepEqual(requests.map(r=>r.path),['/director','/start','/spots/1/render','/spots/1/audio',
    '/spots/1/share','/spots/1','/review/key','/review/key/download','/review/key','/review/key/download']);
  assert.ok(requests.every(r=>r.hostname==='127.0.0.1' && r.cookie===!r.path.startsWith('/review/')));
  await assert.rejects(fetch(requests[0].origin+'/healthz',{headers:{},redirect:'manual'}));
});

test('provider failures consume the claim without logging errors or repeating user traffic',async t=>{
  const {args,lines}=setup(t);
  args.renderVoice=t.mock.fn(async()=>{ throw new Error('Sensitive response with a private URL'); });
  await checkProduction(args);
  await checkProduction(args);
  assert.equal(args.renderVoice.mock.callCount(),1);
  assert.deepEqual(lines,['Radio production check FAIL render HTTP 502']);
});

function legacyCheck(db,time) {
  db.exec('CREATE TABLE production_checks(run TEXT PRIMARY KEY, attempted INTEGER NOT NULL)');
  db.prepare("INSERT INTO production_checks VALUES ('juniper-1',?)").run(Date.parse(time));
}

test('only the verified pre-render failure can finish the unused stock read, with no second AI draft',async t=>{
  const {args,lines,requests,file}=setup(t);
  legacyCheck(args.db,'2026-12-27T01:25:43.900Z');
  const next=new DatabaseSync(file);
  try {
    await Promise.all([checkProduction(args),checkProduction({...args,db:next})]);
    await checkProduction({...args,db:next});
  } finally { next.close(); }
  assert.equal(args.director.mock.callCount(),0);
  assert.equal(args.renderVoice.mock.callCount(),1);
  assert.match(args.renderVoice.mock.calls[0].arguments[0],/Meet at Juniper Coffee/);
  assert.ok(!requests.some(r=>r.path==='/director'));
  assert.deepEqual(lines,['Radio production check PASS sample save render share approval download bytes=2048']);
});

test('failed remaining voice work is consumed before the provider request and cannot repeat',async t=>{
  const {args,lines}=setup(t);
  legacyCheck(args.db,'2026-12-27T01:25:43.900Z');
  args.renderVoice=t.mock.fn(async()=>{throw new Error('sensitive error');});
  await checkProduction(args);
  await checkProduction(args);
  assert.equal(args.director.mock.callCount(),0);
  assert.equal(args.renderVoice.mock.callCount(),1);
  assert.deepEqual(lines,['Radio production check FAIL render HTTP 502']);
});

test('other old launch records never claim a new script or narration',async t=>{
  const {args,lines,requests}=setup(t);
  legacyCheck(args.db,'2026-12-27T01:25:41.999Z');
  await checkProduction(args);
  args.db.prepare('UPDATE production_checks SET attempted=?').run(Date.parse('2026-12-27T01:25:45Z'));
  await checkProduction(args);
  assert.deepEqual(requests,[]);
  assert.deepEqual(lines,[]);
});

test('oversized drafts stop before paid narration',async t=>{
  const {args,lines}=setup(t);
  args.director=async()=>({...scripts,conversational:'word '.repeat(500)});
  await checkProduction(args);
  assert.equal(args.renderVoice.mock.callCount(),0);
  assert.deepEqual(lines,['Radio production check FAIL director']);
});

test('a dropped local request closes the studio safely before a late provider response',async t=>{
  const {args,lines}=setup(t);
  const response=Promise.withResolvers();
  const deadline=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>deadline.signal);
  args.renderVoice=()=>{
    deadline.abort();
    return response.promise;
  };
  await checkProduction(args);
  response.resolve(audio);
  await new Promise(resolve=>setImmediate(resolve));
  await checkProduction(args);
  assert.deepEqual(lines,['Radio production check FAIL render']);
});

test('a non-audio success response fails before a review link is created',async t=>{
  const {args,lines}=setup(t);
  args.renderVoice=async()=>Buffer.alloc(3000);
  await checkProduction(args);
  assert.deepEqual(lines,['Radio production check FAIL audio']);
});

test('a changed download fails even if its headers and byte length still match',async t=>{
  const {args,lines}=setup(t,(path,response)=>{
    if (path.endsWith('/download') && response.ok) {
      const altered=Buffer.from(audio);
      altered[80]=1;
      return new Response(altered,{headers:response.headers});
    }
  });
  await checkProduction(args);
  assert.deepEqual(lines,['Radio production check FAIL download']);
});

test('access checks stay separate from generation, use the real format and reveal no provider content',async t=>{
  const {args,lines}=setup(t);
  await checkProduction(args);
  lines.length=0;
  const env={...args.env,OPENAI_API_KEY:'writer-test',ELEVENLABS_API_KEY:'voice-test',RADIO_SAAS_VOICE_ID:'test-id'};
  const calls=[];
  const request=async(url,opts)=>{
    calls.push([url,opts]);
    if (url.includes('/voices/')) return Response.json({detail:{status:'missing_permissions',message:'private'}},{status:403});
    if (url.includes('/models/')) throw new Error('Private network info');
    return Response.json({input_tokens:300});
  };
  for (const changes of [{origin:'http://localhost:3100'},{env:{}},{env:{...env,RADIO_SAAS_CHECK_RUN:''}}])
    await checkAccess({...args,env,request,...changes});
  assert.equal(calls.length,0);
  await Promise.all([checkAccess({...args,env,request}),checkAccess({...args,env,request})]);
  await checkProduction(args);
  assert.equal(args.director.mock.callCount(),1);
  assert.equal(args.renderVoice.mock.callCount(),1);
  assert.deepEqual(calls.map(([url])=>url),['https://api.openai.com/v1/models/gpt-4.1-mini',
    'https://api.openai.com/v1/responses/input_tokens','https://api.elevenlabs.io/v1/voices/test-id']);
  assert.ok(calls.every(([,opts])=>opts.redirect==='error' && opts.signal));
  assert.deepEqual(calls[2][1].headers,{'xi-api-key':'voice-test'});
  assert.equal(calls[1][1].headers.Authorization,'Bearer writer-test');
  assert.ok(!calls[0][1].body && !calls[2][1].body);
  const writer=createDirector({key:'test',request:async(url,opts)=>{
    const {store,max_output_tokens,...format}=JSON.parse(opts.body);
    assert.deepEqual(format,JSON.parse(calls[1][1].body));
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(scripts)}]}]});
  }});
  assert.deepEqual(await writer(args.director.mock.calls[0].arguments[0]),scripts);
  assert.deepEqual(lines.sort(),['Radio access model unavailable','Radio access script format HTTP 200',
    'Radio access stock voice HTTP 403 missing_permissions']);
});

test('writer-only check exports three synthetic drafts once after saving the client and never renders',async t=>{
  const {generateKeyPairSync,privateDecrypt}=await import('node:crypto');
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:3072});
  const {args,requests,lines}=setup(t);
  args.env.RADIO_SAAS_CHECK_RUN='juniper-writer';
  await checkProduction(args);
  assert.deepEqual(lines.splice(0),['Radio production check FAIL export configuration']);
  assert.equal(requests.length,0);
  args.env.RADIO_SAAS_CHECK_PUBLIC_KEY=publicKey.export({type:'spki',format:'der'}).toString('base64');
  const options={...scripts,playful:'Wake up! '.repeat(50).trim()};
  args.director=t.mock.fn(async()=>options);
  await Promise.all([checkProduction(args),checkProduction(args)]);
  await checkProduction(args);
  assert.equal(args.director.mock.callCount(),1);
  assert.equal(args.renderVoice.mock.callCount(),0);
  assert.deepEqual(requests.map(x=>x.path),['/director','/start','/spots/1/script.txt']);
  assert.equal(lines.pop(),'Radio production check PASS director client save script');
  assert.doesNotMatch(lines.join(' '),/Juniper Coffee|Wake up|example.test/);
  const clear=Buffer.concat(lines.map((line,n)=>{
    const field=line.split(' ');
    assert.equal(field[3],n+'/'+lines.length);
    return privateDecrypt({key:privateKey,oaepHash:'sha256'},Buffer.from(field[4],'base64'));
  }));
  assert.deepEqual(JSON.parse(clear),options);
  assert.equal(args.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='clients'").get().n,0);
});
