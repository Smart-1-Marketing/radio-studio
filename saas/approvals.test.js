import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase, token } from './db.js';

const origin = 'http://localhost:3100';
const approved = {decision:'approved',reviewer:'  Jamie  '};
const changes = {decision:'changes',note:'Slow down the last line.'};

async function workspace(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'radio-approvals-'));
  const db = openDatabase(dir);
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = (url,cookie='',headers={})=>fetch(base+url,{headers:{cookie,...headers},redirect:'manual'});
  const post = (url,fields,cookie='',site=origin)=>fetch(base+url,{
    method:'POST',headers:{cookie,origin:site},body:new URLSearchParams(fields),redirect:'manual'
  });
  function station(name) {
    const id = db.prepare('INSERT INTO stations(name,email,salt,verifier) VALUES (?,?,?,?)')
      .run(name,name+'@example.test','','').lastInsertRowid;
    const session = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(session),id,Date.now()+60000);
    return {id,cookie:'radio_station_session='+session};
  }
  const east = station('East'), west = station('West');
  const add = (owner,name)=>db.prepare('INSERT INTO clients(station,name) VALUES (?,?)')
    .run(owner.id,name).lastInsertRowid;
  const client = add(east,'Coffee House'), other = add(east,'Tea Shop'), foreign = add(west,'West Bakery');
  db.prepare('INSERT INTO client_profiles(station,client,contact,brief_notes,revision) VALUES (?,?,?,?,1)')
    .run(east.id,client,'buyer@example.test','Confidential strategy');
  function record(customer,title,{review=null,decision=null,version=1}={}) {
    const spot = db.prepare(`INSERT INTO spots(station,client,title,brief,script)
      SELECT station,id,?,'Private pitch',? FROM clients WHERE id=?`)
      .run(title,'Visit us for '+title+'.',customer).lastInsertRowid;
    const id = token();
    db.prepare('INSERT INTO takes(spot,id,version,mime,audio,review,expires,decision) VALUES (?,?,?,?,?,?,?,?)')
      .run(spot,id,version,'audio/mpeg',Buffer.from('Audio for '+title),review,review?Date.now()+60000:null,decision);
    return {spot,id,review};
  }
  const select = (customer,ids,cookie=east.cookie)=>post('/approvals',[
    ['client',customer],...ids.map(id=>['take',id])
  ],cookie);
  async function board(customer,...takes) {
    const res = await select(customer,takes.map(take=>take.id));
    assert.equal(res.status,303);
    const location = res.headers.get('location');
    assert.match(location,/^\/approvals\?client=\d+&board=\d+$/);
    const params = new URL(location,base).searchParams;
    assert.equal(params.get('client'),String(customer));
    const id = Number(params.get('board'));
    const saved = db.prepare('SELECT token,expires FROM approval_boards WHERE id=? AND client=? AND station=?')
      .get(id,customer,east.id);
    assert.match(saved.token,/^[a-f0-9]{64}$/);
    assert.ok(saved.expires>Date.now());
    const path = '/listen/'+saved.token;
    const rows = db.prepare('SELECT id,take FROM approval_items WHERE board=?').all(id);
    assert.deepEqual(rows.map(row=>row.take).sort(),takes.map(take=>take.id).sort());
    const item = take=>path+'/'+rows.find(row=>row.take===take.id).id;
    return {id,location,path,item,revoke:'/approvals/'+id+'/revoke'};
  }
  const upload = ({spot,id})=>fetch(base+'/spots/'+spot+'/audio?version=1&take='+id,{
    method:'POST',headers:{origin,cookie:east.cookie,'Content-Type':'audio/wav'},redirect:'manual',
    body:Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000','hex')
  });
  return {db,east,west,client,other,foreign,record,select,board,upload,get,post};
}

