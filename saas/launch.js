import { readFileSync } from 'node:fs';
import { icon } from './icons.js';
import { page, esc } from './views.js';
import { initLaunch, launchMetrics, saveRates } from './launch-metrics.js';

const css=readFileSync(new URL('./launch.css',import.meta.url),'utf8');
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const count=n=>n.toLocaleString('en-US');
const percent=(n,d)=>d?Number((100*n/d).toFixed(1))+'%':'—';
const path='/operator/launch';

function duration(ms) {
  if (ms===null) return '—';
  if (ms<60_000) return '<1 min';
  if (ms<3_600_000) return Math.floor(ms/60_000)+' min';
  if (ms<86_400_000) return Number((ms/3_600_000).toFixed(1))+' hr';
  return Number((ms/86_400_000).toFixed(1))+' days';
}

function overview({totals:t,gross}) {
  return `<section class="ls-overview" aria-label="Workspace snapshot">
    <div><span>Trial conversion</span><strong>${percent(t.converted,t.trials)}</strong>
      <small>${t.trials?`${count(t.converted)} of ${count(t.trials)} became paid`:'No trials recorded yet'}</small></div>
    <div><span>Open trials</span><strong>${count(t.active)}</strong>
      <small>${count(t.expired)} with expired access</small></div>
    <div><span>Paid now</span><strong>${count(t.paid)}</strong>
      <small>Current subscriptions</small></div>
    <div><span>Gross payments</span><strong>${money.format(gross/100)}</strong>
      <small>Recorded to date · USD</small></div>
  </section>`;
}

function requests({attention,totals:t}) {
  const items=list=>`<ul>${list.map(row=>`<li>
    <a href="${row.href}"><div><strong>${esc(row.name)} <span>#${row.id}</span></strong>
      <small>${row.issues.join(' · ')}</small></div>${icon('arrow',18)}</a></li>`).join('')}</ul>`;
  return `<section class="ls-attention">
    <div class="ls-heading"><h2>Needs attention</h2><span class="ls-count">${count(attention.length)}</span></div>
    <p>${count(t.connected)} linked to Smart 1 Suite · ${count(t.stale)} overdue for an EDISON sync</p>
    ${attention.length ? items(attention.slice(0,4))+
      (attention.length>4?`<details><summary>Show ${count(attention.length-4)} more</summary>${items(attention.slice(4))}</details>`:'')
      :`<p class="ls-clear">${icon('tick')} No workspace alerts right now.</p>`}
    <a class="ls-go" href="/admin">Manage workspaces ${icon('arrow',16)}</a>
  </section>`;
}

function production({production:p,totals:t,activated,median,withinTen,tracking}) {
  const stages=[['Saved spots',p.spots],['Recorded',p.recordings],['Approved',p.approved],['Downloaded',p.downloads]];
  return `<section class="ls-production">
    <h2>Spot delivery</h2><p>Current library · Each version counts separately</p>
    <ol>${stages.map(([label,value])=>`<li><span>${label}</span>
      <progress aria-hidden="true" max="${Math.max(1,p.spots)}" value="${value}"></progress>
      <b>${count(value)}</b></li>`).join('')}</ol>
    <small>Downloads count approved versions served through a review link since ${new Date(tracking).toISOString().slice(0,10)}.</small>
    <div class="ls-activation"><div><h3>First review link</h3>
      <p>${t.tracked?`${count(activated)} of ${count(t.tracked)} new trials created a link. ${count(withinTen)} did so within 10 minutes.`:'Timing starts with the next trial signup.'}</p></div>
      <strong>${esc(duration(median))}<small>Median time</small></strong></div>
    ${t.tracked?`<small class="ls-repeat">${count(t.repeat)} of ${count(t.tracked)} new trials saved a second spot.</small>`:''}
  </section>`;
}

// One bar per UTC day, with exact figures available in the adjacent table.
// The chart is decorative for assistive technology, avoiding duplicate values.
function chart(daily) {
  const peak=Math.max(1,...daily.map(d=>d.writing+d.render));
  const width=900/daily.length;
  const bars=daily.map(({day,writing,render},i)=>{
    const base=118-110*writing/peak;
    const height=110*render/peak;
    const x=i*width+.1*width;
    return `<g><title>${day} · ${count(writing)} writing · ${count(render)} voice</title>
      <rect x="${x}" y="${base}" width="${width*.8}" height="${118-base}" fill="#08745e"/>
      <rect x="${x}" y="${base-height}" width="${width*.8}" height="${height}" fill="#9250af"/></g>`;
  }).join('');
  return `<svg aria-hidden="true" viewBox="0 0 900 120" preserveAspectRatio="none">
    <path d="M0 8H900 M0 63H900 M0 119H900" stroke="#dce1e4" stroke-width="1"/>${bars}</svg>`;
}

