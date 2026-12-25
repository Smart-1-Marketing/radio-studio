import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync,strFromU8 } from 'fflate';
import QRCode from 'qrcode';
import { openDatabase,token,digest } from './db.js';
import { createApp } from './app.js';

const wav = Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000','hex');
const script = 'Café on Main.\nYour first cup is on us! ☕';
const title = '../../Café on Main / Spring';
const origin = 'http://localhost:3100';
const privateInfo = /Private brief|Private contact|Private pronunciation|owner@example\.test|Other workspace|owner-only/;

async function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'studio-handoff-'));
  const db = openDatabase(dir);
  const server = createApp({db,origin}).listen(0,'127.0.0.1');
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  db.exec(`INSERT INTO stations VALUES (1,'Studio & Co','owner@example.test','',''),(2,'Other workspace','other@example.test','','');
    INSERT INTO clients VALUES (1,1,'Private client');
    INSERT INTO client_profiles VALUES (1,1,'Private contact','Private brief',1);
    INSERT INTO client_brands(station,client,pronunciation) VALUES(1,1,'Private pronunciation');
    INSERT INTO spots(id,station,client,title,brief,script) VALUES(1,1,1,'Previous','Private brief','Previous script');
    INSERT INTO spots(id,station,title,brief,script) VALUES(3,2,'Other workspace','Other workspace','Other workspace');`);
  db.prepare("INSERT INTO spots(id,station,client,title,brief,script,target) VALUES(2,1,1,?,'Private brief',?,60)").run(title,script);
  db.prepare('INSERT INTO spot_versions VALUES (2,1,1,2,?,?)').run(token(),token());
  const take = token();
  db.prepare("INSERT INTO takes(spot,id,version,mime,audio) VALUES (2,?,1,'audio/wav',?)").run(take,wav);
  function session(id) {
    const key = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(key),id,Date.now()+60000);
    return 'radio_station_session='+key;
  }
  const owner=session(1),other=session(2);
  const get=(route,cookie='')=>fetch(base+route,{headers:{cookie},redirect:'manual'});
  const post=(route,data,cookie='',site=origin)=>fetch(base+route,{
    headers:{cookie,origin:site},method:'POST',body:new URLSearchParams(data),redirect:'manual'
  });
  const form = {take,version:1};
  const zip = '/spots/2/package?take='+take;
  const receipt = ()=>db.prepare('SELECT reviewer,decided FROM review_signoffs WHERE take=?').get(take);
  const share = async ()=>{
    assert.equal((await post('/spots/2/share',form,owner)).status,303);
    return '/review/'+db.prepare('SELECT review FROM takes WHERE spot=2').get().review;
  };
  const close = review=>post('/spots/2/revoke',{...form,review:review.split('/').pop()},owner);
  return {db,get,post,owner,other,form,take,zip,receipt,share,close};
}

