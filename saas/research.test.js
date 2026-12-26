import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase, token, digest } from './db.js';
import { dailyLimit } from './plans.js';
import { publicQuery, citedFacts, createResearchProvider } from './research.js';
import { extractFacts, factKind, appendFacts } from './research-tools.js';

const origin='http://localhost:3100';
async function studio(t,researchBusiness) {
  const directory=mkdtempSync(path.join(tmpdir(),'studio-research-'));
  const db=openDatabase(directory);
  const server=createApp({db,origin,researchBusiness}).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(directory,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  db.exec(`INSERT INTO stations VALUES(1,'North','north@example.test','',''),(2,'South','south@example.test','','');
    INSERT INTO members VALUES(1,1,'producer@example.test','','');
    INSERT INTO clients VALUES(1,1,'Books'),(2,2,'Music');
    INSERT INTO client_profiles VALUES(1,1,'Private contact','Approved details.',1),(2,2,'Private South contact','South facts.',1)`);
  function login(station,member=false) {
    const raw=token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(raw),station,Date.now()+300000);
    if (member) db.prepare('INSERT INTO member_sessions VALUES (?,1)').run(digest(raw));
    return 'radio_station_session='+raw;
  }
  const north=login(1),team=login(1,true),south=login(2);
  const base='http://127.0.0.1:'+server.address().port;
  const get=(route,cookie=north)=>fetch(base+route,{headers:{cookie},redirect:'manual'});
  const post=(fields,cookie=north,site=origin)=>fetch(base+'/research',{method:'POST',
    headers:{cookie,origin:site},redirect:'manual',body:new URLSearchParams(fields)});
  const used=station=>db.prepare('SELECT count FROM writing_usage WHERE station=?').get(station)?.count || 0;
  return {db,get,post,north,team,south,used};
}

function answer(lines) {
  let text='';
  const annotations=[];
  for (const [line,url] of lines) {
    text+=line+' ';
    if (url) {
      const start_index=Array.from(text).length;
      text+='([Source]('+url+'))';
      annotations.push({type:'url_citation',start_index,end_index:Array.from(text).length,url});
    }
    text+='\n';
  }
  return {status:'completed',output:[{type:'web_search_call',status:'completed'},
    {type:'message',content:[{type:'output_text',text,annotations}]}]};
}

test('dated offers are identified as promotions while offer restrictions stay visible',()=>{
  assert.equal(factKind('Bring a friend this Friday for 20% off breakfast.'),'Promotion');
  assert.equal(factKind('Open Friday and Saturday.'),'Hours');
  assert.equal(factKind('20% off this Friday while supplies last.'),'Terms');
});

test('local research selects whole original sentences and preserves existing copy and numbers',()=>{
  const detail='Fresh pies cost $3.95 per slice.';
  const contact='Call (555) 555-0199.';
  const source=['Menu',detail,'Open Saturday at six. '+contact,'Terms apply.',detail,'Privacy policy'].join('\n');
  const {rows:facts}=extractFacts(source);
  assert.deepEqual(facts.map(f=>f.text),[detail,'Open Saturday at six.',contact,'Terms apply.']);
  assert.deepEqual(facts.map(f=>factKind(f.text)),['Promotion','Hours','Contact','Terms']);
  assert.ok(facts.every(f=>!f.url));
  assert.equal(appendFacts('Meet us downtown!',[detail,contact]),'Meet us downtown! '+detail+' '+contact);
  assert.equal(appendFacts('Meet us downtown',[detail]),'Meet us downtown. '+detail);
  assert.equal(extractFacts('x'.repeat(900)).skipped,true);
  assert.equal(extractFacts(Array.from({length:90},(_,i)=>'Detail number '+i).join('\n')).rows.length,80);
});

test('domain searches remove paths and use the OpenAI Responses endpoint only',async()=>{
  assert.deepEqual(publicQuery('https://www.harbor.example/private?email=secret#account'),{domain:'harbor.example'});
  assert.deepEqual(publicQuery('harbor.example'),{domain:'harbor.example'});
  assert.deepEqual(publicQuery('  Harbor   Café, Portland  '),{name:'Harbor Café, Portland'});
  for (const invalid of ['a@b.com','http://localhost:1234','http://127.0.0.1','http://[::1]','https://user:pass@harbor.example',
      '555 555 0199','file:///secret','https://service.local','https://intranet','\nNorth','a'.repeat(241),['name'],null])
    assert.equal(publicQuery(invalid),undefined);
  let called=0;
  const provider=createResearchProvider({key:'mock',model:'custom',request:async(url,opts)=>{
    called++;
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(opts.body);
    assert.equal(body.model,'custom');
    assert.equal(body.store,false);
    assert.equal(opts.redirect,'error');
    assert.deepEqual(body.tools,[{type:'web_search',filters:{allowed_domains:['harbor.example']}}]);
    assert.equal(body.input,JSON.stringify({domain:'harbor.example'}));
    return Response.json(answer([['Coffee is roasted daily.','https://www.harbor.example/about']]));
  }});
  const rows=await provider(publicQuery('https://harbor.example/private'));
  assert.deepEqual(rows,[{text:'Coffee is roasted daily.',url:'https://www.harbor.example/about'}]);
  assert.equal(called,1);
  assert.equal(createResearchProvider({}),null);
});

