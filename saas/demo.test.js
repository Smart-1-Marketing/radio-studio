import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { issueInvite, openDatabase } from './db.js';
import { sample, takeBrief, example, timing, promoFields, shorter } from './quickstart-tools.js';

const origin = 'http://localhost:3100';
async function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'radio-demo-'));
  const db = openDatabase(dir);
  const provider = t.mock.fn();
  const server = createApp({db,origin,writeScripts:provider,renderVoice:provider}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = (url,cookie='')=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (url,fields,cookie='')=>fetch(base+url,{
    method:'POST',body:new URLSearchParams(fields),headers:{origin,cookie},redirect:'manual'
  });
  const registration = await post('/join',{name:'Private workspace',invite:issueInvite(db),
    email:'owner@example.test',password:'studio owner test passphrase'});
  const owner = registration.headers.get('set-cookie').split(';')[0];
  return {db,get,post,owner,provider};
}

test('demo offers samples, copy, download and trial without sending or saving a brief',async t=>{
  const {db,get,post,owner,provider} = await setup(t);
  await post('/clients',{name:'Private business',brief_notes:'Private brief'},owner);
  const changes = ()=>db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  const response = await get('/demo?advertiser=should-never-appear');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('set-cookie'),null);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const html = await response.text();
  assert.doesNotMatch(html,/<form\b|name="client"|\/start\b|should-never-appear/);
  for (const label of ['Copy script','Download .txt','Try an example','href="/trial"','href="/login"','Sample script',
                         'Conversational','Playful','Direct','My own','src="/quickstart-tools.js"']) assert.ok(html.includes(label));
  const tools = await get('/quickstart-tools.js');
  assert.equal(tools.status,200);
  assert.match(tools.headers.get('content-type'),/javascript/);
  assert.doesNotMatch(await tools.text(),/fetch\(|XMLHttpRequest|innerHTML/);
  assert.doesNotMatch(html,/start-save/);
  assert.equal((await get('/start-save.js')).headers.get('location'),'/login');
  assert.equal(await (await get('/demo',owner)).text(),html);
  assert.doesNotMatch(html,/Private workspace|Private business|Private brief/);
  assert.notEqual((await post('/demo',{advertiser:'untrusted'})).status,200);
  assert.equal(changes(),before);
  assert.equal(provider.mock.callCount(),0);
  assert.doesNotMatch(await (await get('/start?from=trial',owner)).text(),/id="trial-draft"/);
});

test('only the empty owner trial handoff enables restoring a demo',async t=>{
  const {get,post,owner} = await setup(t);
  const marker = /id="trial-draft"/;
  assert.doesNotMatch(await (await get('/start',owner)).text(),marker);
  assert.match(await (await get('/start?from=trial',owner)).text(),marker);
  assert.doesNotMatch(await (await get('/start?from=other',owner)).text(),marker);
  const email = 'studio-member@example.test';
  const invite = await post('/team/invite',{email},owner);
  const code = /\/accept\/([a-f0-9]{64})/.exec(await invite.text())[1];
  const join = await post('/accept',{code,email,password:'studio team test passphrase'});
  const member = join.headers.get('set-cookie').split(';')[0];
  assert.doesNotMatch(await (await get('/start?from=trial',member)).text(),marker);
  await post('/spots',{title:'Our first draft',brief:'Opening day'},owner);
  assert.doesNotMatch(await (await get('/start?from=trial',owner)).text(),marker);
});

test('transfer consumes valid drafts once and clears invalid or expired drafts',()=>{
  const draft = {savedAt:100,advertiser:'Harbor Books',offer:'Signed copies today',cta:'Call now',
    title:'Author visit',tone:'playful',script:'A line of <editable> copy.'};
  const transfer = value=>{
    const storage = new Map([['radioTrialBrief',value]]);
    const api = {getItem:key=>storage.get(key),removeItem:key=>storage.delete(key)};
    const result = takeBrief(api,30*60_000);
    assert.equal(storage.size,0);
    assert.equal(takeBrief(api,30*60_000),undefined);
    return result;
  };
  assert.deepEqual(transfer(JSON.stringify(draft)),draft);
  assert.equal(transfer('broken JSON'),undefined);
  assert.equal(transfer(''),undefined);
  for (const bad of [{tone:'invalid'},{tone:['playful']},{script:'x'.repeat(8001)},{cta:123},{savedAt:0},{savedAt:99_000_000}])
    assert.equal(transfer(JSON.stringify({...draft,...bad})),undefined);
  const copy = sample('playful',draft.advertiser,draft.offer,draft.cta);
  assert.match(copy,/Harbor Books/);
  assert.match(copy,/Signed copies today/);
  assert.match(copy,/Call now/);
});

