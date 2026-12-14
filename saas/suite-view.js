import { esc, page } from './views.js';
import { dailyLimit, packSize } from './plans.js';
import { isPaid } from './billing-store.js';

const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const date = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'UTC',timeZoneName:'short'});
const packs = {writing:'script batches',render:'voice attempts'};
const states = {pending:'Pending',paid:'Paid',expired:'Expired'};

function checkout(model,kind) {
  const pending = model.history.find(item => item.kind===kind && item.state==='pending');
  const offer = model.offers.find(item => item.kind===kind);
  const now = Date.now();
  if (pending && (pending.created+60000>now || pending.until<=now+5*60000 ||
      pending.revision!==offer?.revision || pending.amount!==offer?.amount))
    return `<div role="status"><strong>Confirmation pending</strong>
      <small>${money.format(pending.amount/100)} · If you paid, wait for Smart 1 Suite to confirm. Please avoid paying twice.
      ${kind==='subscription'?'An abandoned subscription checkout may take up to an hour to clear.':''}</small></div>`;
  if (!offer) return '<small>Checkout is currently unavailable.</small>';
  const monthly = kind==='subscription';
  const label = monthly?'Subscribe with Smart 1 Suite':'Buy '+packSize+' '+packs[kind];
  return `<form class="billing-offer" method="post" action="/billing/suite/checkout">
    <input type="hidden" name="revision" value="${esc(offer.revision)}">
    <input type="hidden" name="amount" value="${esc(offer.amount)}">
    <p><strong>${money.format(offer.amount/100)}</strong> ${monthly?'per month':'one time'}</p>
    ${pending?'<p role="status">Resume only if you left checkout before paying. Already paid? Wait for confirmation to avoid a second charge.</p>':''}
    <button name="kind" value="${kind}">${pending?'Resume checkout':label}</button>
    ${monthly?'<small>Billing starts at checkout and renews monthly until canceled.</small>':''}
  </form>`;
}

function plan(station,model) {
  const {subscription:sub,trialEnds,canSubscribe} = model;
  let title = 'Active workspace';
  let summary = 'Your team has ongoing access.';
  if (isPaid(sub)) {
    title = 'Monthly subscription';
    summary = (sub.cancelAtEnd?'Ends':'Renews')+' on '+date.format(sub.periodEnd)+'.';
  } else if (sub && !canSubscribe) {
    title = sub.status==='paused' ? 'Subscription paused' : 'Payment needs attention';
    summary = 'Check your subscription with Smart 1 Suite.';
    if (trialEnds && !station.expired) summary += ' Trial access ends '+date.format(trialEnds)+'.';
  } else if (station.expired) {
    title = sub?'Subscription ended':'Trial ended';
    summary = 'Subscribe to resume editing and recording.';
  } else if (trialEnds) {
    title = '15-day trial';
    summary = 'Trial access ends '+date.format(trialEnds)+'. No automatic charge.';
  }
  return `<section class="plan-info billing-plan">
    <div><p class="overline">Smart 1 Suite</p><h2>${title}</h2><p>${summary}</p>
      <small>Use <strong>${esc(model.linkedEmail)}</strong> at checkout so we can match payments to this workspace.</small>
    </div>
    ${canSubscribe?checkout(model,'subscription'):''}
  </section>`;
}

function pack(station,model,kind) {
  const {used,extra} = model.usage[kind];
  const available = Math.max(0,dailyLimit-used);
  const action = station.expired ? '<small>Available after reactivation.</small>'
    : !model[kind] ? '<small>AI provider is not connected.</small>' : checkout(model,kind);
  return `<article class="usage-panel">
    <h3>AI ${packs[kind]}</h3>
    <p class="usage-number">${esc(extra)} <span>extra left</span></p>
    <p>${available} of ${dailyLimit} left today</p>
    ${action}
  </article>`;
}

function history(items) {
  if (!items.length) return '';
  return `<section><h2>Recent checkouts</h2><ul class="record-list">
    ${items.map(item => `<li class="billing-order">
      <div><strong>${item.kind==='subscription'?'Monthly subscription':packSize+' '+packs[item.kind]}</strong>
        <small>${date.format(item.created)}</small></div>
      <span>${money.format(item.amount/100)}</span>
      <span class="state ${item.state==='paid'?'state-approved':item.state==='pending'?'state-review':''}">${states[item.state]}</span>
    </li>`).join('')}
  </ul></section>`;
}

export function suitePage(station,model) {
  const delayed = !model.syncedAt || Date.now()-model.syncedAt>12*60000;
  return page('Billing',`<div class="billing">
    <div class="billing-head"><p>${esc(station.name)}</p><a href="/usage">View usage</a></div>
    ${plan(station,model)}
    <div class="suite-sync">
      <div><strong>EDISON connected</strong>
        <small>${model.syncedAt?'Last sync · '+date.format(model.syncedAt):'Waiting for the first sync'}</small>
        <small>EDISON checks for payments about every five minutes.</small>
      </div><a href="/billing">Reload status</a>
    </div>
    ${delayed?'<p class="trial-ended" role="status">Payment updates are delayed. Checkout is paused until EDISON syncs. If you already paid, wait for confirmation before trying again.</p>':''}
    <section><h2>Extra credits</h2>
      <p>Your team uses the daily allowance first. Extra credits carry over until used.</p>
      <div class="usage-grid">${pack(station,model,'writing')}${pack(station,model,'render')}</div>
    </section>
    ${history(model.history)}
  </div>`,station);
}