function activity({days,usage:u,totals:t}) {
  const estimate=u.estimate===null?'Set rates':u.estimate>0 && u.estimate<.01?'&lt;$0.01':money.format(u.estimate);
  return `<section class="ls-usage" id="activity">
    <div class="ls-heading"><h2>AI activity</h2>
      <nav aria-label="AI activity period">${[7,30,90].map(d=>
        `<a href="${path}?days=${d}#activity"${days===d?' aria-current="true"':''}>${d} days</a>`).join('')}</nav></div>
    <p>Daily attempts through today · Includes failed requests</p>
    <div class="ls-legend"><span>Writing <b>${count(u.writing)}</b></span>
      <span>Voice <b>${count(u.render)}</b></span>
      <a href="#rates">Estimated AI cost <b>${estimate}</b> ${icon('down',15)}</a></div>
    ${u.writing+u.render?`<small class="ls-peak">Peak day · ${count(Math.max(...u.daily.map(d=>d.writing+d.render)))} attempts</small>`+chart(u.daily):'<p class="ls-clear">No AI attempts in this period.</p>'}
    <div class="ls-heading"><small>${u.daily[0].day}</small><small>${u.daily.at(-1).day} UTC</small></div>
    <details><summary>Daily totals</summary>
      <div class="ls-daily" role="region" aria-label="Daily AI attempts" tabindex="0">
      <table><thead><tr><th scope="col">Day · UTC</th><th scope="col">Writing</th><th scope="col">Voice</th></tr></thead>
      <tbody>${u.daily.slice().reverse().map(r=>`<tr><th scope="row">${r.day}</th><td>${count(r.writing)}</td><td>${count(r.render)}</td></tr>`).join('')}</tbody></table></div>
    </details>
    <small>${t.bytes>0 && t.bytes<104858?'&lt;0.1':(t.bytes/1048576).toFixed(1)} MiB of stored audio across all workspaces</small>
  </section>`;
}

function payments({sources:s}) {
  const line=(name,v)=>`<div><span>${name}</span><strong>${money.format(v/100)}</strong></div>`;
  return `<section class="ls-payments"><h2>Payment breakdown</h2><p>All recorded payments · USD</p>
    <h3>Smart 1 Suite via EDISON</h3>
    ${line('Subscriptions',s.suite.subscription)}${line('Credit packs',s.suite.credits)}
    ${s.stripe.subscription || s.stripe.credits ? `<h3>Direct Stripe · Live only</h3>
      ${line('First subscriptions',s.stripe.subscription)}${line('Credit packs',s.stripe.credits)}` : ''}
    <small>Suite includes verified renewals. Direct Stripe totals exclude renewals.
      Figures are gross, before fees or refunds.</small>
  </section>`;
}

function assumptions({days,usage:{rates}}) {
  const rate=name=>rates ? rates[name]/1_000_000 : '';
  return `<details class="ls-rates">
    <summary>Advanced options · Cost assumptions</summary>
    <p>Use average provider costs in USD per attempt, including failed requests. These rates apply to all dashboard periods. They do not affect customer prices or allowances.</p>
    <form id="rates" method="post" action="${path}/rates">
      <input type="hidden" name="days" value="${days}">
      <input type="hidden" name="version" value="${rates?.version || 0}">
      <label>Writing batch · USD<input name="writing" type="number" inputmode="decimal" required min="0" max="9999.999999" step="0.000001" value="${rate('writing')}"></label>
      <label>Voice attempt · USD<input name="render" type="number" inputmode="decimal" required min="0" max="9999.999999" step="0.000001" value="${rate('render')}"></label>
      <button>Save rates</button>
    </form>
    <small>Only metered writing and voice attempts are estimated. Excludes storage, mail and other costs.</small>
  </details>`;
}

function dashboard(station,data,saved) {
  const asOf=new Date(data.now).toISOString().slice(0,16).replace('T',' ');
  return page('Launch dashboard',`<link rel="stylesheet" href="/operator/launch.css">
    <div class="ls-dashboard">
      <a class="ls-go" href="/admin">${icon('back',16)} Studio admin</a>
      <div class="ls-heading ls-header">
        <h1>Launch dashboard</h1>
        <a class="ls-go" href="${path}?days=${data.days}">${icon('history',17)} Refresh</a>
      </div>
      <p>${count(data.totals.workspaces)} ${data.totals.workspaces===1?'workspace':'workspaces'} · As of ${asOf} UTC</p>
      ${overview(data)}
      <div class="ls-columns">${production(data)}${requests(data)}</div>
      ${saved?'<p class="notice" role="status">Cost estimates updated.</p>':''}
      <div class="ls-columns">${activity(data)}${payments(data)}</div>
      ${assumptions(data)}
      <details class="ls-notes"><summary>How these numbers are counted</summary>
        <p>Trial conversion includes every known trial with at least one verified subscription payment, even if it ended. Trials are counted from retained signup records. Manual activation and free credits never count as payment.</p>
        <p>First review timing starts at signup and includes only trials opened since tracking began. The median uses trials that created a review or collection link. A link can be created without being sent. A second spot counts when the same workspace saves two distinct commercials, excluding revisions.</p>
        <p>Public download counts include full approved audio and collection ZIP responses, once per version. Downloads by link holders do not prove a client saved a file. Studio exports, previews and partial responses are excluded.</p>
        <p>EDISON sync is overdue after 12 minutes. Use Refresh to see the latest available data.</p>
      </details>
    </div>`,station,{library:true});
}

export function registerLaunch(app,db,isOperator) {
  initLaunch(db);
  const check=(req,res,next)=>isOperator(db,req.station)?next():res.sendStatus(403);
  const period=value=>['7','90'].includes(value)?Number(value):30;
  app.get('/operator/launch.css',check,(req,res)=>res.type('css').send(css));
  app.get(path,check,(req,res)=>{
    const data=launchMetrics(db,period(req.query.days));
    res.send(dashboard(req.station,data,req.query.saved==='rates'));
  });
  app.post(path+'/rates',check,(req,res)=>{
    saveRates(db,req.body);
    res.redirect(303,path+'?days='+period(req.body.days)+'&saved=rates#activity');
  });
}
