import Stripe from 'stripe';

const priceKeys = {
  subscription: 'STRIPE_PRICE_MONTHLY',
  writing: 'STRIPE_PRICE_WRITING',
  render: 'STRIPE_PRICE_RENDER'
};

function fixedPrice(price,id,kind,live) {
  const recurring = price?.recurring;
  const billing = kind==='subscription'
    ? price?.type==='recurring' && recurring?.interval==='month' &&
      recurring.interval_count===1 && recurring.usage_type==='licensed'
    : price?.type==='one_time' && !recurring;
  const amount = price?.unit_amount;
  const decimal = price?.unit_amount_decimal;
  if (!billing || price.id!==id || price.active!==true || price.livemode!==live ||
      price.currency!=='usd' || price.billing_scheme!=='per_unit' || price.transform_quantity ||
      price.custom_unit_amount || !Number.isSafeInteger(amount) || amount<=0 ||
      (decimal!=null && String(decimal).replace(/\.0+$/,'')!==String(amount))) {
    throw new Error('Check billing mode, amount, currency and interval for '+priceKeys[kind]+'.');
  }
  return {id,amount,currency:price.currency};
}

function credentials(env,clientOverride) {
  const mode = env.RADIO_STRIPE_MODE;
  if (!mode || mode==='off') return null;
  if (!['test','live'].includes(mode)) throw new Error('Set RADIO_STRIPE_MODE to off, test or live.');
  const live = mode==='live';
  const secret = env.STRIPE_SECRET_KEY;
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (!(live ? /^sk_live_\S+$/ : /^sk_test_\S+$/).test(secret))
    throw new Error('STRIPE_SECRET_KEY must match RADIO_STRIPE_MODE.');
  if (!/^whsec_\S+$/.test(webhookSecret))
    throw new Error('Provide STRIPE_WEBHOOK_SECRET for the signing endpoint.');

  const ids = Object.values(priceKeys).map(key=>env[key]);
  if (ids.some(id=>!/^price_[A-Za-z0-9_]+$/.test(id)) || new Set(ids).size!==ids.length)
    throw new Error('Provide distinct Stripe price IDs for the subscription and both credit packs.');

  const stripe = clientOverride ?? new Stripe(secret,{timeout:8000,maxNetworkRetries:1});
  return {stripe,live,webhookSecret,prices:null};
}

async function catalog({stripe,live},env) {
  const entries = await Promise.all(Object.entries(priceKeys).map(async ([kind,key]) => {
    const id = env[key];
    let price;
    try { price = await stripe.prices.retrieve(id); }
    catch {
      // Stripe error details can include a credential fragment or request data.
      throw new Error('Stripe could not verify '+key+'. Check the API key, price ID and network.');
    }
    return [kind,fixedPrice(price,id,kind,live)];
  }));
  return Object.fromEntries(entries);
}

export async function createBilling(env=process.env,clientOverride) {
  const billing = credentials(env,clientOverride);
  if (billing) billing.prices = await catalog(billing,env);
  return billing;
}

// An unavailable catalog must not take down the studio, portal or webhook.
// Start the server immediately and allow new orders after price validation.
export function startBilling(env=process.env,clientOverride,retry=setTimeout) {
  const billing = credentials(env,clientOverride);
  if (!billing) return null;
  async function load() {
    try { billing.prices = await catalog(billing,env); }
    catch (error) {
      console.error('Checkout unavailable. Retrying in one minute.',error.message);
      retry(load,60000).unref();
    }
  }
  load();
  return billing;
}
