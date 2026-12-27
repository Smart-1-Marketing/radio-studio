import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.js';
import { digest, openDatabase, token, transaction } from './db.js';
import { radioOrigin } from './edison-sso.js';
import { example, sample } from './quickstart-tools.js';
import { defaultWriterModel, directorPayload, providerStatus } from './director.js';

// Only markers are written to the persistent database. Commit before opening
// the studio so a crash or a second instance cannot repeat a provider call.
function claim(db,run) {
  return transaction(db,()=>{
    db.exec('CREATE TABLE IF NOT EXISTS production_checks(run TEXT PRIMARY KEY, attempted INTEGER NOT NULL)');
    return db.prepare('INSERT INTO production_checks VALUES (?,?) ON CONFLICT(run) DO NOTHING')
      .run(run,Date.now()).changes;
  });
}

// Only this original run is known (from its Render log) to have stopped
// at /director before it could call /render. Other legacy markers don't
// identify the failed step. Never assume their voice budget is unused.
function unfinishedVoice(db,run) {
  const row=db.prepare('SELECT attempted FROM production_checks WHERE run=?').get(run);
  return row?.attempted>=Date.parse('2026-12-27T01:25:42Z') &&
    row.attempted<Date.parse('2026-12-27T01:25:45Z') &&
    claim(db,run+'-stock');
}

// A separate one-time preflight. This never generates copy or audio and
// never tries another provider if a key lacks a particular read permission.
export async function checkAccess({db,origin,env=process.env,request=fetch,log=console.log}) {
  const {OPENAI_API_KEY:key,ELEVENLABS_API_KEY:voiceKey,RADIO_SAAS_VOICE_ID:voice,
    RADIO_SAAS_DIRECTOR_MODEL:model=defaultWriterModel}=env;
  if (origin!==radioOrigin || env.RADIO_SAAS_CHECK_RUN!=='juniper-1' || !key || !voiceKey ||
      !voice || !claim(db,'juniper-1-access')) return;
  async function check(label,url,options) {
    let result='unavailable';
    try {
      const response=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)});
      result=await providerStatus(response);
    } catch { /* Never log a request or response body. */ }
    log('Radio access '+label+' '+result);
  }
  const payload=directorPayload({...example,script:'',direction:'',required:'',seconds:15,wordBudget:39},model);
  const headers={Authorization:'Bearer '+key.trim(),'Content-Type':'application/json'};
  await Promise.all([
    check('model','https://api.openai.com/v1/models/'+encodeURIComponent(model),{headers}),
    check('script format','https://api.openai.com/v1/responses/input_tokens',{
      method:'POST',headers,body:JSON.stringify(payload)
    }),
    check('stock voice','https://api.elevenlabs.io/v1/voices/'+encodeURIComponent(voice),{
      headers:{'xi-api-key':voiceKey.trim()}
    })
  ]);
}

// Look for an MPEG Layer III frame after the optional ID3v2 metadata.
function mp3(bytes) {
  if (bytes.length<1024) return false;
  let offset=0;
  if (bytes.toString('latin1',0,3)==='ID3') {
    for (const n of bytes.subarray(6,10)) {
      if (n>127) return false;
      offset=offset*128+n;
    }
    offset+=10;
  }
  return offset+4<=bytes.length && (bytes.readUInt16BE(offset)&0xffe6)===0xffe2;
}

export async function checkProduction({origin,db,director,renderVoice,env=process.env,log=console.log}) {
  const run=env.RADIO_SAAS_CHECK_RUN;
  if (run!=='juniper-1' || origin!==radioOrigin || typeof director!=='function' || typeof renderVoice!=='function') return;
  // If the local connection drops, let even a pending render leave its
  // handler before closing SQLite. A late provider result is discarded.
  const {promise:closed,resolve:stop}=Promise.withResolvers();
  const guarded=provider=>(...args)=>Promise.race([closed,provider(...args)]);
  let step='claim',dir,scratch,server,app,status,bytes,fromSample=false;
  try {
    if (!claim(db,run)) {
      if (!unfinishedVoice(db,run)) return;
      fromSample=true;
    }
    step='setup';
    dir=mkdtempSync(join(tmpdir(),'radio-check-'));
    scratch=openDatabase(dir);
    const localKey=token();
    server=createServer((req,res)=>{
      if (!app || req.headers['x-local-check']!==localKey) return res.writeHead(404).end();
      app(req,res);
    }).listen(0,'127.0.0.1');
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    app=createApp({db:scratch,origin:base,director:fromSample?undefined:guarded(director),renderVoice:guarded(renderVoice)});
    scratch.exec("INSERT INTO stations VALUES(1,'Check','studio@example.test','','')");
    const session=token();
    scratch.prepare('INSERT INTO sessions VALUES (?,1,?)').run(digest(session),Date.now()+300_000);

    async function request(name,path,expected,fields) {
      step=name;
      status=undefined;
      const headers={origin:base,'x-local-check':localKey};
      if (!path.startsWith('/review/')) headers.cookie='radio_station_session='+session;
      const response=await fetch(base+path,{headers,redirect:'manual',signal:AbortSignal.timeout(90_000),
        method:fields?'POST':'GET',body:fields && new URLSearchParams(fields)});
      const data=Buffer.from(await response.arrayBuffer());
      if (response.status!==expected) {
        status=response.status;
        throw new Error();
      }
      return {data,headers:response.headers};
    }

    const brief={...example,client:'spec',target:'15',pace:'156'};
    let script;
    if (fromSample) {
      script=sample('conversational',brief.advertiser,brief.offer,brief.cta,15);
    } else {
      const drafts=await request('director','/director',200,{...brief,request_id:token()});
      script=JSON.parse(drafts.data).options.conversational;
    }
    if (!script || script.length>450) throw new Error();
    await request('save','/start',303,{...brief,request_id:token(),tone:'conversational',script});
    await request('render','/spots/1/render',303,{version:1,take:'',read:'natural'});
    const {id}=scratch.prepare('SELECT id FROM takes WHERE spot=1').get();
    const producer=await request('audio','/spots/1/audio?download=1&take='+id,200);
    if (!mp3(producer.data)) throw new Error();
    await request('share','/spots/1/share',303,{version:1,take:id});
    const studio=await request('link','/spots/1',200);
    const link=/id="review-link" readonly value="([^"]+)"/.exec(studio.data.toString())?.[1];
    const review=link?.slice(base.length);
    if (!link?.startsWith(base) || !/^\/review\/[a-f0-9]{64}$/.test(review)) throw new Error();
    await request('review',review,200);
    await request('locked',review+'/download',403);
    await request('approval',review,303,{decision:'approved'});
    const file=await request('download',review+'/download',200);
    if (!file.headers.get('content-type')?.startsWith('audio/mpeg') ||
        !/^attachment;.*\.mp3/i.test(file.headers.get('content-disposition')) ||
        !file.data.equals(producer.data)) throw new Error();
    bytes=file.data.length;
  } catch {
    // Never print provider errors, generated copy, review URLs or session data.
  } finally {
    if (server) {
      stop();
      await new Promise(resolve=>{
        server.close(resolve);
        server.closeAllConnections();
      });
    }
    try { scratch?.close(); } catch { step='cleanup'; bytes=0; }
    try { if (dir) rmSync(dir,{recursive:true,force:true}); } catch { step='cleanup'; bytes=0; }
  }
  const source=fromSample?'sample':'director';
  log(bytes ? 'Radio production check PASS '+source+' save render share approval download bytes='+bytes
    : 'Radio production check FAIL '+step+(status?' HTTP '+status:''));
}
