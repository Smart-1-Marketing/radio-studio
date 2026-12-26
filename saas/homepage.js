import { Resolver } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Parser } from 'htmlparser2';
import { rateLimit } from 'express-rate-limit';
import { isExpired } from './plans.js';

const maxBytes=1024*1024;
const ignored=new Set(['script','style','noscript','form','button','iframe','svg','nav','template','canvas','object','audio','video']);
const blocks=new Set(['address','article','br','div','footer','h1','h2','h3','h4','h5','h6','header','hr','li','main','p','section','td','title','tr']);
const unavailable=()=>new Error('Homepage unavailable');

export function websiteHost(input) {
  if (typeof input!=='string' || input.length>512 || /[\\\u0000-\u001f\u007f]/.test(input)) return;
  const raw=input.trim();
  if (!raw || raw.startsWith('/') || /^[a-z]+:(?!\/\/)/i.test(raw)) return;
  try {
    const url=new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw);
    const host=url.hostname;
    if (url.username || url.password || url.port || isIP(host) || host.length>253 ||
        !/\.[a-z]{2,63}$/.test(host) || !host.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
        /\.(?:test|local|example|invalid|localhost|lan|home|internal|onion|arpa)$/.test(host)) return;
    return host;
  } catch { return; }
}

// Return only whole blocks of text. Never run page scripts, fetch embeds,
// retain raw HTML, or copy fragments of a truncated offer into a brief.
export function homepageText(html) {
  const lines=new Set();
  let length=0,hidden=0,depth=0,block='',full=false;
  function flush() {
    const line=block.replace(/\s+/gu,' ').trim();
    block='';
    if (!line || lines.has(line) || full) return;
    if (line.length>2400) return;
    if (length+line.length+1>12000) { full=true; return; }
    lines.add(line);
    length+=line.length+1;
  }
  const parser=new Parser({
    onopentag(name,attrs) {
      if (++depth>256) throw unavailable();
      if (hidden || ignored.has(name) || Object.hasOwn(attrs,'hidden') || attrs['aria-hidden']==='true') {
        hidden++;
        return;
      }
      if (blocks.has(name)) flush();
      if (name==='meta' && (attrs.name==='description' || attrs.property==='og:description') && attrs.content) {
        flush(); block=attrs.content; flush();
      }
    },
    ontext(text) { if (!hidden && !full) block+=text; },
    onclosetag(name) {
      depth--;
      if (hidden) hidden--;
      else if (blocks.has(name)) flush();
    }
  },{decodeEntities:true});
  parser.end(html);
  flush();
  return [...lines].join('\n');
}

async function resolve(host) {
  const resolver=new Resolver({timeout:1800,tries:1});
  return resolver.resolve4(host+'.');
}

// Connect directly to the checked public address. TLS verifies the business
// hostname, which is also the only outgoing Host header. No second DNS lookup,
// cookies, bearer tokens, path, query, nonstandard ports or automatic redirects.
export function downloadHomepage(host,address,signal,request=get) {
  return new Promise((ok,fail)=>{
    const req=request({
      hostname:address,port:443,path:'/',servername:host,agent:false,signal,
      headers:{Host:host,Accept:'text/html','Accept-Encoding':'identity','User-Agent':'RadioStudio/1.0 (business homepage import)'}
    },res=>{
      const reject=()=>{ fail(unavailable()); res.destroy(); };
      res.on('error',fail);
      res.on('aborted',()=>fail(unavailable()));
      if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
        ok({redirect:res.headers.location});
        res.destroy();
        return;
      }
      if (res.statusCode!==200 || !/^text\/html(?:;|$)/i.test(res.headers['content-type']||'') ||
          Number(res.headers['content-length'])>maxBytes || !['identity',undefined].includes(res.headers['content-encoding'])) return reject();
      let total=0;
      const parts=[];
      res.on('data',data=>{
        total+=data.length;
        if (total>maxBytes) return reject();
        parts.push(data);
      });
      res.on('end',()=>ok({html:Buffer.concat(parts).toString('utf8')}));
    });
    req.on('error',fail);
  });
}

export async function readPublicHomepage(hostname,{lookup=resolve,download=downloadHomepage}={}) {
  let host=websiteHost(hostname);
  if (!host || host!==hostname) throw unavailable();
  const signal=AbortSignal.timeout(8500);
  for (let i=0;i<2;i++) {
    const addresses=await lookup(host);
    if (!addresses.length || addresses.some(a=>isIP(a)!==4 || ipaddr.parse(a).range()!=='unicast')) throw unavailable();
    signal.throwIfAborted();
    const page=await download(host,addresses[0],signal);
    if (page.redirect) {
      const dest=new URL(page.redirect,'https://'+host+'/');
      const alias=host.startsWith('www.')?host.slice(4):'www.'+host;
      if (dest.protocol!=='https:' || dest.pathname!=='/' || dest.search || dest.hash ||
          websiteHost(dest.href)!==alias || i) throw unavailable();
      host=alias;
      continue;
    }
    return {text:homepageText(page.html),url:'https://'+host+'/'};
  }
  throw unavailable();
}

export function registerHomepage(app,{db,readHomepage=readPublicHomepage,sessionStation}) {
  const limit=rateLimit({windowMs:60000,limit:10,keyGenerator:req=>String(req.station.id),
    message:{error:'Try again in one minute or paste text instead.'},standardHeaders:'draft-7',legacyHeaders:false});
  app.post('/research/site',limit,async(req,res,next)=>{
    const host=websiteHost(req.body?.website);
    if (!host) return res.status(400).json({error:'Enter a public business website, such as example.com.'});
    let page;
    try { page=await readHomepage(host); }
    catch { return res.status(502).json({error:'We couldn’t read that public homepage. Try Paste text instead.'}); }
    try {
      if (sessionStation(req.sessionHash)?.id!==req.station.id || isExpired(db,req.station.id))
        return res.status(403).json({error:'Please check your workspace access.'});
      res.json({text:page.text,url:page.url});
    } catch (e) { next(e); }
  });
}
