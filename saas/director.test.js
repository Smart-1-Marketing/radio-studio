import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase, token, digest } from './db.js';
import { createDirector, stockVoices } from './director.js';
import { interpret, productionChoice } from './direction.js';

const version={client:'1',target:'30',pace:'156',offer:'Book a service on Friday.',direction:'Give me a punchier CTA'};
const scripts={conversational:'Welcome to our shop.',playful:'Your tires called.',direct:'Book a service now.'};
async function studio(t,options={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'radio-direction-'));
  const db=openDatabase(dir);
  const origin='http://localhost:3100';
  const server=createApp({db,origin,...options}).listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  t.after(async()=>{
    await new Promise(r=>server.close(r));
    db.close(); rmSync(dir,{recursive:true,force:true});
  });
  db.exec(`INSERT INTO stations VALUES(1,'Harbor','test@example.test','',''),(2,'West','west@example.test','','');
    INSERT INTO clients VALUES(1,1,'East Bikes'),(2,2,'Elsewhere');
    INSERT INTO client_profiles VALUES(1,1,'Private contact','Private notes',1);
    INSERT INTO client_brands(station,client,disclaimer) VALUES(1,1,'While supplies last.');`);
  const session=token(), cookie='radio_station_session='+session;
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(session),1,Date.now()+60000);
  const base='http://127.0.0.1:'+server.address().port;
  const get=route=>fetch(base+route,{headers:{cookie},redirect:'manual'});
  const post=(route,fields)=>fetch(base+route,{method:'POST',headers:{origin,cookie},
    body:new URLSearchParams(fields),redirect:'manual'});
  const direct=(changes={})=>post('/director',{...version,request_id:token(),...changes});
  return {db,get,post,direct};
}

test('instructions select timing, delivery and original music without choosing provider IDs',()=>{
  const d=interpret('Make it funnier, use a female voice, shorten to 15 seconds and give it a stronger ending.',
    {target:30,tone:'conversational'});
  assert.deepEqual(d,{tone:'playful',voice:'female',bed:'auto',target:15});
  assert.deepEqual(productionChoice(d.tone,d.voice),{tone:'playful',voice:'female',bed:'dash'});
  assert.equal(interpret('strong CTA, no music',{target:30}).bed,'none');
  assert.deepEqual(stockVoices({RADIO_SAAS_VOICE_ID:'alone'}),{});
  assert.equal(stockVoices({RADIO_SAAS_VOICE_ID:'studio',ELEVENLABS_API_KEY:'fixture',RADIO_SAAS_FEMALE_VOICE_ID:'licensed'}).female,'licensed');
});

test('the writer uses a single metered call, appends terms and sends no private profile fields',async t=>{
  const director=t.mock.fn(async()=>scripts);
  const {db,direct,get}=await studio(t,{director});
  const request_id=token();
  const res=await direct({request_id,advertiser:'Wrong business'});
  const {options}=await res.json();
  for (const key of Object.keys(scripts)) assert.equal(options[key],scripts[key]+'\nWhile supplies last.');
  const input=director.mock.calls[0].arguments[0];
  assert.equal(input.advertiser,'East Bikes');
  assert.equal(input.wordBudget,78);
  assert.doesNotMatch(JSON.stringify(input),/Private|Wrong business/);
  assert.equal((await direct({request_id})).status,409);
  assert.equal((await direct({client:'2'})).status,404);
  assert.equal((await direct({target:'22'})).status,400);
  assert.equal((await direct({direction:'x'.repeat(481)})).status,400);
  assert.equal(director.mock.callCount(),1);
  assert.equal(db.prepare('SELECT count FROM writing_usage').get().count,1);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,0);
  assert.match(await (await get('/start')).text(),/Write three with AI/);
  assert.doesNotMatch(await (await get('/demo')).text(),/dir-open|director-tools/);
});

test('provider errors consume one attempt and exhausted or expired workspaces cannot submit a batch',async t=>{
  const director=t.mock.fn(async()=>({direct:'one script'}));
  const {db,direct}=await studio(t,{director});
  assert.equal((await direct()).status,502);
  db.exec('UPDATE writing_usage SET count=10');
  assert.equal((await direct()).status,429);
  db.exec('INSERT INTO trial_periods VALUES(1,1)');
  assert.equal((await direct()).status,403);
  assert.equal(director.mock.callCount(),1);
});

test('a saved direction reaches the studio and renders only a configured voice, even without AI writing',async t=>{
  const renderVoice=t.mock.fn(async()=>Buffer.from('fixture'));
  const {db,get,post,direct}=await studio(t,{renderVoice,stockReads:['natural','female']});
  assert.equal((await direct()).status,503);
  const start=await (await get('/start')).text();
  assert.match(start,/id="dir-open"/);
  assert.doesNotMatch(start,/Write three with AI/);
  const plan=productionChoice('direct','female');
  const fields={...version,request_id:token(),tone:'direct',script:'Hello East Bikes.',production:JSON.stringify(plan)};
  assert.equal((await post('/start',{...fields,production:JSON.stringify({...plan,bed:'fake'})})).status,400);
  assert.equal((await post('/start',fields)).status,303);
  assert.equal((await post('/start',fields)).status,303);
  const html=await (await get('/spots/1')).text();
  assert.match(html,/Female read/);
  assert.match(html,/value="female" selected/);
  const take={version:'1',take:''};
  assert.equal((await post('/spots/1/render',{...take,read:'alien'})).status,400);
  assert.equal((await post('/spots/1/render',{...take,read:'female'})).status,303);
  assert.deepEqual(renderVoice.mock.calls[0].arguments,['Hello East Bikes.','female']);
  assert.equal(db.prepare('SELECT count FROM render_usage').get().count,1);
  assert.match(await (await get('/spots/1')).text(),/data-bed="drive" aria-pressed="false" data-best/);
  const bed=await get('/beds/drive.mp3');
  assert.equal(bed.status,200);
  assert.match(bed.headers.get('content-type'),/^audio\/mpeg/);
  assert.ok((await bed.arrayBuffer()).byteLength>10000);
});

test('AI adapter requests JSON without remote storage and rejects unfinished responses',async()=>{
  const input={offer:'Spring'};
  let status='completed';
  const director=createDirector({key:'test',request:async(url,options)=>{
    const payload=JSON.parse(options.body);
    assert.equal(payload.store,false);
    assert.deepEqual(JSON.parse(payload.input),input);
    assert.equal(payload.text.format.type,'json_schema');
    assert.equal(payload.text.format.strict,true);
    const schema=payload.text.format.schema;
    assert.equal(schema.additionalProperties,false);
    assert.deepEqual(schema.required,Object.keys(scripts));
    assert.deepEqual(Object.keys(schema.properties),Object.keys(scripts));
    assert.ok(Object.values(schema.properties).every(v=>v.type==='string'));
    return Response.json({status,output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(scripts)}]}]});
  }});
  assert.deepEqual(await director(input),scripts);
  status='incomplete';
  await assert.rejects(()=>director(input));
});

test('writer reports only a status and a known failure category to operators',async()=>{
  const lines=[];
  for (const code of ['insufficient_quota','sensitive-code',null]) {
    const director=createDirector({key:'sensitive-key',log:line=>lines.push(line),
      request:async()=>Response.json({error:{code,message:'sensitive brief'}},{status:429})});
    await assert.rejects(()=>director({offer:'test'}),/^Error: Director unavailable$/);
  }
  assert.deepEqual(lines,['Radio writer HTTP 429 insufficient_quota','Radio writer HTTP 429','Radio writer HTTP 429']);
});
