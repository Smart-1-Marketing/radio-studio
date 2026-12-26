import { digest, transaction, token } from './db.js';
import { isExpired, reserveUsage } from './plans.js';
import { createEdition } from './revisions.js';
import { timing, sample, shorter, lengths, framing } from './quickstart-tools.js';
import { directions } from './direction.js';
import { esc, page } from './views.js';
import { icon } from './icons.js';

const seasonNames={spring:'Spring',summer:'Summer',fall:'Fall',winter:'Winter',holiday:'Holiday'};
const hex=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
function fail(status,message) { throw Object.assign(new Error(message),{status}); }

function source(db,station,id) {
  return db.prepare(`SELECT s.*,coalesce(c.name,CASE WHEN q.spot IS NOT NULL AND s.version=1 AND instr(s.brief,char(10))>1
      THEN substr(s.brief,1,instr(s.brief,char(10))-1) END) AS name,b.disclaimer,b.tone AS preferred,d.tone,d.voice,d.bed
    FROM spots s LEFT JOIN clients c ON c.id=s.client AND c.station=s.station
    LEFT JOIN client_brands b ON b.client=c.id AND b.station=c.station
    LEFT JOIN quickstart_requests q ON q.spot=s.id AND q.station=s.station
    LEFT JOIN spot_directions d ON d.spot=s.id
    WHERE s.station=? AND s.id=?`).get(station,id);
}

function options(body) {
  const {season='',offer='',action='',style='',mode='studio',request_id:id,snapshot}=body||{};
  const slots=Array.isArray(body?.length)?body.length:[body?.length];
  if (!hex(id) || !hex(snapshot) || !['studio','ai'].includes(mode) ||
      typeof season!=='string' || (season && !Object.hasOwn(seasonNames,season)) ||
      typeof style!=='string' || (style && !Object.hasOwn(directions,style)) ||
      typeof offer!=='string' || offer.length>1500 || typeof action!=='string' || action.length>500 ||
      /[\0]/.test(offer+action) || slots.length>3 || new Set(slots).size!==slots.length ||
      slots.some(t=>!['15','30','60'].includes(t))) fail(400,'Choose a length and check the campaign options.');
  return {id,snapshot,mode,season,offer:offer.trim(),action:action.trim(),style,slots:slots.map(Number).sort((a,b)=>a-b)};
}

const complete=line=>/[.!?…]$/.test(line)?line:line+'.';
const terms=(copy,required)=>required && !copy.includes(required)?copy.trim()+'\n'+required:copy.trim();
const sentenceParts=text=>[...new Intl.Segmenter('en',{granularity:'sentence'}).segment(text)].map(p=>p.segment.trim()).filter(Boolean);