test('only current, active recordings for the selected client can be shared together',async t=>{
  const {db,east,west,client,other,foreign,record,select,board,get,post} = await workspace(t);
  const ready = record(client,'Fresh roast');
  const archived = record(client,'Archived roast');
  db.prepare('INSERT INTO spot_organization(spot,archived) VALUES (?,1)').run(archived.spot);
  const stale = record(client,'Outdated',{version:2});
  const rejected = record(client,'Revise me',{decision:'changes'});
  const tea = record(other,'Iced tea');
  const bread = record(foreign,'Sourdough');
  assert.equal((await get('/approvals')).headers.get('location'),'/login');
  assert.equal((await select(client,[ready.id],'')).headers.get('location'),'/login');
  assert.equal((await post('/approvals',{client,take:ready.id},east.cookie,'https://other.test')).status,403);
  assert.equal((await get('/approvals',east.cookie)).status,200);
  const picker = await (await get('/approvals?client='+client,east.cookie)).text();
  assert.match(picker,/Fresh roast/);
  assert.ok(picker.includes(ready.id));
  for (const take of [archived,stale,rejected,tea,bread]) assert.ok(!picker.includes(take.id));
  assert.doesNotMatch(picker,/West Bakery|Sourdough/);
  assert.doesNotMatch(await (await get('/approvals?client='+client,west.cookie)).text(),/Coffee House|Fresh roast/);
  const ten = Array.from({length:10},(_,i)=>record(client,'Extra '+i));
  for (const bad of [archived,stale,rejected,tea,bread,{id:token()}]) {
    assert.ok([400,404,409].includes((await select(client,[ready.id,bad.id])).status));
  }
  for (const invalid of [[],[''],[ready.id,ready.id],[ready.id,...ten.map(take=>take.id)]]) {
    assert.ok([400,409].includes((await select(client,invalid)).status));
  }
  assert.ok([404,409].includes((await select(foreign,[bread.id])).status));
  assert.equal(db.prepare('SELECT count(*) n FROM approval_boards').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM approval_items').get().n,0);
  const bundle = await board(client,...ten);
  const html = await (await get(bundle.location,east.cookie)).text();
  const link = /<input\b(?=[^>]*\bid="review-link")[^>]*\bvalue="([^"]+)"/.exec(html)?.[1];
  assert.equal(link,origin+bundle.path,'The station can copy the new board link');
  assert.ok(!(await (await get(bundle.location,west.cookie)).text()).includes(bundle.path));
  assert.equal((await post(bundle.revoke,{},west.cookie)).status,404);
  assert.equal((await get(bundle.path)).status,200);
});

test('listeners see only selected recordings and approve or request changes independently',async t=>{
  const {db,east,client,record,board,get,post} = await workspace(t);
  assert.equal((await post('/branding',{revision:'',name:'Bay & Harbor',theme:'sky'},east.cookie)).status,303);
  const ready = record(client,'Espresso <fresh>');
  const pending = record(client,'Morning roast',{review:token()});
  const final = record(client,'Coffee beans',{decision:'approved'});
  record(client,'Secret offer');
  const bundle = await board(client,ready,pending,final);
  const first = bundle.item(ready), second = bundle.item(pending);
  const list = await get(bundle.path);
  assert.equal(list.status,200);
  const html = await list.text();
  assert.match(html,/Espresso &lt;fresh&gt;/);
  assert.match(html,/Morning roast/);
  for (const take of [ready,pending,final]) assert.ok(html.includes(bundle.item(take)));
  const detail = await get(second);
  assert.equal(detail.status,200);
  const form = await detail.text();
  assert.ok(form.includes('action="'+second+'"'));
  assert.ok(form.includes('src="'+second+'/audio"'));
  assert.match(form,/Visit us for Morning roast/);
  for (const res of [list,detail]) {
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.match(res.headers.get('x-robots-tag'),/noindex/);
  }
  for (const text of [html,form]) {
    assert.match(text,/Bay &amp; Harbor/);
    assert.doesNotMatch(text,/Secret offer|Private pitch|Confidential strategy|@example\.test|\/review\/|\/spots\/|<fresh>/);
    for (const secret of [ready.id,pending.id,pending.review,final.id]) assert.ok(!text.includes(secret));
  }
  const range = await get(first+'/audio','',{range:'bytes=0-4'});
  assert.equal(range.status,206);
  assert.equal(await range.text(),'Audio');
  assert.equal((await get(first+'/download')).status,403);
  assert.equal(await (await get(bundle.item(final)+'/download')).text(),'Audio for Coffee beans');
  assert.equal((await post(first,approved,'','https://other.test')).status,403);
  for (const fields of [{decision:'changes',note:'   '},{...changes,note:'x'.repeat(2001)},
    {decision:'yes'},{...approved,reviewer:'invalid\nname'}]) {
    assert.equal((await post(first,fields)).status,400);
  }
  assert.equal((await post(first,approved)).status,303);
  const followup=await (await get(first)).text();
  assert.ok(followup.includes('Review next spot') && followup.includes(second));
  const file = await get(first+'/download');
  assert.equal(file.status,200);
  assert.match(file.headers.get('content-disposition'),/attachment.*\.mp3/);
  assert.equal(await file.text(),'Audio for Espresso <fresh>');
  assert.equal(db.prepare('SELECT reviewer FROM review_signoffs WHERE take=?').get(ready.id).reviewer,'Jamie');
  assert.equal((await post(first,changes)).status,409);
  assert.equal((await post(second,changes)).status,303);
  assert.match(await (await get(second)).text(),/All spots reviewed/);
  assert.equal((await get(second+'/download')).status,403);
  assert.equal((await post('/review/'+pending.review,approved)).status,409);
  assert.match(await (await get('/review/'+pending.review)).text(),/Slow down the last line/);
  assert.equal(db.prepare('SELECT decision FROM takes WHERE id=?').get(ready.id).decision,'approved');
});

