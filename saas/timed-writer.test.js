import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase, token } from './db.js';
import { config } from '../src/config.js';
import { normalizeForSpeech, numberToWords } from '../src/services/speech.js';

const lengths = [[15,'fifteen'],[30,'thirty'],[60,'sixty']];
const disclaimer = 'One per guest.\nWhile supplies last.';

async function station(t,writeScripts) {
  const dir = mkdtempSync(path.join(tmpdir(),'radio-timed-'));
  const db = openDatabase(dir);
  const origin = 'http://localhost:3100';
  const server = createApp({db,origin,writeScripts}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const root = 'http://127.0.0.1:'+server.address().port;
  const owners = {};
  for (const id of [1,2]) {
    const secret = token();
    db.prepare("INSERT INTO stations VALUES (?,?,?,'','')").run(id,'Station '+id,id+'@example.test');
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(secret),id,Date.now()+60000);
    owners[id] = 'radio_station_session='+secret;
    db.prepare("INSERT INTO clients VALUES (?,?,'Harbor Cafe')").run(id,id);
    db.prepare("INSERT INTO client_profiles VALUES (?,?,'Private contact','Private notes',1)").run(id,id);
    db.prepare(`INSERT INTO client_brands(station,client,cta,disclaimer,tone,target,pronunciation)
      VALUES (?,?,?,?,?,15,'Private pronunciation')`)
      .run(id,id,id===1?'Visit Oak Street':'Visit South Street',id===1?disclaimer:'South only.',id===1?'direct':'playful');
  }
  const spot = (target,station=1,client=station)=>db.prepare(`INSERT INTO spots(station,client,brief,title,script,target)
    VALUES (?,?,'Buy two for $8','Lunch','My saved script',?)`).run(station,client,target).lastInsertRowid;
  const generate = (id,station=1,form={})=>fetch(root+'/spots/'+id+'/options',{
    method:'POST',redirect:'manual',headers:{origin,cookie:owners[station]},body:new URLSearchParams(form)
  });
  const options = id=>JSON.parse(db.prepare('SELECT options FROM writing_jobs WHERE spot=?').get(id)?.options || 'null');
  return {db,spot,generate,options};
}

test('the chosen slot and station brand guide each set of three scripts, billed and stored once',async t=>{
  const calls = [];
  const {db,spot,generate,options} = await station(t,async args=>{
    calls.push(args);
    return Object.fromEntries(lengths.map(([seconds,key])=>[key,{
      script:seconds+'s '+args.toneId+(args.toneId==='playful'?'\n'+args.customer.disclaimer:'')
    }]));
  });
  for (const [target] of lengths) {
    const id = spot(target);
    assert.equal((await generate(id,2)).status,404);
    assert.equal(calls.length,0);
    const result = await generate(id,1,{advertiser:'Wrong',client:2,target:60,cta:'Wrong',disclaimer:'Wrong'});
    assert.equal(result.status,303);
    assert.equal(result.headers.get('location'),'/spots/'+id+'#script-options');
    assert.equal((await generate(id)).status,303);
    assert.deepEqual(calls.map(c=>c.toneId),['bold','conversational','playful']);
    const choices = options(id);
    for (const [index,args] of calls.entries()) {
      assert.equal(args.target,target);
      assert.equal(args.brand.tone,'bold');
      assert.deepEqual(args.customer,{company:'Harbor Cafe',disclaimer});
      assert.deepEqual(args.analysis,{summary:'Buy two for $8',callToAction:'Visit Oak Street'});
      assert.equal(choices[index].script,target+'s '+args.toneId+'\n'+disclaimer);
    }
    assert.equal(db.prepare('SELECT script FROM spots WHERE id=?').get(id).script,'My saved script');
    calls.length=0;
  }
  assert.equal(db.prepare('SELECT count FROM writing_usage WHERE station=1').get().count,3);
  const id = spot(30,2);
  assert.equal((await generate(id,2)).status,303);
  assert.equal(calls[0].toneId,'playful');
  assert.equal(calls[0].analysis.callToAction,'Visit South Street');
  assert.doesNotMatch(JSON.stringify(calls),/Private|Oak Street|One per guest/);
  calls.length=0;
  const spec = spot(15,1,null);
  assert.equal((await generate(spec)).status,400);
  assert.equal((await generate(spec,1,{advertiser:'Spec Shop',client:1})).status,303);
  assert.equal(calls[0].toneId,'conversational');
  assert.deepEqual(calls[0].customer,{company:'Spec Shop',disclaimer:''});
  assert.equal(calls[0].analysis.callToAction,'');
  assert.doesNotMatch(JSON.stringify(calls),/Private|Oak Street|South Street|One per guest/);
});