test('duration estimates count spoken numbers, preserve calls to action and flag overruns',()=>{
  const read=timing('Call 555-867-5309',15,156);
  assert.equal(read.words,11);
  assert.match(read.spoken,/five five five/);
  const long=timing('test '.repeat(40),15,156);
  assert.equal(long.over,true);
  assert.match(long.fit,/Trim about 1 word$/);
  assert.ok(timing('test '.repeat(40),15,180).seconds< long.seconds);
  for (const tone of ['conversational','playful','direct']) {
    const styles = new Set();
    for (const target of [15,30,60]) {
      const words = sample(tone,example.advertiser,example.offer,example.cta,target);
      styles.add(words);
      for (const detail of Object.values(example)) assert.ok(words.includes(detail));
      const {seconds} = timing(words,target,156);
      assert.ok(seconds<=target && seconds>=target-3);
    }
    assert.equal(styles.size,3);
  }
});

test('promo suggestions extract complete lines with offer, dates, CTA and terms from pasted text',()=>{
  const parts={
    offer:'Save 20% on books under $19.99.',
    timing:'This Saturday only.',
    cta:'Call 555-367-5309 or visit harborbooks.com.',
    disclaimer:'While supplies last. Limit one per customer.'
  };
  assert.deepEqual(promoFields(Object.values(parts).join(' ')),parts);
  const phrase='Visit example.org/sale for the new seasonal catalog.';
  assert.deepEqual(promoFields(phrase),{offer:'',timing:'',cta:phrase,disclaimer:''});
  assert.equal(promoFields('   ').offer,'');
  assert.equal(promoFields('Opening event\nSave 30% Friday only!\nOrder now.').offer,'Save 30% Friday only!');
});

test('sample lengths and tones adapt to offers while retaining the supplied details',()=>{
  for (const [offer,hook] of [
    ['Meet local authors on Saturday.','calendar'],
    ['Save 20% on all books.','wallet'],
    ['Book now for an appointment.','to-do list']
  ]) {
    const scripts=new Set();
    for (const tone of ['playful','direct','conversational']) {
      let prior=0;
      for (const target of [15,30,60]) {
        const copy=sample(tone,'Harbor Books',offer,'Visit us on Main Street.',target);
        assert.ok(copy.includes(offer));
        if (tone==='playful') assert.ok(copy.includes(hook));
        const {words}=timing(copy,target,156);
        assert.ok(words>prior);
        prior=words;
        scripts.add(copy);
      }
    }
    assert.equal(scripts.size,9);
  }
});

test('shortening protects exact client facts, keeps edits and reports remaining overruns',()=>{
  const name='Store #826';
  const cta='Call 555-867-5309 or visit harbor.com.';
  const terms='Limit one per guest.\nNo exchanges.';
  const offer='Save 20% on our $19.99 notebooks on Friday.';
  for (const tone of ['playful','direct','conversational']) {
    const params=[tone,name,offer,cta,15,0,terms];
    const full=sample(...params);
    const cut=shorter(full,156,...params);
    assert.ok(cut.length<full.length);
    for (const value of [name,offer,cta,terms]) assert.ok(cut.includes(value));
    assert.equal(timing(cut,15,156).over,false);
    const edited=full+' Ask for Sue.';
    assert.equal(shorter(edited,156,...params),edited);
    assert.equal(shorter(edited,156,'custom',...params.slice(1)),edited);
    const longer=[...params];
    longer[2]=offer+' Only valid at our downtown location. No rain checks. Check the website for a full list of exclusions.';
    const stillLong=shorter(sample(...longer),156,...longer);
    assert.ok(stillLong.includes(longer[2]));
    assert.ok(stillLong.endsWith(terms));
    assert.equal(timing(stillLong,15,156).over,true);
    assert.equal(shorter(stillLong,156,...longer),stillLong);
  }
});

test('a trial handoff keeps valid edits and openings by style without accepting broken alternatives',()=>{
  const draft={savedAt:10,advertiser:'Harbor Books',offer:'New arrivals',cta:'Visit today',title:'Reading',
    tone:'direct',script:'Visit Harbor Books.',hook:1,edits:{
      direct:{text:'Visit Harbor Books.',copy:'Come by.'}, custom:{text:'My own read.',copy:''},
      conversational:{text:'A'.repeat(8001),copy:''},playful:{text:45,copy:'Maybe.'},other:{text:'Extra',copy:''}},
    openings:{playful:2,direct:1,custom:9,unrecognized:1}};
  const saved=takeBrief({getItem:()=>JSON.stringify(draft),removeItem:()=>{}},20);
  assert.deepEqual(saved.edits,{direct:draft.edits.direct,custom:draft.edits.custom});
  assert.deepEqual(saved.openings,{playful:2,direct:1});
  assert.equal(saved.script,draft.script);
});