// The inline SVG must encode the actual private link, including the Snap
// fragment. Compare the rendered dark cells to the matrix for that exact URL.
function checkQR(html,url) {
  const svg = html.match(/<details class="qr-pair">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(svg);
  assert.doesNotMatch(svg,/https?:|(?:src|href)=|<img|<script|<image/);
  const {size,data} = QRCode.create(url,{errorCorrectionLevel:'M'}).modules;
  const rendered = new Uint8Array(size*size);
  for (const [,x,y] of svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) rendered[Number(y)*size+Number(x)]=1;
  assert.deepEqual(rendered,data);
}

test('the studio generates private QR codes locally for the exact review and speaker URLs',async t=>{
  const {share,get,post,owner,other,take} = await setup(t);
  const review=await share();
  const studio=await (await get('/spots/2',owner)).text();
  checkQR(studio,origin+review);
  const invite=await (await post('/spots/1/snap',{version:1},owner)).text();
  const speaker=invite.match(/\/snap#[a-f0-9]{64}/)?.[0];
  assert.ok(speaker);
  checkQR(invite,origin+speaker);
  const page=await get(review);
  assert.equal(page.headers.get('cache-control'),'no-store');
  assert.match(page.headers.get('x-robots-tag'),/noindex/);
  const html=await page.text();
  assert.match(html,/Studio &amp; Co/);
  assert.match(html,/Version 2 · 60 sec target · WAV/);
  assert.match(html,/Add playback time/);
  assert.doesNotMatch(html,privateInfo);
  assert.doesNotMatch(html,/qr-pair|Private client|Previous script|package\?|\/spots\/|\/snap#/);
  assert.ok(!html.includes(take));
  assert.equal((await get('/spots/2',other)).status,404);
});

test('only the exact approved take can be packaged, and the ZIP contains no private workspace data',async t=>{
  const {share,get,post,zip,take,owner,other,receipt} = await setup(t);
  const review=await share();
  assert.equal((await get(zip,owner)).status,409);
  const reviewer='Avery & Leigh';
  assert.equal((await post(review,{decision:'approved',reviewer,note:'owner-only'})).status,303);
  assert.equal((await get(zip)).headers.get('location'),'/login');
  assert.equal((await get(zip,other)).status,404);
  assert.equal((await get('/spots/2/script.txt',other)).status,404);
  for (const route of ['/spots/2/package','/spots/2/package?take='+token(),zip+'&take='+take,
    '/spots/2/audio?take='+token(),'/spots/1/package?take='+take]) {
    assert.equal((await get(route,owner)).status,409,route);
  }
  const name='Cafe-on-Main-Spring-V2-60s-'+take.slice(0,8);
  const audio=await get(review+'/download');
  assert.ok(audio.headers.get('content-disposition').includes(name+'.wav'));
  const bytes=Buffer.from(await audio.arrayBuffer());
  assert.deepEqual(bytes,wav);
  const file=await get(zip,owner);
  assert.equal(file.status,200);
  assert.ok(file.headers.get('content-disposition').includes(name+'.zip'));
  assert.match(file.headers.get('content-type'),/application\/zip/);
  assert.equal(file.headers.get('cache-control'),'no-store');
  const entries=unzipSync(new Uint8Array(await file.arrayBuffer()));
  assert.deepEqual(Object.keys(entries).sort(),['Approval.txt',name+'.wav','Script.txt']);
  assert.deepEqual(Buffer.from(entries[name+'.wav']),bytes);
  assert.equal(strFromU8(entries['Script.txt']),script);
  const approval=strFromU8(entries['Approval.txt']);
  for (const item of [title,'Version 2','60 seconds',name+'.wav',reviewer,new Date(receipt().decided).toUTCString()])
    assert.ok(approval.includes(item));
  assert.doesNotMatch(approval,privateInfo);
  assert.doesNotMatch(approval,/Private client|Previous script|[a-f0-9]{64}/);
  assert.ok(!(await (await get(review)).text()).includes('Avery'));
  const txt=await get('/spots/2/script.txt',owner);
  assert.match(txt.headers.get('content-disposition'),/Cafe-on-Main-Spring-script\.txt/);
  assert.equal(await txt.text(),script);
});

test('closing an approval preserves the receipt and package, renewal cannot reopen the decision',async t=>{
  const {db,share,close,get,post,owner,other,zip,receipt,form} = await setup(t);
  const review=await share();
  assert.equal((await post('/spots/2/revoke',{...form,review:review.split('/').pop()},other)).status,404);
  const responses = await Promise.all(['Jordan','Ari'].map(reviewer=>post(review,{decision:'approved',reviewer})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[303,409]);
  const original=receipt();
  assert.equal(original.reviewer,responses[0].status===303?'Jordan':'Ari');
  assert.equal((await close(review)).status,303);
  assert.equal((await get(review+'/download')).status,404);
  assert.equal((await post(review,{decision:'approved'})).status,404);
  assert.equal((await get(zip,owner)).status,200);
  assert.match(await (await get('/spots/2',owner)).text(),/Create download link/);
  const renewed=await share();
  assert.notEqual(renewed,review);
  await close(review); // A stale editor cannot close a replacement link.
  assert.equal((await post(renewed,{decision:'changes',note:'Late note'})).status,409);
  assert.deepEqual(receipt(),original);
  assert.deepEqual(Buffer.from(await (await get(renewed+'/download')).arrayBuffer()),wav);
  assert.doesNotMatch(await (await get(renewed)).text(),/name="decision"|Ari|Jordan/);
  db.prepare('UPDATE takes SET expires=? WHERE spot=2').run(Date.now());
  assert.equal((await get(renewed+'/download')).status,404);
  db.prepare('INSERT INTO trial_periods VALUES(1,?)').run(Date.now());
  assert.equal((await get(zip,owner)).status,200);
  assert.equal((await post('/spots/2/share',form,owner)).status,403);
});

test('timestamped feedback survives closure but a fresh review removes the old request and name',async t=>{
  const {db,get,post,share,close,owner,zip,receipt} = await setup(t);
  const review=await share();
  for (const fields of [{decision:'unsure'},{decision:'changes',note:'   '},{decision:'changes',note:'x'.repeat(2001)},
    {decision:'approved',reviewer:'a\nb'},{decision:'approved',reviewer:'x'.repeat(91)},
    [['decision','approved'],['reviewer','one'],['reviewer','two']]]) {
    assert.equal((await post(review,fields)).status,400);
  }
  assert.equal((await post(review,{decision:'approved'},'','https://wrong.example.test')).status,403);
  assert.equal(receipt(),undefined);
  const note='[0:14] Please slow down on <Main>.';
  const reviewer='  <Studio guest>  ';
  const before=Date.now();
  assert.equal((await post(review,{decision:'changes',note,reviewer})).status,303);
  const record=receipt();
  assert.equal(record.reviewer,reviewer.trim());
  assert.ok(record.decided>=before && record.decided<=Date.now());
  const editor=await (await get('/spots/2',owner)).text();
  assert.ok(editor.includes(new Date(record.decided).toISOString()));
  assert.match(editor,/&lt;Studio guest&gt;/);
  assert.match(editor,/\[0:14\] Please slow down on &lt;Main&gt;/);
  assert.doesNotMatch(editor,/<Studio guest>|<Main>/);
  assert.doesNotMatch(await (await get(review)).text(),/Studio guest/);
  assert.equal((await get(zip,owner)).status,409);
  await close(review);
  assert.deepEqual(receipt(),record);
  assert.equal(db.prepare('SELECT note FROM takes WHERE spot=2').get().note,note);
  const renewed=await share();
  assert.equal(receipt(),undefined);
  assert.equal(db.prepare('SELECT decision,note FROM takes WHERE spot=2').get().note,null);
  assert.doesNotMatch(await (await get(renewed)).text(),/Studio guest|Please slow down on/);
  assert.equal((await post(renewed,{decision:'approved'})).status,303);
  assert.equal(receipt().reviewer,'');
});

test('historic MP3 approvals have a safe fallback filename and report missing signoff data honestly',async t=>{
  const {db,get,owner,take,zip} = await setup(t);
  db.exec("UPDATE spots SET title='🚗' WHERE id=2");
  const mp3=Buffer.from('synthetic audio bytes');
  db.prepare("UPDATE takes SET decision='approved',mime='audio/mpeg',audio=? WHERE spot=2").run(mp3);
  const archive=unzipSync(new Uint8Array(await (await get(zip,owner)).arrayBuffer()));
  assert.deepEqual(Buffer.from(archive['commercial-V2-60s-'+take.slice(0,8)+'.mp3']),mp3);
  const text=strFromU8(archive['Approval.txt']);
  assert.match(text,/Decision date unavailable/);
  assert.match(text,/No reviewer name supplied/);
});

test('a private email draft uses only a single saved email and the link for this review',async t=>{
  const {db,owner,get,share} = await setup(t);
  const review = await share();
  db.prepare('UPDATE client_profiles SET contact=? WHERE client=1').run('client+radio@example.test');
  const readMail = async () => {
    const editor = await (await get('/spots/2',owner)).text();
    return new URL(editor.match(/href="(mailto:[^"]+)"/)[1].replaceAll('&amp;','&'));
  };
  const mail = await readMail();
  assert.equal(mail.pathname,'client+radio@example.test');
  assert.ok(mail.searchParams.get('body').includes(origin+review));
  assert.ok(mail.searchParams.get('subject').includes(title));
  assert.doesNotMatch(mail.href,privateInfo);
  assert.doesNotMatch(await (await get(review)).text(),/mailto:|client\+radio/);
  db.prepare('UPDATE client_profiles SET contact=? WHERE client=1').run('friend@example.test?bcc=extra@example.test');
  const empty = await readMail();
  assert.equal(empty.pathname,'');
  assert.equal(empty.searchParams.has('bcc'),false);
});

test('revise with feedback brings the previous note into the editor only',async t=>{
  const {db,owner,get,post,share,other} = await setup(t);
  const review=await share();
  const note='[0:02] Slow down <please>.';
  assert.equal((await post(review,{decision:'changes',note})).status,303);
  const html = await (await get('/spots/2',owner)).text();
  const form = html.split('Revise with feedback')[0].split('<form').at(-1);
  const fields = Object.fromEntries([...form.matchAll(/name="(snapshot|request_id)" value="([a-f0-9]+)"/g)].map(m=>[m[1],m[2]]));
  const next = await post('/spots/2/versions',fields,owner);
  assert.equal(next.status,303);
  const url=next.headers.get('location');
  assert.equal((await get(url,other)).status,404);
  const draft=await (await get(url,owner)).text();
  assert.match(draft,/Client feedback on version 2/);
  assert.match(draft,/Slow down &lt;please&gt;/);
  assert.equal(await (await get(url+'/script.txt',owner)).text(),script);
  assert.equal(db.prepare('SELECT note FROM takes WHERE spot=2').get().note,note);
  assert.doesNotMatch(await (await get('/spots/1',owner)).text(),/Slow down/);
});
