import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { issueInvite, openDatabase, token } from './db.js';

const origin = 'http://localhost:3100';
const campaign = {
  client:'new', advertiser:'Harbor Books', offer:'Meet local authors on Saturday',
  cta:'Visit our store on Main Street', tone:'conversational'
};

async function setup(t,providers={}) {
  const dir = mkdtempSync(path.join(tmpdir(),'radio-quickstart-'));
  const db = openDatabase(dir);
  const server = createApp({db,origin,...providers}).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  async function join(name) {
    const response = await fetch(base+'/join',{
      method:'POST',headers:{origin},redirect:'manual',
      body:new URLSearchParams({name,email:name+'@example.test',password:'studio test passphrase',invite:issueInvite(db)})
    });
    assert.equal(response.status,303);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const owner = await join('North');
  const get = (url,cookie=owner)=>fetch(base+url,{headers:{cookie},redirect:'manual'});
  const post = (fields,cookie=owner,site=origin)=>fetch(base+'/start',{
    method:'POST',headers:{origin:site,cookie},body:new URLSearchParams(fields),redirect:'manual'
  });
  const save = (fields,cookie=owner)=>fetch(base+'/start',{
    method:'POST',headers:{origin,cookie,Accept:'application/json'},body:new URLSearchParams(fields),redirect:'manual'
  });
  return {db,dir,owner,join,get,post,save};
}

function spotUrl(response) {
  assert.equal(response.status,303);
  const url = response.headers.get('location');
  assert.match(url,/^\/spots\/\d+$/);
  return url;
}

test('the plain form creates three distinct, recordable scripts without a writing provider',async t=>{
  const {db,get,post} = await setup(t);
  assert.match(await (await get('/')).text(),/href="\/start"/);
  const scripts = new Set();
  for (const tone of ['conversational','playful','direct']) {
    const page = await (await get('/start')).text();
    assert.match(page,/<form[^>]*action="\/start"/);
    assert.match(page,/href="\/spots\/new"/);
    assert.ok(page.includes('value="'+tone+'"'));
    const request_id = /name="request_id" value="([0-9a-f]{64})"/.exec(page)?.[1];
    assert.ok(request_id);
    const url = spotUrl(await post({...campaign,tone,request_id}));
    const spot = db.prepare('SELECT title,brief,script,client FROM spots WHERE id=?').get(url.split('/').pop());
    assert.ok(spot.title.trim());
    assert.equal(spot.client,1);
    for (const value of [campaign.advertiser,campaign.offer,campaign.cta]) assert.ok(spot.script.includes(value));
    assert.ok(spot.brief.includes(campaign.offer));
    scripts.add(spot.script);
    const editor = await (await get(url)).text();
    assert.match(editor,/id="script-words"/);
    assert.match(editor,/id="record"/);
    assert.ok((await (await get('/')).text()).includes('href="'+url+'"'));
  }
  assert.equal(scripts.size,3);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM writing_usage').get().n,0);
});

test('own copy and edited samples persist verbatim, escape markup and never invoke AI',async t=>{
  const writer = t.mock.fn();
  const {db,dir,get,post} = await setup(t,{writeScripts:writer});
  const script = 'A good story starts here.\nBring a friend & read <together>.';
  const custom = {...campaign,client:'spec',tone:'custom',offer:'',cta:'',script,title:'Book club',request_id:token()};
  const url = spotUrl(await post(custom));
  const html = await (await get(url)).text();
  assert.match(html,/Bring a friend &amp; read &lt;together&gt;/);
  assert.doesNotMatch(html,/<together>/);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,0);
  const edited = 'Meet our guest at noon. See you there!';
  spotUrl(await post({...campaign,tone:'playful',script:edited,request_id:token()}));
  assert.equal(writer.mock.callCount(),0);
  assert.equal(db.prepare('SELECT count(*) n FROM writing_usage').get().n,0);
  const reopened = openDatabase(dir);
  try {
    const [first,second] = reopened.prepare('SELECT title,script,client,brief FROM spots ORDER BY id').all();
    assert.equal(first.title,custom.title);
    assert.equal(first.script,script);
    assert.equal(first.client,null);
    assert.ok(first.brief.trim());
    assert.equal(second.script,edited);
    assert.ok(second.client);
  } finally { reopened.close(); }
});

