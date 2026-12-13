import { esc, page } from './views.js';
import { dailyLimit, packSize } from './plans.js';

const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const date = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const deadline = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'UTC',timeZoneName:'short'});
const packs = {writing:'script batches',render:'voice attempts'};
const states = {open:'Open',pending:'Processing',paid:'Paid',expired:'Expired',failed:'Failed'};

function returnNotice(returned) {
  const message = returned==='success' ? 'Stripe must confirm payment before your access or balance updates.'
    : returned==='cancel' ? 'You left checkout. You can resume an open checkout below.'
    : returned==='refreshed' ? 'Payment status checked with Stripe.'
    : returned==='portal' ? 'Changes from Stripe may take a moment to appear.' : '';
  return message ? `<p class="notice" role="status">${message}</p>` : '';
}

function checkout(model,kind,label) {
  const session = model.history.find(item => item.kind===kind && ['open','pending'].includes(item.state));
  if (session?.state==='pending') return '<p role="status">Payment processing</p>';
  const price = money.format((session?.amount ?? model.prices[kind].amount)/100);
  const monthly = kind==='subscription';
  const offer = monthly?'Monthly subscription':packSize+' '+packs[kind];
  const resume = session ? ` aria-label="Resume checkout · ${offer} · ${price}"` : '';
  return `<form class="billing-offer" method="post" action="/billing/checkout">
    <p><strong>${price}</strong> ${monthly?'per month':'one time'}</p>
    <button name="kind" value="${kind}"${resume}>${session?'Resume checkout':label}</button>
    ${monthly?'<small>Payment starts today. Renews monthly until canceled.</small>':''}
  </form>`;
}

function planSummary(station,{trialEnds,subscription:sub}) {
  const trial = !station.expired && trialEnds!==null && trialEnds>Date.now();
  if (sub?.status==='processing') return ['Renewal processing','Check payment status again shortly.'];
  if (sub?.status==='active' && sub.periodEnd>Date.now()) {
    const action = sub.cancelAtEnd?'Ends':'Renews';
    return ['Monthly subscription',sub.periodEnd ? action+' on '+deadline.format(sub.periodEnd)+'.' : 'Subscription active.'];
  }
  if (sub && !['canceled','incomplete_expired'].includes(sub.status)) {
    const action = sub.status==='paused' ? 'Subscription paused' : 'Payment needs attention';
    return [action,'Review your subscription and payment details.'+(trial?' Trial access ends '+deadline.format(trialEnds)+'.':'')];
  }
  if (trial) return ['15-day trial',(sub?.status==='canceled'?'Subscription canceled. ':'')+'Trial access ends '+deadline.format(trialEnds)+'.'];
  if (station.expired) return [sub?'Subscription ended':'Trial ended','You can still view commercials and download recordings.'];
  return ['Active workspace','Your team has ongoing access.'];
}

function plan(station,model) {
  const [title,summary] = planSummary(station,model);
  const pending = model.pending.includes('activate');
  const subscribe = model.prices && model.canSubscribe && !pending;
  return `<section class="plan-info billing-plan">
    <div><p class="overline">Workspace plan</p><h2>${title}</h2><p>${summary}</p>
      ${pending?'<p role="status">Your access request is awaiting approval.</p>':''}
      ${subscribe?'<p>Keep creating with your current daily allowance.</p>':''}
      ${!model.enabled?'<p>Online payments are unavailable. <a href="/usage">View access and requests</a></p>':''}
    </div>
    ${subscribe ? checkout(model,'subscription','Subscribe with Stripe') : ''}
    ${model.enabled && model.canManage ? `<form class="billing-portal" method="post" action="/billing/portal">
      <button>Manage billing</button><small>Payment methods and invoices in Stripe</small>
    </form>` : ''}
  </section>`;
}

function pack(station,model,kind) {
  const {used,extra} = model.usage[kind];
  const available = Math.max(0,dailyLimit-used);
  const action = model.pending.includes(kind) ? '<p role="status">Request pending approval</p>'
    : station.expired ? '<small>Available after reactivation.</small>'
    : !model[kind] ? '<small>AI provider is not connected.</small>'
    : model.prices ? checkout(model,kind,'Buy '+packSize+' '+packs[kind])
    : model.enabled ? '<small>Waiting for Stripe prices.</small>' : '<a href="/usage">Request extras in Usage</a>';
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
        <small>${date.format(item.created)} UTC</small></div>
      <span>${money.format(item.amount/100)}</span>
      <span class="state ${item.state==='paid'?'state-approved':''}">${states[item.state]}</span>
    </li>`).join('')}
  </ul></section>`;
}

export function billingPage(station,model) {
  return page('Billing',`<div class="billing">
    <div class="billing-head"><p>${esc(station.name)}</p><a href="/usage">View usage</a></div>
    ${model.enabled && !model.live ? '<p class="trial-ended"><strong>Stripe test mode</strong> · Use test cards only. No real charges.</p>' : ''}
    ${model.enabled && !model.prices ? '<p class="trial-ended" role="status">Checkout is temporarily unavailable. Try again in a minute.</p>' : ''}
    ${returnNotice(model.returned)}
    ${plan(station,model)}
    ${model.enabled && model.canManage ? '<form method="post" action="/billing/refresh"><button class="link">Check payment status</button></form>' : ''}
    <section><h2>Extra credits</h2>
      <p>Your team uses the daily allowance first. Extra credits carry over until used.</p>
      <div class="usage-grid">${pack(station,model,'writing')}${pack(station,model,'render')}</div>
    </section>
    ${history(model.history)}
  </div>`,station);
}
