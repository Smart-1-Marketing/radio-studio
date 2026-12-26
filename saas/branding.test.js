import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32,deflateSync } from 'node:zlib';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { digest,openDatabase,token } from './db.js';
import { publicBrand } from './branding.js';

const prefix='data:image/png;base64,';
const settings={revision:'',name:'Harbor & Shore',slogan:'Your <station>',theme:'sky'};
function chunk(name,data) {
  const result=Buffer.alloc(data.length+12);
  result.writeUInt32BE(data.length);
  result.write(name,4);
  data.copy(result,8);
  result.writeUInt32BE(crc32(result.subarray(4,-4)),result.length-4);
  return result;
}
function png({width=1,filter=0,metadata='',size=5,tail=''}={}) {
  const data=Buffer.alloc(size,255);
  data[0]=filter;
  const header=Buffer.from('00000001000000010806000000','hex');
  header.writeUInt32BE(width);
  return prefix+Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    metadata?chunk('tEXt',Buffer.from(metadata)):Buffer.alloc(0),
    chunk('IDAT',deflateSync(data)),chunk('IEND',Buffer.alloc(0)),Buffer.from(tail)
  ]).toString('base64');
}
async function setup(t) {
  const root=mkdtempSync(path.join(tmpdir(),'studio-brand-'));
  const db=openDatabase(root);
  const origin='http://localhost:3100';
  const app=createApp({db,origin});
  db.exec(`INSERT INTO stations VALUES(1,'Lake FM','private@example.test','',''),
    (2,'Coast FM','second@example.test','',''),(3,'Beach FM','paused@example.test','','');
    INSERT INTO trial_periods(station,ends) VALUES(3,1);
    INSERT INTO members VALUES(1,1,'member@example.test','','')`);
  const cookies={};
  for (const [role,station] of Object.entries({owner:1,member:1,other:2,expired:3})) {
    const session=token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(session),station,Date.now()+60000);
    if (role==='member') db.prepare('INSERT INTO member_sessions VALUES(?,1)').run(digest(session));
    cookies[role]='radio_station_session='+session;
  }
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port;
  const get=(actor='owner')=>fetch(base+'/branding',{headers:{cookie:cookies[actor] || ''},redirect:'manual'});
  const post=(fields,actor='owner',site=origin)=>fetch(base+'/branding',{method:'POST',
    headers:{cookie:cookies[actor] || '',origin:site},redirect:'manual',body:new URLSearchParams(fields)});
  const revision=()=>db.prepare('SELECT revision FROM station_branding WHERE station=1').get()?.revision;
  return {get,post,db,revision,base,origin};
}

test('only owners can edit their station, and public identity exposes only chosen fields',async t=>{
  const {get,post,db,revision}=await setup(t);
  assert.equal(publicBrand(db,1),'');
  assert.equal((await get('anonymous')).headers.get('location'),'/login');
  assert.equal((await post(settings,'owner','https://elsewhere.example')).status,403);
  assert.equal((await get('member')).status,403);
  assert.equal((await post(settings,'member')).status,403);
  assert.equal((await post(settings,'expired')).status,403);
  const readonly=await (await get('expired')).text();
  assert.match(readonly,/<fieldset disabled>/);
  assert.doesNotMatch(readonly,/Save branding|branding-tools\.js/);
  assert.equal((await post({...settings,station:2})).status,303);
  const identity=publicBrand(db,1);
  assert.match(identity,/data-theme="sky"/);
  assert.match(identity,/Harbor &amp; Shore/);
  assert.match(identity,/Your &lt;station&gt;/);
  assert.doesNotMatch(identity,/Lake FM|<station>|private@|revision/);
  assert.ok(!identity.includes(revision()));
  assert.equal(publicBrand(db,2),'');
  assert.doesNotMatch(await (await get('other')).text(),/Harbor &amp; Shore/);
  assert.equal(db.prepare('SELECT name FROM stations WHERE id=1').get().name,'Lake FM');
});

test('private reviews and recording requests show the live branding while Snap keeps the real consent recipient',async t=>{
  const {base,origin,post,db,revision}=await setup(t);
  const review=token(),key=token();
  db.exec(`INSERT INTO spots(id,station,title,brief,script) VALUES
    (1,1,'First','Private pitch','Read'), (2,1,'Second','Private pitch','Say this')`);
  db.prepare('INSERT INTO takes(spot,id,version,mime,audio,review,expires) VALUES(1,?,1,?,?,?,?)')
    .run(token(),'audio/wav',Buffer.from('fixture'),review,Date.now()+60000);
  db.prepare('INSERT INTO snap_requests VALUES(2,?,1,?)').run(digest(key),Date.now()+60000);
  const view=()=>fetch(base+'/review/'+review);
  const invite=()=>fetch(base+'/snap/open',{method:'POST',headers:{origin},body:new URLSearchParams({key})});
  assert.equal((await post({...settings,logo:png()})).status,303);
  for (const open of [view,invite]) {
    const response=await open();
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-security-policy'),/img-src 'self' data:/);
    const html=await response.text();
    assert.ok(html.includes(publicBrand(db,1)));
    assert.ok(html.includes(png()));
    assert.doesNotMatch(html,/private@example|Private pitch|station_branding/);
    if (open===invite) assert.match(html,/give Lake FM permission/);
    else assert.doesNotMatch(html,/Lake FM/);
  }
  assert.doesNotMatch((await fetch(base+'/login')).headers.get('content-security-policy'),/img-src [^;]*data:/);
  assert.equal((await post({revision:revision(),reset:'1'})).status,303);
  for (const open of [view,invite]) assert.doesNotMatch(await (await open()).text(),/station-identity|Harbor|data:image/);
});

test('logo validation drops metadata and keep, remove, stale saves and reset preserve intended identity',async t=>{
  const {post,db,revision}=await setup(t);
  const logo=png({metadata:'Author\0private info'});
  assert.equal((await post({...settings,logo})).status,303);
  const saved=publicBrand(db,1);
  assert.ok(saved.includes(png()));
  assert.ok(!saved.includes(logo));
  const first=revision();
  assert.equal((await post({...settings,revision:first,name:'New station'})).status,303);
  assert.ok(publicBrand(db,1).includes(png()));
  assert.equal((await post({...settings,revision:first})).status,409);
  assert.equal((await post({revision:first,reset:'1'})).status,409);
  assert.equal((await post({...settings,remove:'1',revision:revision()})).status,303);
  assert.doesNotMatch(publicBrand(db,1),/data:image/);
  assert.equal((await post({revision:revision(),reset:'1'})).status,303);
  assert.equal(publicBrand(db,1),'');
});

test('rejects unsafe fields, unbounded images, bad PNG chunks and malformed uploads',async t=>{
  const {post,db}=await setup(t);
  const corrupt=Buffer.from(png().slice(prefix.length),'base64');
  corrupt[20]^=1;
  for (const fields of [
    {theme:'url(https://example.test)'},{theme:'constructor'},{name:' '},
    {name:'a'.repeat(81)},{slogan:'a'.repeat(111)},{slogan:'one\ntwo'},
    {logo:'https://example.test/pixel.png'},{logo:'data:image/svg+xml;base64,AAA'},
    {logo:prefix+'AAAA'},{logo:png({width:289})},{logo:png({size:600000})},
    {logo:png({filter:5})},{logo:png({tail:'trailing'})},
    {logo:prefix+corrupt.toString('base64')},{logo:prefix+'x'.repeat(33000)}
  ]) assert.equal((await post({...settings,...fields})).status,400);
  assert.equal(publicBrand(db,1),'');
});