test('client selection and retries stay in the signed-in workspace',async t=>{
  const {db,join,get,post} = await setup(t);
  const south = await join('South');
  const form = {...campaign,request_id:token()};
  const [a,b] = await Promise.all([post(form),post(form)]);
  const url = spotUrl(a);
  assert.equal(spotUrl(b),url);
  assert.equal((await post({...form,advertiser:'Changed name'})).status,409);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,1);
  db.prepare('INSERT INTO client_profiles(station,client,contact,brief_notes,revision) VALUES (1,1,?,?,1)')
    .run('Sarah','Say & spell the store name');
  const chooser = await (await get('/start')).text();
  assert.match(chooser,/Harbor Books/);
  assert.match(await (await get('/clients/1')).text(),/href="\/start\?client=1"/);
  assert.match(await (await get('/start?client=1')).text(),/<option value="1" selected/);
  assert.equal((await get('/start?client=1',south)).status,404);
  assert.match(chooser,/Say &amp; spell the store name/);
  assert.doesNotMatch(await (await get('/start',south)).text(),/Harbor Books|spell the store name/);
  assert.equal((await get(url,south)).status,404);
  const saved = {...campaign,client:'1',advertiser:'Ignore this name',request_id:token()};
  assert.equal((await post(saved,south)).status,404);
  const savedUrl = spotUrl(await post(saved));
  const script = db.prepare('SELECT script FROM spots WHERE id=?').get(savedUrl.split('/').pop()).script;
  assert.match(script,/Harbor Books/);
  assert.doesNotMatch(script,/Ignore this name/);
  spotUrl(await post({...campaign,advertiser:'HARBOR BOOKS',request_id:token()}));
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,1);
  const profile = db.prepare('SELECT contact,brief_notes,revision FROM client_profiles WHERE station=1 AND client=1').get();
  assert.deepEqual({...profile},{contact:'Sarah',brief_notes:'Say & spell the store name',revision:1});
  // Two stations can cover the same business and never share its client record.
  const other = spotUrl(await post(form,south));
  assert.notEqual(other,url);
  assert.equal((await get(other)).status,404);
  assert.equal(db.prepare('SELECT count(DISTINCT client) n FROM spots').get().n,2);
});

test('invalid, expired, anonymous and cross-site submissions create neither clients nor commercials',async t=>{
  const {db,owner,get,post} = await setup(t);
  const form = {...campaign,request_id:token()};
  assert.equal((await get('/start','')).headers.get('location'),'/login');
  assert.equal((await post(form,'')).headers.get('location'),'/login');
  assert.equal((await post(form,owner,'https://elsewhere.test')).status,403);
  for (const fields of [{request_id:'bad'},{offer:' '},{advertiser:''},{tone:'unknown'},{tone:'custom',script:' '},
    {title:'x'.repeat(141)},{offer:'x'.repeat(1501)},{cta:'x'.repeat(501)},{script:'x'.repeat(8001)}]) {
    assert.equal((await post({...form,...fields})).status,400,Object.keys(fields).join(','));
  }
  db.prepare('UPDATE trial_periods SET ends=0 WHERE station=1').run();
  assert.equal((await get('/start')).headers.get('location'),'/usage');
  assert.doesNotMatch(await (await get('/')).text(),/href="\/start"/);
  assert.equal((await post(form)).status,403);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,0);
});

