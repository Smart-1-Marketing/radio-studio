import test from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { createBilling, startBilling } from './stripe-config.js';

const config = {
  RADIO_STRIPE_MODE:'test',
  STRIPE_SECRET_KEY:'sk_test_example',
  STRIPE_WEBHOOK_SECRET:'whsec_example',
  STRIPE_PRICE_MONTHLY:'price_monthly',
  STRIPE_PRICE_WRITING:'price_copy',
  STRIPE_PRICE_RENDER:'price_voice'
};
const amounts = {price_monthly:4250,price_copy:300,price_voice:575};
function client(livemode=false,overrides={}) {
  return {prices:{async retrieve(id) {
    const monthly = id===config.STRIPE_PRICE_MONTHLY;
    return {
      active:true,livemode,id,currency:'usd',billing_scheme:'per_unit',
      unit_amount:amounts[id],unit_amount_decimal:Stripe.Decimal.from(String(amounts[id])),
      type:monthly?'recurring':'one_time',
      recurring:monthly?{interval:'month',interval_count:1,usage_type:'licensed'}:null,
      ...overrides[id]
    };
  }}};
}

test('billing requires explicit opt-in and matching credentials before contacting Stripe',async () => {
  let calls = 0;
  const unused = {prices:{retrieve(){ calls++; }}};
  for (const mode of [undefined,'','off']) {
    assert.equal(await createBilling({...config,RADIO_STRIPE_MODE:mode},unused),null);
  }
  for (const invalid of [
    {RADIO_STRIPE_MODE:'true'},{RADIO_STRIPE_MODE:'live'},{STRIPE_SECRET_KEY:'sk_live_example'},
    {STRIPE_SECRET_KEY:''},{STRIPE_WEBHOOK_SECRET:undefined},{STRIPE_WEBHOOK_SECRET:'bad'},
    {STRIPE_PRICE_RENDER:''},{STRIPE_PRICE_WRITING:'prod_wrong'},
    {STRIPE_PRICE_MONTHLY:config.STRIPE_PRICE_RENDER}
  ]) await assert.rejects(createBilling({...config,...invalid},unused),/STRIPE|Stripe/);
  assert.equal(calls,0);
});

test('test and live catalogs use retrieved USD amounts in cents',async () => {
  for (const live of [false,true]) {
    const stripe = client(live);
    const env = live ? {...config,RADIO_STRIPE_MODE:'live',STRIPE_SECRET_KEY:'sk_live_example'} : config;
    const result = await createBilling(env,stripe);
    assert.equal(result.stripe,stripe);
    assert.equal(result.live,live);
    assert.equal(result.webhookSecret,config.STRIPE_WEBHOOK_SECRET);
    assert.deepEqual(result.prices,{
      subscription:{id:'price_monthly',amount:4250,currency:'usd'},
      writing:{id:'price_copy',amount:300,currency:'usd'},
      render:{id:'price_voice',amount:575,currency:'usd'}
    });
  }
});

test('the subscription is monthly and licensed, and credit packs require fixed one-time prices',async () => {
  const monthly = {interval:'month',interval_count:1,usage_type:'licensed'};
  for (const fields of [
    {type:'one_time'}, {recurring:null}, {recurring:{...monthly,interval:'year'}},
    {recurring:{...monthly,interval_count:2}}, {recurring:{...monthly,usage_type:'metered'}}
  ]) {
    await assert.rejects(createBilling(config,client(false,{price_monthly:fields})),/STRIPE_PRICE_MONTHLY/);
  }
  for (const fields of [
    {id:'price_other'}, {currency:'eur'}, {active:false}, {livemode:true},
    {recurring:monthly,type:'recurring'}, {billing_scheme:'tiered'}, {transform_quantity:{divide_by:2}},
    {custom_unit_amount:{minimum:1}}, {unit_amount:0}, {unit_amount:-1}, {unit_amount:null},
    {unit_amount_decimal:'300.005'}, {unit_amount:1.2}
  ]) {
    await assert.rejects(createBilling(config,client(false,{price_copy:fields})),/STRIPE_PRICE_WRITING/);
  }
});

test('provider failures expose only a configuration hint',async () => {
  const stripe = client();
  stripe.prices.retrieve = async () => { throw new Error('Invalid key '+config.STRIPE_SECRET_KEY); };
  await assert.rejects(createBilling(config,stripe),error => {
    assert.match(error.message,/could not verify STRIPE_PRICE_/);
    assert.ok(!error.stack.includes(config.STRIPE_SECRET_KEY));
    return true;
  });
});

test('studio startup keeps existing customer services available through a price outage',async t => {
  const errors = t.mock.method(console,'error',()=>{});
  let reload;
  const mock = client();
  const original = mock.prices.retrieve;
  mock.prices.retrieve = async () => { throw new Error('temporary outage'); };
  const billing = startBilling(config,mock,fn=>{ reload=fn; return {unref(){}}; });
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(billing.prices,null);
  assert.equal(errors.mock.callCount(),1);
  assert.equal(billing.stripe,mock);
  assert.equal(billing.webhookSecret,config.STRIPE_WEBHOOK_SECRET);
  mock.prices.retrieve=original;
  await reload();
  assert.equal(billing.prices.subscription.amount,4250);
});
