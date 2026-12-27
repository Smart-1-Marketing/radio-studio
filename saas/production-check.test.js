import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { radioOrigin } from './edison-sso.js';
import { checkProduction } from './production-check.js';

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