test('if saving a commercial fails, the client and retry key roll back with it',async t=>{
  const {db,post} = await setup(t);
  const form = {...campaign,request_id:token()};
  db.exec(`CREATE TEMP TRIGGER reject_spot BEFORE INSERT ON spots BEGIN
    SELECT RAISE(ABORT,'Test save failure');
  END`);
  assert.equal((await post(form)).status,500);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,0);
  db.exec('DROP TRIGGER reject_spot');
  const url = spotUrl(await post(form));
  assert.equal(spotUrl(await post(form)),url);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,1);
});

test('selected duration, alternate opening and saved client defaults carry into a spot',async t=>{
  const {db,get,post,join} = await setup(t);
  db.prepare('INSERT INTO clients(station,name) VALUES (?,?)').run(1,'Port Books');
  db.prepare(`INSERT INTO client_brands(station,client,cta,pronunciation,disclaimer,tone,target)
    VALUES (1,1,?,?,?,?,15)`).run('Call the store','Port like fort','While supplies last.','playful');
  const html = await (await get('/start?client=1')).text();
  assert.match(html,/name="target" value="15" checked/);
  assert.match(html,/name="tone" value="playful" checked/);
  assert.match(html,/name="cta"[^>]+value="Call the store"/);
  assert.match(html,/data-pronunciation="Port like fort"/);
  assert.doesNotMatch(await (await get('/start',await join('East'))).text(),/Port like fort|Call the store|While supplies last/);
  const form={...campaign,request_id:token(),client:'1',target:'60',tone:'playful',hook:'1'};
  for (const field of [{target:'20'},{target:'30s'},{hook:'9'}]) assert.equal((await post({...form,...field})).status,400);
  const spot = db.prepare('SELECT target,script,brief FROM spots WHERE id=?');
  const load = response=>spot.get(spotUrl(response).split('/').pop());
  const generated=load(await post(form));
  assert.equal(generated.target,60);
  assert.match(generated.script,/Plot twist/);
  assert.match(generated.script,/While supplies last\.$/);
  assert.doesNotMatch(generated.script+generated.brief,/Port like fort/);
  const own=load(await post({...form,request_id:token(),tone:'custom',script:'My finished read.'}));
  assert.equal(own.script,'My finished read.');
});

const repeatOffer='We sell local art. Save 15% on Friday. One per guest. Open daily at six.';
function withFacts(fields={},details={}) {
  const data={...campaign,offer:repeatOffer,request_id:token(),...fields};
  data.keep_facts=JSON.stringify({client:data.client,name:campaign.advertiser,
    facts:['We sell local art.','Open daily at six.'],website:'harborbooks.com',...details});
  return data;
}

test('only chosen details persist with a client, separately from the current promotion and script',async t=>{
  const {db,post,get,join}=await setup(t);
  const data=withFacts({script:'My exact script. Save 15% on Friday.'});
  const [first,retry]=await Promise.all([post(data),post(data)]);
  assert.equal(first.status,303);
  assert.equal(first.headers.get('location'),'/spots/1?saved=profile');
  assert.equal(retry.headers.get('location'),first.headers.get('location'));
  assert.match(await (await get(first.headers.get('location'))).text(),/selected details are ready/);
  const spot=db.prepare('SELECT brief,script FROM spots WHERE id=1').get();
  assert.equal(spot.script,data.script);
  assert.ok(spot.brief.includes(repeatOffer));
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,1);
  const profile=db.prepare('SELECT * FROM client_profiles').get();
  assert.equal(profile.brief_notes,'We sell local art.\nOpen daily at six.');
  assert.equal(profile.revision,1);
  assert.equal(db.prepare('SELECT website FROM client_sites').get().website,'harborbooks.com');
  assert.match(await (await get('/start')).text(),/data-website="harborbooks.com"/);
  assert.doesNotMatch(await (await get('/start')).text(),/15% on Friday|One per guest/);
  assert.doesNotMatch(await (await get('/demo','')).text(),/keep_facts|harborbooks.com/);
  const south=await join('South');
  assert.doesNotMatch(await (await get('/start',south)).text(),/harborbooks.com|local art/);
  assert.equal((await post(withFacts({client:'1'}),south)).status,404);
  assert.equal((await post({...data,keep_facts:''})).status,409);
});