test('a disclaimer filling the entire slot after expanding prices costs no writing allowance',async t=>{
  const writer = t.mock.fn(async()=>({thirty:{script:'Visit our store.'}}));
  const {db,spot,generate,options} = await station(t,writer);
  // Only 26 written words. At a natural pace these 39 spoken words take 15 seconds.
  const terms = 'Minimum $5. '.repeat(13).trim();
  db.prepare('UPDATE client_brands SET disclaimer=? WHERE station=1').run(terms);
  const id = spot(15);
  const response = await generate(id);
  assert.equal(response.status,400);
  assert.match(await response.text(),/No AI allowance was used/);
  assert.equal(writer.mock.callCount(),0);
  assert.equal(db.prepare('SELECT * FROM writing_usage').get(),undefined);
  assert.equal(db.prepare('SELECT * FROM writing_jobs').get(),undefined);
  const longer = spot(30);
  assert.equal((await generate(longer)).status,303);
  assert.equal(writer.mock.callCount(),3);
  assert.equal(options(longer)[0].script,'Visit our store.\n'+terms);
});

test('wrong lengths and overlong drafts cannot replace a saved script or cache an unusable option',async t=>{
  let response = {thirty:{script:'Wrong length'}};
  const {db,spot,generate,options} = await station(t,async()=>response);
  const id = spot(60);
  for (const draft of [response,{sixty:{script:'x'.repeat(7999)}},{sixty:{script:'  '}}]) {
    response = draft;
    assert.equal((await generate(id)).status,502);
    assert.equal(options(id),null);
    assert.equal(db.prepare('SELECT script FROM spots WHERE id=?').get(id).script,'My saved script');
  }
  response = {sixty:{script:'A complete read'}};
  assert.equal((await generate(id)).status,303);
  assert.equal(options(id).length,3);
});

test('a brief changed while the writer was busy discards the old options',async t=>{
  const {db,spot,generate,options} = await station(t,async()=>{
    db.prepare('DELETE FROM writing_jobs WHERE spot=?').run(id);
    return {sixty:{script:'Stale direction'}};
  });
  const id = spot(60);
  assert.equal((await generate(id)).status,409);
  assert.equal(options(id),null);
});

test('single-slot prompts reserve time for spoken legal copy and keep legacy matched pairs intact',async t=>{
  const dir = mkdtempSync(path.join(tmpdir(),'radio-model-'));
  const original = {dir:config.dataDir,key:config.openai.key};
  config.dataDir = dir;
  config.openai.key = 'test-only';
  t.after(()=>{
    config.dataDir = original.dir;
    config.openai.key = original.key;
    rmSync(dir,{recursive:true,force:true});
  });
  const requests = [];
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    requests.push(JSON.parse(init.body).messages);
    return Response.json({choices:[{message:{content:'{}'}}]});
  });
  const {writeScripts} = await import('../src/services/openai.js');
  const args = {toneId:'playful',brand:{tone:'bold'},customer:{company:'Bakery',disclaimer:'Minimum $5.'},
    analysis:{summary:'Breakfast',callToAction:'Visit Oak Street.'}};
  for (const [target,key] of lengths) {
    await writeScripts({...args,target});
    const [system,user] = requests.pop();
    assert.ok(system.content.includes(target+'-second'));
    assert.ok(system.content.includes('to '+(target*2.6-3)+' spoken words'));
    assert.ok(system.content.includes('"'+key+'":{"script"'));
    assert.deepEqual(JSON.parse(user.content),{advertiser:'Bakery',brief:'Breakfast',brandVoice:'Bold & Confident',
      defaultCallToAction:'Visit Oak Street.',requiredDisclaimer:'Minimum $5.'});
  }
  await assert.rejects(writeScripts({...args,target:45}),/Unsupported/);
  assert.equal(requests.length,0);
  await writeScripts({...args,revisionNote:'Use a shorter opening'});
  const [,legacy] = requests.pop();
  assert.match(legacy.content,/"fifteen".*"script"/);
  assert.match(legacy.content,/"thirty".*"script"/);
  assert.match(legacy.content,/Use a shorter opening/);
});

test('speech normalization tolerates oversized pasted numbers and retains ordinary phone and price reads',()=>{
  const huge = '9'.repeat(400);
  const grouped = '$1'+',234'.repeat(125);
  assert.equal(numberToWords(huge),huge);
  assert.equal(normalizeForSpeech('$'+huge).spoken,'$'+huge);
  assert.equal(normalizeForSpeech(grouped).spoken,grouped);
  assert.equal(normalizeForSpeech('No. '+huge).spoken,'number '+huge);
  assert.equal(normalizeForSpeech('$19.99').spoken,'nineteen dollars and ninety-nine cents');
  for (const phone of ['+1 (234) 567-8901','234-567-8901','12345678901'])
    assert.equal(normalizeForSpeech(phone).spoken,'two three four, five six seven, eight nine zero one');
});