test('the search requires a successful tool call and validated citations for each fact',()=>{
  const source='https://shop.harbor.example/about';
  const fact='Our café opens early.';
  const result=answer([[fact,source],['A claim with no citation.'],['Call the studio.','javascript:alert(1)'],
    ['They are the best.','https://notharbor.example/'],['Internal links.','http://10.10.0.5/about'],
    ['Zero price.','http://private.local'],[fact,source]]);
  assert.deepEqual(citedFacts(result,'harbor.example'),[{text:fact,url:source}]);
  assert.equal(citedFacts(result).length,2);
  result.output[0].status='failed';
  assert.deepEqual(citedFacts(result),[]);
  assert.deepEqual(citedFacts({status:'incomplete'}),[]);
});

test('a station without a provider uses on-device facts and cannot spend credits on research',async t=>{
  const {get,post,used}=await studio(t);
  const start=await (await get('/start?client=1')).text();
  assert.match(start,/Find business facts/);
  assert.match(start,/No AI credits used/);
  assert.doesNotMatch(start,/research-web|Private contact|South facts/);
  assert.doesNotMatch(await (await get('/demo','')).text(),/research-open|research-query/);
  assert.equal((await post({query:'Harbor',request_id:token()})).status,503);
  assert.equal(used(1),0);
});

test('web research is explicit, tenant-scoped and counted once under concurrent retries',async t=>{
  const requests=[];
  const {get,post,db,north,team,south,used}=await studio(t,async query=>{
    requests.push(query);
    return [{text:'Open on Friday.',url:'https://harbor.example/about'}];
  });
  const start=await (await get('/start?client=1')).text();
  assert.match(start,/Uses one AI script batch per attempt/);
  assert.equal(requests.length,0);
  const form={query:'harbor.example/about?ref=private',request_id:token(),client:'2',brief:'Sensitive details'};
  assert.equal((await post(form,'')).status,303);
  assert.equal((await post(form,north,'https://other.example')).status,403);
  for (const item of [{...form,request_id:'bad'},{...form,query:'file:///tmp'},[['query','one'],['query','two'],['request_id',token()]]])
    assert.equal((await post(item)).status,400);
  assert.equal(used(1),0);
  const pair=await Promise.all([post(form),post(form,team)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(requests,[{domain:'harbor.example'}]);
  assert.equal(used(1),1);
  assert.equal(used(2),0);
  assert.equal((await post(form,south)).status,200);
  assert.equal(used(2),1);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,0);
  assert.equal(db.prepare('SELECT brief_notes FROM client_profiles WHERE station=1').get().brief_notes,'Approved details.');
  db.prepare('UPDATE writing_usage SET count=? WHERE station=1').run(dailyLimit);
  assert.equal((await post({...form,request_id:token()})).status,429);
  assert.equal(used(1),dailyLimit);
  db.prepare('INSERT INTO trial_periods VALUES(1,?)').run(Date.now()-1);
  assert.equal((await post({...form,request_id:token()})).status,403);
  assert.equal(requests.length,2);
});

test('search failures keep provider errors private and revoked users do not receive late results',async t=>{
  const {post,used,team,db}=await studio(t,async query=>{
    if (query.name==='Fail') throw new Error('provider secret');
    db.exec('DELETE FROM members');
    return [{text:'Should not return.',url:'https://harbor.example'}];
  });
  const failed=await post({query:'Fail',request_id:token()});
  assert.equal(failed.status,502);
  assert.doesNotMatch(await failed.text(),/provider secret/);
  const late=await post({query:'Succeed',request_id:token()},team);
  assert.equal(late.status,403);
  assert.doesNotMatch(await late.text(),/Should not return/);
  assert.equal(used(1),2);
});

test('on-device ranking surfaces a late, relevant offering, preserves terms and avoids recommending repeats',()=>{
  const items=['A town by the sea.','Customers come from all around.','A small coffee shop.',
    'Our team is here to help.','Service with a smile.','Read the story of our family.',
    'We roast coffee in small batches since 1985.',
    'We roast coffee in small batches since 1985 every morning.',
    'Open seven days a week.','Offer expires Thursday.','Visit us on Oak Street.'];
  const {rows,skipped}=extractFacts(items.join('\n'),'coffee roast');
  const chosen=rows.filter(r=>r.suggested);
  assert.equal(skipped,false);
  assert.deepEqual(rows.map(r=>r.text),items);
  assert.equal(chosen.length,3);
  assert.equal(chosen.filter(r=>r.text.includes('1985')).length,1);
  assert.equal(chosen.some(r=>r.text.includes('expires')),false);
  assert.equal(factKind(items[9]),'Terms');
  const large=extractFacts(Array.from({length:120},(_,i)=>'Business fact number '+i).join('\n'));
  assert.equal(large.rows.length,80);
  assert.equal(large.skipped,true);
});