// Keep specific claims and their qualifiers together. A long offer that cannot
// safely fit gets a timing warning instead of silently losing its conditions.
function tighten(script,target,name,disclaimer) {
  const parts=sentenceParts(script);
  if (parts.length<2) return script;
  const required=(line,i)=>i===parts.length-1 ||
    (name && line.toLowerCase().includes(name.toLowerCase())) ||
    /\d|[%$@]|\b(?:only|valid|must|limited|while|subject|restrictions|terms|minimum|purchase|available|qualify|eligible|per|required|fees|tax|apply|not|cannot|no|with|before|after|expires?|one per|except|excludes?|offer|sale|save|free|call|visit|book|order|contact|text|through|until|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(line);
  const keep=parts.map(required);
  const join=()=>parts.filter((_,i)=>keep[i]).join(' ');
  for (let i=0;i<parts.length-1;i++) {
    if (keep[i]) continue;
    keep[i]=true;
    if (timing(terms(join(),disclaimer),target,156).over) keep[i]=false;
  }
  return join();
}

function creative(s,config) {
  const {season,offer,action,style}=config;
  const tone=style||s.tone||(Object.hasOwn(directions,s.preferred)?s.preferred:'conversational');
  const name=s.name || '';
  const required=s.disclaimer || '';
  const prefix=season?({spring:'Here’s a fresh idea for spring.',summer:'Make it a summer to remember.',
    fall:'Put this on your fall calendar.',winter:'Here’s a little winter inspiration.',holiday:'Add this to your holiday list.'})[season]:'';
  // A new promotion replaces the original material entirely. Do not bring
  // back an old end date, price or call to action from a previous commercial.
  const call=action;
  const original=offer || s.script;
  const changed=Boolean(season||offer||action||style);
  return {tone,name,required,prefix,call,original,changed,
    brief:[offer?name:s.brief,prefix,offer,call].filter(Boolean).join('\n')};
}

export function campaignDraft(s,config,target) {
  const {tone,name,required,prefix,call,original,changed}=creative(s,config);
  const slot=timing(original,target,156);
  if (!changed && target===s.target) return terms(original,required);
  if (config.offer && name) {
    const args=[tone,name,[prefix,original].filter(Boolean).join(' '),call,target,0,required];
    return shorter(sample(...args),156,...args);
  }
  const copy=required?original.replace(required,'').trim():original;
  const {first,story,turn}=framing(tone,original,0);
  const fill=target>s.target || changed || slot.seconds<target*.6;
  const addName=name && !copy.toLowerCase().includes(name.toLowerCase()) ? complete(name) : '';
  const main=target<s.target && slot.over?tighten(copy,target,name,required):copy;
  const outro=fill && target===60 && name && 'Once again, that’s '+complete(name);
  const parts=[prefix,fill && !prefix && first,fill && target===60 && story,addName,
    main && complete(main),fill && target===60 && turn,outro,call && complete(call)];
  for (const i of [1,2,5]) if (parts[i] && copy.includes(parts[i])) parts[i]='';
  const assemble=()=>terms(parts.filter(Boolean).join(' '),required);
  let script=assemble();
  for (const index of [6,5,2,1]) {
    if (!timing(script,target,156).over) break;
    parts[index]='';
    script=assemble();
  }
  return script;
}

export function campaignPanel(db,spot,expired,ai) {
  const rows=db.prepare(`SELECT id,name FROM campaigns WHERE station=? AND source=?
    UNION SELECT c.id,c.name FROM campaigns c JOIN campaign_items i ON i.campaign=c.id
    WHERE c.station=? AND i.spot=? ORDER BY id DESC`).all(spot.station,spot.id,spot.station,spot.id);
  if ((!spot.script || expired) && !rows.length) return '';
  const data=source(db,spot.station,spot.id);
  const links=rows.map(r=>`<a class="cp-link" href="/campaigns/${r.id}">${icon('folder',16)} ${esc(r.name)} ${icon('arrow',15)}</a>`).join('');
  const form=!spot.script || expired?'':`<form action="/spots/${spot.id}/campaign" method="post">
    <input type="hidden" name="request_id" value="${token()}">
    <input type="hidden" name="snapshot" value="${digest(JSON.stringify(data))}">
    <p>Make editable 15, 30 and 60-second scripts. Your original stays intact.</p>
    <details><summary>Advanced options</summary>
      <fieldset><legend>Lengths</legend>${lengths.map(n=>`<label><input type="checkbox" name="length" checked value="${n}">${n}s</label>`).join('')}</fieldset>
      <label>New offer <span>Optional</span><textarea name="offer" maxlength="1500" rows="3" placeholder="Replace this promotion with a new one"></textarea></label>
      <small>Include dates and terms for the new offer. It replaces the original script.</small>
      <label>Season<select name="season"><option value="">Any time</option>${Object.entries(seasonNames).map(([v,n])=>`<option value="${v}">${n}</option>`).join('')}</select></label>
      <label>Style<select name="style"><option value="">Keep direction</option>${Object.entries(directions).map(([v,d])=>`<option value="${v}">${d.label}</option>`).join('')}</select></label>
      <label>Extra closing line <span>Optional</span><input name="action" maxlength="500" placeholder="Visit us this weekend"></label>
      ${ai?`<label class="cp-check"><input name="mode" type="checkbox" value="ai"> Adapt with AI</label>
        <small>Uses one writing batch. Sends the script or new offer and selected brand details to OpenAI.</small>`:''}
    </details>
    <button class="button light">${icon('plus',17)} Create campaign</button>
    <small role="status" hidden>Save your script or finish recording first.</small>
  </form>`;
  return `<section id="campaign"><h2>${icon('levels')} Campaigns</h2>${links}${form}</section>`;
}

function show(db,station,campaign) {
  const rows=db.prepare(`SELECT s.id,s.title,s.target,s.script,s.client,t.decision,t.id AS take,
    t.review,t.expires,o.archived,i.slot FROM campaign_items i JOIN spots s ON s.id=i.spot AND s.station=?
    LEFT JOIN take_status t ON t.spot=s.id AND t.version=s.version LEFT JOIN spot_organization o ON o.spot=s.id
    WHERE i.campaign=? AND i.spot=(SELECT MAX(z.spot) FROM campaign_items z WHERE z.campaign=i.campaign AND z.slot=i.slot)
    ORDER BY i.slot`).all(station.id,campaign.id);
  const usable=rows.filter(r=>r.take && !r.archived && r.client && r.decision!=='changes');
  const ready=usable.length && usable.every(r=>r.client===usable[0].client) && !station.expired;
  const share=ready?`<form class="cp-share" method="post" action="/approvals">
    <input type="hidden" name="client" value="${usable[0].client}">
    ${usable.map(r=>`<input type="hidden" name="take" value="${esc(r.take)}">`).join('')}
    <button>Create a review link for ${usable.length} recording${usable.length===1?'':'s'} ${icon('arrow')}</button>
    <small>Includes ${usable.map(r=>r.target+'s').join(', ')}. You choose when to share the link.</small></form>`:'';
  const cards=rows.map(r=>{
    const read=timing(r.script,r.target,156);
    const gap=r.target-Math.ceil(read.seconds);
    const note=read.over?read.fit:gap>=5?'Room for '+gap+'s':read.words+' words';
    const state=r.archived?'Archived':r.decision==='approved'?'Approved':r.decision==='changes'?'Changes requested':
      r.expires>Date.now()?'In review':r.take?'Recorded':'Draft';
    return `<article>
      <div class="cp-top"><h2>${r.target}<span> sec</span></h2><strong>${state}</strong></div>
      <div class="cp-meter${read.over?' over':''}"><progress max="${r.target}" value="${Math.min(r.target,read.seconds)}"></progress>
      <small>~${Math.ceil(read.seconds)}s read · ${note}</small></div>
      <p class="copy">${esc(r.script || 'No words saved yet.')}</p>
      ${r.take?`<audio controls preload="none" aria-label="Listen to ${r.target} second take" src="/spots/${r.id}/audio?take=${encodeURIComponent(r.take)}"></audio>`:''}
      <a href="/spots/${r.id}" class="button">${station.expired?'View spot':r.take?'Open recording':'Edit and record'} ${icon('arrow',16)}</a>
    </article>`;
  }).join('');
  return page(campaign.name,`<div class="cp-page">
    <a class="bread" href="/spots/${campaign.source}">${icon('back')} Original spot</a>
    <p class="eyebrow">Campaign · ${rows.filter(r=>r.take).length} of ${rows.length} recorded</p>
    <h1>${esc(campaign.name)}</h1>
    <p>Check offers and legal wording before recording. Read times are estimates at a natural pace.</p>
    <div class="cp-grid">${cards}</div>${share}
    </div>`,station,{library:true});
}

function ensureCurrent(db,station,spot,config) {
  const s=source(db,station,spot);
  if (!s?.script || config.snapshot!==digest(JSON.stringify(s)))
    fail(409,'This commercial or its brand details changed. Reopen it before making a campaign.');
  if (isExpired(db,station)) fail(403,'Refresh your plan before making another campaign.');
  return s;
}

function saveSet(db,s,config,fingerprint,written) {
  const {name,tone,required,brief}=creative(s,config);
  const title=config.offer?[name,config.offer.replace(/\s+/g,' ').slice(0,54)].filter(Boolean).join(' · '):s.title;
  const label=[config.season && seasonNames[config.season],title].filter(Boolean).join(' · ').slice(0,125);
  const campaign=db.prepare('INSERT INTO campaigns(station,source,name,request_id,fingerprint) VALUES(?,?,?,?,?)')
    .run(s.station,s.id,label,config.id,fingerprint).lastInsertRowid;
  for (const target of config.slots) {
    let script;
    if (config.mode==='ai') {
      const result=written?.[target];
      if (typeof result!=='string' || !result.trim() || /\0/.test(result))
        fail(502,'The writer did not finish every script. No drafts were saved. Try the built-in drafts.');
      script=terms(result,required);
    } else script=campaignDraft(s,config,target);
    if (!script || script.length>8000 || brief.length>4000)
      fail(400,'This copy is too long. Shorten it and try again. No drafts were saved.');
    const id=createEdition(db,s,{title:label+' · '+target+'s',brief,script,target},digest(config.id+':'+target),fingerprint);
    // Starting a new set from an existing variation leaves its old set intact.
    db.prepare('INSERT OR REPLACE INTO campaign_items(campaign,spot,slot) VALUES(?,?,?)').run(campaign,id,target);
    db.prepare('INSERT OR REPLACE INTO spot_directions(spot,tone,voice,bed) VALUES(?,?,?,?)')
      .run(id,tone,s.voice || 'natural',s.bed || directions[tone].bed);
  }
  return campaign;
}

export function registerCampaigns(app,{db,writer,sessionStation}) {
  db.exec(`CREATE TABLE IF NOT EXISTS campaigns(
    id INTEGER PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id),
    source INTEGER NOT NULL REFERENCES spots(id), name TEXT NOT NULL, request_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL, UNIQUE(station,request_id));
    CREATE INDEX IF NOT EXISTS campaigns_source ON campaigns(station,source);
    CREATE TABLE IF NOT EXISTS campaign_items(
      campaign INTEGER NOT NULL REFERENCES campaigns(id), spot INTEGER PRIMARY KEY REFERENCES spots(id),
      slot INTEGER NOT NULL CHECK(slot IN (15,30,60)));
    CREATE INDEX IF NOT EXISTS campaign_slots ON campaign_items(campaign,slot,spot);
    CREATE TRIGGER IF NOT EXISTS campaign_editions AFTER INSERT ON spot_versions BEGIN
      INSERT OR IGNORE INTO campaign_items(campaign,spot,slot)
        SELECT campaign,NEW.spot,slot FROM campaign_items WHERE spot=NEW.source;
      INSERT OR IGNORE INTO spot_directions(spot,tone,voice,bed)
        SELECT NEW.spot,tone,voice,bed FROM spot_directions WHERE spot=NEW.source;
    END;`);
  app.get('/campaigns/:campaign',(req,res)=>{
    const set=/^[1-9]\d*$/.test(req.params.campaign) &&
      db.prepare('SELECT * FROM campaigns WHERE station=? AND id=?').get(req.station.id,req.params.campaign);
    if (!set) return res.sendStatus(404);
    res.send(show(db,req.station,set));
  });
  app.post('/spots/:id/campaign',async(req,res,next)=>{
    try {
      const station=req.station.id, spot=req.spot.id;
      const config=options(req.body);
      const fingerprint=digest(JSON.stringify(config));
      const previous=()=>{
        const row=db.prepare('SELECT id,source,fingerprint FROM campaigns WHERE station=? AND request_id=?').get(station,config.id);
        if (row && (row.source!==spot || row.fingerprint!==fingerprint))
          fail(409,'This form already saved a different campaign. Reopen the commercial.');
        return row?.id;
      };
      const existing=previous();
      if (existing) return res.redirect(303,'/campaigns/'+existing);
      let written;
      if (config.mode==='ai') {
        if (!writer) fail(503,'AI writing is unavailable. Try the built-in drafts.');
        const info=transaction(db,()=>{
          const s=ensureCurrent(db,station,spot,config);
          const now=Date.now();
          db.prepare('DELETE FROM director_requests WHERE started<?').run(now-86400000);
          if (!db.prepare('INSERT INTO director_requests VALUES(?,?,?) ON CONFLICT DO NOTHING').run(station,config.id,now).changes)
            fail(409,'This writing batch already started. Reopen the commercial to check saved campaigns.');
          reserveUsage(db,station,'writing',now);
          const {tone,name,required,call,original}=creative(s,config);
          return {advertiser:name,copy:original,closing:call,required,tone,season:config.season,
            lengths:config.slots.map(seconds=>({seconds,maxWords:Math.floor(seconds*2.5)}))};
        });
        try { written=await writer(info); }
        catch { fail(502,'The writer is unavailable. No drafts were saved. Try the built-in drafts.'); }
      }
      const id=transaction(db,()=>{
        if (sessionStation(req.sessionHash)?.id!==station) fail(403,'Sign in again before saving your drafts.');
        return previous() || saveSet(db,ensureCurrent(db,station,spot,config),config,fingerprint,written);
      });
      res.redirect(303,'/campaigns/'+id);
    } catch (err) { next(err); }
  });
}