test('profile edits merge with current details and leave contact and brand preferences intact',async t=>{
  const {db,post,get}=await setup(t);
  db.exec(`INSERT INTO clients VALUES(1,1,'Harbor Books');
    INSERT INTO client_profiles VALUES(1,1,'Robin','We sell local art!',5);
    INSERT INTO client_brands(station,client,cta) VALUES(1,1,'Find us by the harbor.');`);
  const fields=withFacts({client:'1'});
  const res=await post(fields);
  assert.equal(res.status,303);
  const row=db.prepare('SELECT contact,brief_notes,revision FROM client_profiles WHERE client=1');
  assert.deepEqual({...row.get()},{contact:'Robin',brief_notes:'We sell local art!\nOpen daily at six.',revision:6});
  assert.equal(db.prepare('SELECT cta FROM client_brands').get().cta,'Find us by the harbor.');
  assert.equal((await post({...fields,request_id:token()})).status,303);
  assert.equal(row.get().revision,6);
  const race=await post(withFacts({client:'1',offer:'A new service.'},{facts:['A new service.'],website:'other.com'}));
  assert.match(await (await get(race.headers.get('location'))).text(),/profile changed/);
  assert.equal(row.get().revision,6);
  assert.equal(db.prepare('SELECT website FROM client_sites').get().website,'harborbooks.com');
  db.prepare('UPDATE client_profiles SET brief_notes=?').run('A'.repeat(1998));
  const full=await post(withFacts({client:'1'}));
  assert.match(await (await get(full.headers.get('location'))).text(),/business facts are full/);
  assert.equal(row.get().revision,6);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,4);
});

