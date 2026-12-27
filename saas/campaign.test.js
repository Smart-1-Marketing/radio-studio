import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { openDatabase, token, digest } from './db.js';
import { createEdition } from './revisions.js';
import { createCampaignWriter } from './director.js';
import { campaignDraft } from './campaign.js';

async function studio(t,options={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'radio-campaign-'));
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
  db.exec(`INSERT INTO spots(id,station,client,title,brief,script,target) VALUES
    (1,1,1,'Friday 25%','October 25% off','Friday at East Bikes. Save 25% this October. Come see us before noon.',30),
    (2,2,2,'Private','Private','Private',30);
    INSERT INTO spot_directions VALUES(1,'playful','warm','none');
    INSERT INTO takes(spot,id,version,mime,audio,review,expires,decision) VALUES(1,'original',1,'audio/wav',X'00','code',9999999999999,'approved');
    UPDATE client_brands SET cta='Friday 25% off';`);
  async function form(id=1) {
    const html=await (await get('/spots/'+id)).text();
    const panel=html.split('id="campaign"')[1].split('</form>')[0];
    return Object.fromEntries([...panel.matchAll(/name="(snapshot|request_id)" value="([a-f0-9]+)"/g)].map(([,key,value])=>[key,value]));
  }
  const submit=async(fields,slots=[15,30,60],id=1)=>{
    const data=new URLSearchParams(fields);
    for (const slot of slots) data.append('length',slot);
    return post('/spots/'+id+'/campaign',data);
  };
  const count=table=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
  return {db,get,post,form,submit,count};
}

test('one click creates a draft per slot. A retry finds the same set without duplicating an approved take',async t=>{
  const {db,get,form,submit,count}=await studio(t);
  const fields=await form();
  const original=db.prepare('SELECT * FROM spots WHERE id=1').get();
  for (let i=0;i<2;i++) {
    const res=await submit(fields);
    assert.equal(res.status,303);
    assert.equal(res.headers.get('location'),'/campaigns/1');
  }
  assert.equal(count('campaigns'),1);
  assert.equal(count('campaign_items'),3);
  assert.equal(count('writing_usage'),0);
  assert.equal(count('takes'),1);
  assert.equal(db.prepare('SELECT decision FROM takes').get().decision,'approved');
  assert.deepEqual(db.prepare('SELECT * FROM spots WHERE id=1').get(),original);
  const rows=db.prepare('SELECT s.*,v.source,d.voice,d.bed FROM spots s JOIN spot_versions v ON v.spot=s.id JOIN spot_directions d ON s.id=d.spot ORDER BY s.target').all();
  assert.deepEqual(rows.map(r=>r.target),[15,30,60]);
  assert.ok(rows.every(r=>r.source===1 && r.client===1 && r.voice==='warm' && r.bed==='none' && r.script.includes('While supplies last.')));
  assert.ok(rows[2].script.length>rows[1].script.length);
  const page=await (await get('/campaigns/1')).text();
  assert.match(page,/0 of 3 recorded/);
  assert.doesNotMatch(page,/Private notes|original.*audio\/wav|cp-share/);
  assert.equal((await submit(fields,[15])).status,409);
  db.exec('UPDATE sessions SET station=2');
  assert.equal((await get('/campaigns/1')).status,404);
  assert.equal((await submit(fields)).status,404);
});