test('closing one link keeps the other live and prevents a second signoff',async t=>{
  const {db,east,client,record,board,upload,get,post} = await workspace(t);
  const coffee = record(client,'Holiday sale',{review:token()});
  const first = await board(client,coffee), second = await board(client,coffee);
  assert.notEqual(first.path,second.path);
  assert.equal((await post(first.revoke,{},east.cookie)).status,303);
  assert.equal((await post('/spots/'+coffee.spot+'/revoke',{
    version:1,take:coffee.id,review:coffee.review
  },east.cookie)).status,303);
  assert.equal((await get(first.item(coffee)+'/audio')).status,404);
  assert.equal((await get('/review/'+coffee.review+'/audio')).status,404);
  assert.equal((await upload(coffee)).status,409);
  assert.equal((await post(second.item(coffee),changes)).status,303);
  assert.equal((await post(second.item(coffee),approved)).status,409);
  assert.equal(db.prepare('SELECT note FROM takes WHERE id=?').get(coffee.id).note,changes.note);
  assert.equal((await post(second.revoke,{},east.cookie)).status,303);
  assert.equal((await upload(coffee)).status,201);
});

test('simultaneous decisions on an individual link and a board share one signed result',async t=>{
  const {db,client,record,board,post} = await workspace(t);
  const coffee = record(client,'Double espresso',{review:token()});
  const bundle = await board(client,coffee);
  const attempts = await Promise.all([
    post(bundle.item(coffee),approved),
    post('/review/'+coffee.review,{...changes,reviewer:'Alex'})
  ]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[303,409]);
  const receipt = db.prepare(`SELECT decision,note,reviewer FROM takes t
    JOIN review_signoffs r ON r.take=t.id WHERE t.id=?`).get(coffee.id);
  assert.deepEqual({...receipt},attempts[0].status===303
    ? {decision:'approved',note:null,reviewer:'Jamie'}
    : {...changes,reviewer:'Alex'});
});

test('restarting a review removes that take from every previous board without losing the other items',async t=>{
  const {db,east,client,record,board,get,post} = await workspace(t);
  const coffee = record(client,'Holiday special'), other = record(client,'Breakfast special');
  const pair = await board(client,coffee,other), solo = await board(client,coffee);
  assert.equal((await post(pair.item(coffee),changes)).status,303);
  assert.equal((await post('/spots/'+coffee.spot+'/share',{version:1,take:coffee.id},east.cookie)).status,303);
  for (const link of [pair,solo]) {
    assert.equal((await get(link.item(coffee)+'/audio')).status,404);
    assert.equal((await post(link.item(coffee),approved)).status,404);
  }
  assert.equal((await get(solo.path)).status,404);
  assert.equal(await (await get(pair.item(other)+'/audio')).text(),'Audio for Breakfast special');
  const fresh = db.prepare('SELECT review,decision FROM takes WHERE id=?').get(coffee.id);
  assert.equal(fresh.decision,null);
  assert.equal((await post('/review/'+fresh.review,approved)).status,303);
});

