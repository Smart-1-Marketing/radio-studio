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
  return {db,dir,owner,join,get,post};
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