test('seasonal replacement retires stale copy, carries directions forward and tracks later recorded revisions',async t=>{
  const {db,get,form,submit}=await studio(t);
  const fields={...await form(),offer:'Save $12 on winter tires.',action:'Phone us today.',season:'winter',style:'direct'};
  assert.equal((await submit(fields,[30,60])).status,303);
  const rows=db.prepare('SELECT s.*,d.tone FROM spots s JOIN spot_directions d ON s.id=d.spot WHERE s.id>2').all();
  assert.equal(rows.length,2);
  for (const row of rows) {
    assert.doesNotMatch(row.title+row.script+row.brief,/25%|October|Friday/);
    assert.match(row.script,/winter.*\$12.*Phone us today.*While supplies last\./s);
    assert.equal(row.tone,'direct');
  }
  const id=createEdition(db,rows[0],{script:'Latest revision.'},token(),token());
  db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES(?,'ready',1,'audio/wav',X'00')").run(id);
  assert.equal(db.prepare('SELECT tone FROM spot_directions WHERE spot=?').get(id).tone,'direct');
  assert.equal((await submit(await form(id),[15],id)).status,303);
  const original=await (await get('/campaigns/1')).text();
  assert.match(original,/1 of 2 recorded/);
  assert.match(original,/Latest revision\./);
  assert.match(original,/name="take" value="ready"/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM campaign_items WHERE campaign=2').get().n,1);
  assert.match(await (await get('/spots/'+id)).text(),/href="\/campaigns\/2"/);
});

test('empty, stale, unsupported and expired submissions create nothing',async t=>{
  const {form,submit,db,count}=await studio(t);
  const fields=await form();
  for (const slots of [[],[15,15],[20],[15,30,60,60]]) assert.equal((await submit(fields,slots)).status,400);
  for (const bad of [{style:'constructor'},{mode:'invalid'},{season:'__proto__'},{offer:'x'.repeat(1501)}])
    assert.equal((await submit({...fields,...bad})).status,400);
  assert.equal((await submit({...fields,mode:'ai'})).status,503);
  db.exec("UPDATE client_brands SET disclaimer='Revised terms.'");
  assert.equal((await submit(fields)).status,409);
  db.exec('INSERT INTO trial_periods VALUES(1,1)');
  assert.equal((await submit(fields)).status,403);
  assert.equal(count('campaigns'),0);
});

test('AI batches exclude private data and superseded promotions. Retries spend only one attempt',async t=>{
  const seen=[];
  const {db,form,submit}=await studio(t,{campaignWriter:async input=>{
    seen.push(input);
    return {15:'East Bikes on sale.',60:'Big sale at East Bikes.'};
  }});
  const fields={...await form(),mode:'ai',offer:'20% off in January.'};
  for (let i=0;i<2;i++) assert.equal((await submit(fields,[15,60])).status,303);
  assert.equal(seen.length,1);
  assert.doesNotMatch(JSON.stringify(seen),/Private|Friday|October|25%/);
  assert.equal(seen[0].copy,fields.offer);
  assert.deepEqual(seen[0].lengths.map(l=>l.seconds),[15,60]);
  assert.equal(db.prepare('SELECT count FROM writing_usage').get().count,1);
  assert.match(db.prepare('SELECT script FROM spots WHERE id=3').get().script,/While supplies last\./);
  db.exec('UPDATE writing_usage SET count=10');
  assert.equal((await submit({...await form(),mode:'ai'})).status,429);
  assert.equal(seen.length,1);
});

test('incomplete or failed AI batches roll back every draft and account for attempts',async t=>{
  let fail=false;
  const {db,form,submit,count}=await studio(t,{campaignWriter:async()=>{
    if (fail) throw new Error('provider');
    return {15:'Only one usable script.'};
  }});
  const fields={...await form(),mode:'ai'};
  assert.equal((await submit(fields)).status,502);
  assert.equal((await submit(fields)).status,409);
  fail=true;
  assert.equal((await submit({...await form(),mode:'ai'})).status,502);
  assert.equal(count('campaigns')+count('spot_versions')+count('campaign_items'),0);
  assert.equal(count('spots'),2);
  assert.equal(db.prepare('SELECT count FROM writing_usage').get().count,2);
});

test('access and source details are rechecked after the writer returns',async t=>{
  let change;
  const {db,form,submit,count}=await studio(t,{campaignWriter:async()=>{
    db.exec(change);
    return {15:'Fresh script.'};
  }});
  change="UPDATE spots SET title='New title' WHERE id=1";
  assert.equal((await submit({...await form(),mode:'ai'},[15])).status,409);
  change='DELETE FROM sessions';
  assert.equal((await submit({...await form(),mode:'ai'},[15])).status,403);
  assert.equal(count('campaigns'),0);
});

test('campaign adapter requests length-keyed JSON with provider storage disabled',async()=>{
  const writer=createCampaignWriter({key:'test',request:async(url,opts)=>{
    const data=JSON.parse(opts.body);
    assert.equal(data.store,false);
    assert.match(data.instructions,/requested length/);
    assert.equal(data.text.format.type,'json_schema');
    assert.equal(data.text.format.strict,true);
    assert.deepEqual(data.text.format.schema.required,['15']);
    assert.deepEqual(data.text.format.schema.properties,{'15':{type:'string'}});
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"15":"Short read."}'}]}]});
  }});
  assert.deepEqual(await writer({lengths:[{seconds:15,maxWords:37}]}),{15:'Short read.'});
});

test('shortening preserves the offer, full terms and CTA even if the read still runs long',()=>{
  const disclaimer='While supplies last. Limit one per household.';
  const script='Start the day with us. '+('A little something extra for your morning. '.repeat(9))+
    'East Bikes has $20 off on Friday. Minimum purchase applies. Call 800-555-0199. '+disclaimer;
  const result=campaignDraft({name:'East Bikes',script,brief:'Offer',target:60,disclaimer},{},15);
  assert.ok(result.length<script.length);
  assert.ok(result.includes('East Bikes has $20 off on Friday. Minimum purchase applies. Call 800-555-0199.'));
  assert.ok(result.endsWith(disclaimer));
});
