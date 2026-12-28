import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createCipheriv,randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from './app.js';
import { rehearsal } from './rehearsal.js';
import { digest,openDatabase,token } from './db.js';
import { radioOrigin as origin } from './edison-sso.js';

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'proof-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const key=randomBytes(32),iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  const audio=Buffer.concat([Buffer.from('ID3'),randomBytes(2200)]);
  const data=Buffer.concat([iv,cipher.update(audio),cipher.final(),cipher.getAuthTag()]);
  const item={key:key.toString('hex'),mp3:digest(audio),review:token(),script:'Juniper Coffee before noon.',
    url:'https://res.cloudinary.com/smart1snap/raw/upload/v1/smart1-radio-studio/rehearsal/fake',
    expires:Date.now()+1_000_000};
  const request=t.mock.fn(async()=>new Response(data));
  return {root,item,audio,request};
}

test('review rehearsal is isolated, persists once and supports the real approval and download routes',async t=>{
  const {root,item,audio,request}=setup(t);
  const db=openDatabase(root);
  t.after(()=>db.close());
  const first=await rehearsal({origin,root,config:JSON.stringify(item),request});
  first.close();
  const proof=await rehearsal({origin,root,request});
  t.after(proof.close);
  assert.equal(request.mock.callCount(),1);
  assert.equal(request.mock.calls[0].arguments[1].redirect,'error');
  const server=createApp({origin,db,rehearsal:proof}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal(await proof.verify(server.address().port),audio.length);
  const url=base+'/review/'+item.review;
  assert.equal((await fetch(base+'/review/'+token())).status,404);
  assert.equal((await fetch(base+'/healthz')).status,200);
  assert.ok((await (await fetch(url)).text()).includes(item.script));
  assert.equal((await fetch(url+'/audio',{headers:{range:'bytes=0-7'}})).status,206);
  assert.equal((await fetch(url+'/download')).status,403);
  const approve=site=>fetch(url,{method:'POST',redirect:'manual',headers:{origin:site},
    body:new URLSearchParams({decision:'approved',reviewer:'Radio Studio QA'})});
  assert.equal((await approve('https://wrong.example')).status,403);
  assert.equal((await approve(origin)).status,303);
  assert.equal((await approve(origin)).status,409);
  const file=await fetch(url+'/download');
  assert.equal(file.status,200);
  assert.ok(audio.equals(Buffer.from(await file.arrayBuffer())));
  for (const table of ['stations','takes','spots','approval_mail','review_signoffs'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
});

test('no rehearsal network call by default, on other sites, after expiry or to unexpected sources',async t=>{
  const {root,item,request}=setup(t);
  const run=delta=>rehearsal({origin,root,request,config:JSON.stringify({...item,...delta})});
  assert.equal(await rehearsal({origin,root,request}),undefined);
  assert.equal(await rehearsal({root,origin:'http://localhost',request,config:JSON.stringify(item)}),undefined);
  for (const delta of [{expires:Date.now()-1},{expires:Date.now()+8*86400000},{url:'https://example.org/a'},{review:'not-valid'}])
    await assert.rejects(run(delta));
  assert.equal(request.mock.callCount(),0);
  await assert.rejects(run({mp3:token()}));
  await assert.rejects(run({key:token()}));
  assert.equal(await rehearsal({origin,root,request}),undefined);
});