test('item access stays scoped to the board, client and current version on every request',async t=>{
  const {db,client,other,record,board,get,post} = await workspace(t);
  const coffee = record(client,'Morning roast');
  const tea = record(other,'Herbal tea',{decision:'approved'});
  const a = await board(client,coffee), b = await board(other,tea);
  async function closed(url) {
    for (const suffix of ['','/audio','/download']) assert.equal((await get(url+suffix)).status,404,suffix);
    assert.equal((await post(url,approved)).status,404);
  }
  await closed(b.item(tea).replace(b.path,a.path));
  await closed(a.item(coffee).replace(a.path,b.path));
  assert.equal((await get('/listen/'+token())).status,404);
  for (const url of [a.path+'%22%3E', a.item(coffee)+'%22%3E', a.path+'%22%3E/1']) {
    const response=await get(url);
    assert.equal(response.status,404);
    assert.doesNotMatch(await response.text(),/href="\/listen\//);
  }
  db.prepare('UPDATE spots SET client=? WHERE id=?').run(other,coffee.spot);
  await closed(a.item(coffee));
  assert.equal((await get(a.path)).status,404);
  db.prepare('UPDATE takes SET version=2 WHERE id=?').run(tea.id);
  await closed(b.item(tea));
  assert.equal((await get(b.path)).status,404);
});

test('active boards lock replacement until revocation or expiry, while approved takes stay locked',async t=>{
  const {db,east,client,record,board,upload,get,post} = await workspace(t);
  const roast = record(client,'Morning roast');
  const beans = record(client,'Coffee beans',{decision:'approved',review:token()});
  const bundle = await board(client,roast,beans);
  assert.equal((await upload(roast)).status,409);
  assert.equal((await post(bundle.revoke,{},east.cookie)).status,303);
  assert.equal((await get(bundle.path)).status,404);
  assert.equal((await get(bundle.item(beans)+'/download')).status,404);
  assert.equal((await post(bundle.item(roast),approved)).status,404);
  assert.equal(await (await get('/review/'+beans.review+'/download')).text(),'Audio for Coffee beans');
  assert.equal((await post('/spots/'+beans.spot+'/revoke',{
    version:1,take:beans.id,review:beans.review
  },east.cookie)).status,303);
  assert.equal((await upload(beans)).status,409);
  const fresh = await board(client,roast);
  assert.notEqual(fresh.path,bundle.path);
  db.prepare('UPDATE approval_boards SET expires=? WHERE id=?').run(Date.now(),fresh.id);
  for (const url of [fresh.path,fresh.item(roast),fresh.item(roast)+'/audio',fresh.item(roast)+'/download']) {
    assert.equal((await get(url)).status,404);
  }
  assert.equal((await post(fresh.item(roast),approved)).status,404);
  assert.equal((await upload(roast)).status,201);
  assert.equal((await get(fresh.item(roast)+'/audio')).status,404);
});

test('an expired trial blocks new boards but still lets the studio close existing links',async t=>{
  const {db,east,client,record,board,select,get,post} = await workspace(t);
  const coffee = record(client,'Morning roast');
  const bundle = await board(client,coffee);
  db.prepare('INSERT INTO trial_periods(station,ends) VALUES (?,?)').run(east.id,Date.now());
  assert.equal((await select(client,[coffee.id])).status,403);
  assert.equal((await get(bundle.path)).status,200);
  assert.equal((await post(bundle.revoke,{},east.cookie)).status,303);
  assert.equal((await get(bundle.path)).status,404);
  assert.equal((await get(bundle.item(coffee)+'/audio')).status,404);
});

async function readZip(response) {
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.match(response.headers.get('content-disposition'),/^attachment; filename="approved-[a-z]+\.zip"$/);
  assert.match(response.headers.get('content-type'),/^application\/zip/);
  return unzipSync(new Uint8Array(await response.arrayBuffer()));
}

test('collection ZIP downloads approved audio only, keeps same-name files distinct and omits private records',async t=>{
  const {db,east,west,client,other,foreign,record,board,get,post}=await workspace(t);
  const title='../../Café & Co.\\Launch';
  const first=record(client,title);
  const edit=record(client,'Earlier idea');
  const second=record(client,title,{review:token()});
  const pending=record(client,'Next draft');
  record(client,'Unselected',{decision:'approved'});
  record(other,'Another customer',{decision:'approved'});
  record(foreign,'Another studio',{decision:'approved'});
  const wav=Buffer.alloc(160001,0xba);
  const mp3=Buffer.alloc(90000,0x3c);
  db.prepare('UPDATE takes SET audio=?,mime=? WHERE id=?').run(wav,'audio/wav',first.id);
  db.prepare('UPDATE takes SET audio=? WHERE id=?').run(mp3,second.id);
  const bundle=await board(client,first,edit,second,pending);
  const publicPath=bundle.path+'/approved.zip';
  const teamPath='/approvals/'+bundle.id+'/approved.zip';
  assert.equal((await get(publicPath)).status,403);
  assert.equal((await get(teamPath,east.cookie)).status,403);
  assert.doesNotMatch(await (await get(bundle.path)).text(),/approved\.zip/);
  assert.doesNotMatch(await (await get(bundle.location,east.cookie)).text(),/approved\.zip/);
  assert.equal((await post(bundle.item(first),approved)).status,303);
  assert.equal((await post(bundle.item(edit),changes)).status,303);
  assert.equal((await post('/review/'+second.review,{decision:'approved',reviewer:'Sam'})).status,303);
  const html=await (await get(bundle.path)).text();
  assert.ok(html.includes('href="'+publicPath+'"'));
  assert.ok(!html.includes(teamPath));
  assert.ok(html.includes('href="'+bundle.item(first)+'/download"'));
  const preview=await (await get(bundle.location,east.cookie)).text();
  assert.ok(preview.includes('href="'+teamPath+'"'));
  assert.match(preview,/2 of 4 approved/);
  const one='01-Cafe-Co-Launch-V1-30s', two='03-Cafe-Co-Launch-V1-30s';
  const guest=await get(publicPath+'?include=script&producer=1',east.cookie);
  assert.match(guest.headers.get('x-robots-tag'),/noindex/);
  const audio=await readZip(guest);
  assert.deepEqual(Object.keys(audio),[one+'.wav',two+'.mp3']);
  assert.deepEqual(Buffer.from(audio[one+'.wav']),wav);
  assert.deepEqual(Buffer.from(audio[two+'.mp3']),mp3);
  assert.equal((await get(teamPath)).headers.get('location'),'/login');
  assert.equal((await get(teamPath,west.cookie)).status,404);
  const team=await readZip(await get(teamPath,east.cookie));
  assert.equal(Object.keys(team).length,6);
  for (const [name,ext,reviewer] of [[one,'.wav','Jamie'],[two,'.mp3','Sam']]) {
    const basename=name+ext;
    assert.deepEqual(team[name+'/'+basename],audio[basename]);
    assert.equal(strFromU8(team[name+'/Script.txt']),'Visit us for '+title+'.');
    const receipt=strFromU8(team[name+'/Approval.txt']);
    assert.ok(receipt.includes('Approved recording · '+basename));
    assert.ok(receipt.includes('Reviewer name as entered · '+reviewer));
    assert.doesNotMatch(receipt,/Private pitch|Confidential strategy|@example\.test|\/review\/|\/listen\/|[0-9a-f]{64}/);
  }
});

test('approved ZIPs close with their own link, validate each version and keep approved deliveries during a trial pause',async t=>{
  const {db,east,client,other,record,board,get,post}=await workspace(t);
  const aa=record(client,'First',{decision:'approved'});
  const bb=record(client,'Second',{decision:'approved'});
  const dual=await board(client,aa,bb),otherLink=await board(client,aa);
  const team='/approvals/'+dual.id+'/approved.zip',guest=dual.path+'/approved.zip';
  db.prepare('INSERT INTO trial_periods(station,ends) VALUES (?,?)').run(east.id,Date.now());
  assert.equal(Object.keys(await readZip(await get(guest))).length,2);
  assert.equal(Object.keys(await readZip(await get(team,east.cookie))).length,6);
  db.prepare('UPDATE spots SET client=? WHERE id=?').run(other,bb.spot);
  assert.equal(Object.keys(await readZip(await get(guest))).length,1);
  assert.equal(Object.keys(await readZip(await get(team,east.cookie))).length,3);
  assert.equal((await post(dual.revoke,{},east.cookie)).status,303);
  assert.equal((await get(guest)).status,404);
  assert.equal((await get(team,east.cookie)).status,404);
  const otherGuest=otherLink.path+'/approved.zip',otherTeam='/approvals/'+otherLink.id+'/approved.zip';
  assert.equal(Object.keys(await readZip(await get(otherGuest))).length,1);
  db.prepare('UPDATE takes SET version=2 WHERE id=?').run(aa.id);
  assert.equal((await get(otherGuest)).status,404);
  assert.equal((await get(otherTeam,east.cookie)).status,404);
  db.prepare('UPDATE takes SET version=1 WHERE id=?').run(aa.id);
  db.prepare('UPDATE approval_boards SET expires=? WHERE id=?').run(Date.now(),otherLink.id);
  assert.equal((await get(otherGuest)).status,404);
  assert.equal((await get(otherTeam,east.cookie)).status,404);
});

test('all ten approved takes can share a ZIP and download throttling leaves other links and single audio accessible',async t=>{
  const {east,client,record,board,get}=await workspace(t);
  const ten=Array.from({length:10},()=>record(client,'📻',{decision:'approved'}));
  const bundle=await board(client,...ten),solo=await board(client,ten[1]);
  const url=bundle.path+'/approved.zip';
  for (let i=0;i<12;i++) {
    const records=await readZip(await get(url));
    assert.equal(Object.keys(records).length,10);
    assert.ok(Object.keys(records).every(name=>/^\d\d-commercial-V1-30s\.mp3$/.test(name)));
  }
  assert.equal((await get(url)).status,429);
  assert.equal(Object.keys(await readZip(await get(solo.path+'/approved.zip'))).length,1);
  assert.equal(Object.keys(await readZip(await get('/approvals/'+bundle.id+'/approved.zip',east.cookie))).length,30);
  assert.equal((await get(bundle.item(ten[0])+'/download')).status,200);
});
