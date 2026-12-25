import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest,openDatabase,token } from './db.js';

const route='/clients/import';
const proof=html=>html.match(/name="proof" value="([a-f0-9]+)"/)?.[1];
async function setup(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'studio-clients-'));
  const db=openDatabase(dir);
  const origin='http://localhost:3100';
  const server=createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  db.exec("INSERT INTO stations VALUES (1,'North','a@example.test','',''),(2,'South','b@example.test','','')");
  function station(id) {
    const raw=token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(raw),id,Date.now()+60000);
    const cookie='radio_station_session='+raw;
    const get=(path=route)=>fetch(base+path,{redirect:'manual',headers:{cookie}});
    const post=(rows,confirm,site=origin)=>fetch(base+route+(confirm===undefined?'':'/add'),{
      method:'POST',redirect:'manual',headers:{cookie,origin:site},
      body:new URLSearchParams(confirm===undefined?{rows}:{rows,proof:confirm})
    });
    return {get,post};
  }
  return {db,north:station(1),south:station(2),base};
}

test('preview maps quoted CSV, keeps existing profiles and skips repeated names before explicit add',async t=>{
  const {db,north,south}=await setup(t);
  db.exec(`INSERT INTO clients VALUES (1,1,'Café'),(2,2,'Coast, Inc.');
    INSERT INTO client_profiles VALUES (1,1,'Original','Original facts',3);`);
  const rows='\uFEFFNotes,Client name,Contact\r\n"Fresh ""pies"", daily\r\nSaturday too","Coast, Inc.",Mae\r\n\r\nChanged,CAFÉ,Jo\r\nAgain,"coast, inc.",Joe';
  const preview=await (await north.post(rows)).text();
  assert.match(preview,/1 ready to add · 2 skipped/);
  assert.match(preview,/Repeated/);
  assert.doesNotMatch(preview,/Original facts/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM clients').get().n,2);
  const add=await north.post(rows,proof(preview));
  assert.equal(add.status,303);
  assert.equal(add.headers.get('location'),'/clients?added=1');
  assert.deepEqual(db.prepare('SELECT contact,brief_notes,revision FROM client_profiles ORDER BY client').all().map(x=>({...x})),[
    {contact:'Original',brief_notes:'Original facts',revision:3},
    {contact:'Mae',brief_notes:'Fresh "pies", daily\nSaturday too',revision:1}
  ]);
  assert.doesNotMatch(await (await south.get('/clients')).text(),/Mae|Original/);
  const replay=await north.post(rows,proof(preview));
  assert.equal(replay.status,409);
  assert.doesNotMatch(await replay.text(),/formaction="\/clients\/import\/add"/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM clients').get().n,3);
});

test('template, plain names and pasted spreadsheet rows work without extra columns',async t=>{
  const {db,north}=await setup(t);
  assert.match(await (await north.get('/clients')).text(),/href="\/clients\/import"/);
  const template=await north.get(route+'/template.csv');
  assert.match(template.headers.get('content-disposition'),/attachment/);
  assert.match(await (await north.post(await template.text())).text(),/2 ready to add/);
  assert.match(await (await north.post('Client,Notes\n"Third, Inc.","Tabs\there"')).text(),/1 ready to add/);
  const attack='</textarea><script>bad()</script>';
  const rows='\n Harbor, Inc.\t Jo \t"Phone\torders\nonly"\n\nFreeform\nShop\t'+attack;
  const html=await (await north.post(rows)).text();
  assert.match(html,/3 ready to add/);
  assert.doesNotMatch(html,/bad\(\)<\/script>/);
  assert.match(html,/&lt;script&gt;bad/);
  assert.equal((await north.post(rows,proof(html))).status,303);
  const one=db.prepare('SELECT name,contact,brief_notes FROM clients c JOIN client_profiles p ON p.client=c.id WHERE c.id=1').get();
  assert.deepEqual({...one},{name:'Harbor, Inc.',contact:'Jo',brief_notes:'Phone\torders\nonly'});
  assert.match(await (await north.get('/clients/3')).text(),/&lt;script&gt;bad/);
  assert.equal(db.prepare('SELECT count(*) n FROM client_brands').get().n,3);
});

test('invalid sheets show a correctable error and never partially import',async t=>{
  const {db,north}=await setup(t);
  for (const rows of ['','Name,Notes','Contact,Notes\nA,B','Client,Notes,Notes\nA,B,C','Name,Bad header\nA,B','first\n,No name',
    'A,B,C,D','first\n"missing quote','"text"x','x'.repeat(121),'a,'+'x'.repeat(161),
    'a,,'+'x'.repeat(2001),'nul\0byte',Array.from({length:101},(_,i)=>'Row '+i).join('\n')]) {
    const res=await north.post(rows);
    assert.equal(res.status,400);
    assert.match(await res.text(),/role="alert"/);
    assert.equal((await north.post(rows,'fake')).status,400);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,0);
});

test('confirmation binds the exact preview to this session and checks expiry and concurrent additions',async t=>{
  const {db,north,south,base}=await setup(t);
  assert.equal((await fetch(base+route,{redirect:'manual'})).headers.get('location'),'/login');
  const rows='First\nSecond';
  const signature=proof(await (await north.post(rows)).text());
  assert.equal((await north.post(rows,'')).status,409);
  assert.equal((await north.post(rows,signature,'https://other.example.test')).status,403);
  assert.equal((await south.post(rows,signature)).status,409);
  assert.equal((await north.post('Third',signature)).status,409);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,0);
  db.exec("INSERT INTO clients VALUES (1,1,'First')");
  const changed=await north.post(rows,signature);
  assert.equal(changed.status,409);
  const newProof=proof(await changed.text());
  assert.ok(newProof);
  db.prepare('INSERT INTO trial_periods VALUES (1,?)').run(Date.now());
  assert.doesNotMatch(await (await north.get('/clients')).text(),/href="\/clients\/import"/);
  assert.equal((await north.get()).headers.get('location'),'/usage');
  assert.equal((await north.post(rows)).status,403);
  assert.equal((await north.post(rows,newProof)).status,403);
  assert.equal(db.prepare('SELECT count(*) n FROM clients').get().n,1);
});