test('unselected facts, changed clients, specs and invalid imports cannot update another profile',async t=>{
  const {db,get,post}=await setup(t);
  spotUrl(await post({...campaign,request_id:token()}));
  const duplicate=await post(withFacts());
  assert.equal(duplicate.status,303);
  assert.match(await (await get(duplicate.headers.get('location'))).text(),/profile changed/);
  for (const details of [{facts:['We sell local art.','We sell local art.']},{facts:['This is private.']},
      {facts:[null]},{client:'2'},{website:'127.0.0.1'},{website:'harborbooks.com/private'},{website:'name@book.com'}]) {
    assert.equal((await post(withFacts({client:'1'},details))).status,400);
  }
  assert.equal((await post(withFacts({client:'spec'}))).status,400);
  assert.equal((await post({...withFacts(),keep_facts:'['})).status,400);
  assert.equal(db.prepare('SELECT count(*) n FROM client_profiles').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM client_sites').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,2);
});

test('failure while writing selected details rolls back the new client, spot and retry key',async t=>{
  const {db,post}=await setup(t);
  db.exec("CREATE TRIGGER stop_profile BEFORE INSERT ON client_sites BEGIN SELECT RAISE(ABORT,'test'); END");
  const fields=withFacts();
  assert.equal((await post(fields)).status,500);
  for (const table of ['clients','client_profiles','quickstart_requests','quickstart_profiles','spots'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
  db.exec('DROP TRIGGER stop_profile');
  assert.equal((await post(fields)).status,303);
});

async function draftKey(get,path='/start') {
  const html=await (await get(path)).text();
  return /data-draft="([a-f0-9]{64})"/.exec(html)[1];
}

test('a lost save response can be retried after a new profile hides the chosen facts',async t=>{
  const {get,save,db}=await setup(t);
  assert.match(await (await get('/start')).text(),/src="\/start-save.js"/);
  assert.equal((await get('/start-save.js')).status,200);
  const data=withFacts({draft_key:await draftKey(get),script:'Come see us on Friday.'});
  const expected={url:'/spots/1?saved=profile'};
  assert.deepEqual(await (await save(data)).json(),expected);
  assert.deepEqual(await (await save(data)).json(),expected);
  const retry={...data,keep_facts:'',retry_facts:data.keep_facts};
  assert.deepEqual(await (await save(retry)).json(),expected);
  assert.equal((await save({...retry,script:'New words.'})).status,409);
  assert.equal((await save({...retry,retry_facts:''})).status,409);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,1);
  assert.equal(db.prepare('SELECT revision FROM client_profiles').get().revision,1);
  const other=withFacts({advertiser:'Other Shop'},{name:'Other Shop'});
  const fresh={...other,keep_facts:'',retry_facts:other.keep_facts,draft_key:data.draft_key};
  assert.deepEqual(await (await save(fresh)).json(),{url:'/spots/2'});
  assert.equal(db.prepare('SELECT count(*) n FROM client_profiles').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM client_sites').get().n,1);
});

test('inline saves stay with the active login and client route, and validation permits a correction',async t=>{
  const {get,save,join,db}=await setup(t);
  const data={...campaign,request_id:token(),draft_key:await draftKey(get)};
  const south=await join('South');
  for (const r of [await save(data,south),await save({...data,draft_key:''}),await save({...data,initial_client:'1'})]) {
    assert.equal(r.status,409);
    assert.match((await r.json()).error,/sign-in changed/);
  }
  const invalid=await save({...data,offer:''});
  assert.equal(invalid.status,400);
  assert.match((await invalid.json()).error,/listeners/);
  assert.equal(db.prepare('SELECT count(*) n FROM spots').get().n,0);
  assert.deepEqual(await (await save(data)).json(),{url:'/spots/1'});
  const client={...data,client:'1',request_id:token(),initial_client:'1',
    draft_key:await draftKey(get,'/start?client=1')};
  assert.deepEqual(await (await save(client)).json(),{url:'/spots/2'});
  assert.equal(db.prepare('SELECT count(*) n FROM spots WHERE client=1 AND station=1').get().n,2);
});

test('the director can compare reads on a producer script without an offer or any local truncation',async t=>{
  const {directorIdea}=await import('./director-tools.js');
  const director=t.mock.fn();
  const {db,post}=await setup(t,{director});
  const script='My introduction.\n'+'An original line. '.repeat(400)+'Unchanged final words.';
  const source={...campaign,offer:'',script,pace:'156'};
  for (const tone of ['conversational','playful','direct']) {
    const choice=directorIdea(source,tone,15,null,false);
    assert.deepEqual(choice,{copy:script,performanceOnly:true});
  }
  const withOffer={...source,offer:'Guest signing on Saturday.'};
  assert.equal(directorIdea(withOffer,'direct',30,null,true).copy,script);
  assert.match(directorIdea(withOffer,'direct',30,null,false).copy,/Guest signing/);
  assert.deepEqual(directorIdea(source,'direct',30,{direct:'A fresh read.'},true),
    {copy:'A fresh read.',performanceOnly:false});
  const fields={...source,request_id:token(),tone:'direct',production:JSON.stringify({tone:'direct',bed:'drive',voice:'warm'})};
  assert.equal((await post({...fields,script:''})).status,400);
  assert.equal((await post({...fields,script:'X'.repeat(8001)})).status,400);
  assert.equal((await post(fields)).status,303);
  const saved=db.prepare('SELECT s.script,s.brief,d.tone,d.bed,d.voice FROM spots s JOIN spot_directions d ON d.spot=s.id').get();
  assert.equal(saved.script,script);
  assert.match(saved.brief,/See the saved script/);
  assert.ok(saved.brief.length<=4000);
  assert.deepEqual([saved.tone,saved.bed,saved.voice],['direct','drive','warm']);
  assert.equal(director.mock.callCount(),0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM writing_usage').get().n,0);
});
