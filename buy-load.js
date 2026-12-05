// Starts a payment. Runs on Netlify's servers.
//
// The app sends: which plan (load or reload), plus the teacher's sign-in token.
// We create a PayMongo checkout page (GCash and QR Ph — Maya and other bank
// apps can scan the QR) and remember it under the teacher's account, so the
// load can be added later on any device, even if the payment tab was closed.
//
// Cards: turned off until PayMongo approves them. To turn cards on, add the
// Netlify environment variable PAYMONGO_CARD with the value on.

const { getStore, connectLambda } = require('@netlify/blobs');
const { PLANS, json, signedInUser, userEmail, paymongoAuth } = require('../lib/common');

const clean = (s, re) => (typeof s === 'string' && re.test(s) ? s : '');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  try {
    connectLambda(event);
    const userId = await signedInUser(event);
    if (!userId) return json(401, { error: 'Please sign in again, then try buying.' });

    const body = JSON.parse(event.body || '{}');
    const planKey = body.plan === 'reload' ? 'reload' : 'load';
    const plan = PLANS[planKey];
    const invite = clean(body.invite, /^[2-9A-HJKMNP-Z]{6}$/);
    const ref = clean(body.ref, /^[2-9A-HJKMNP-Z]{6}$/);
    const device = clean(body.device, /^d-[a-z0-9]{12,40}$/);
    const email = await userEmail(userId);

    const methods = ['gcash', 'qrph'];
    if (process.env.PAYMONGO_CARD === 'on') methods.unshift('card');
    const origin = 'https://' + (event.headers['x-forwarded-host'] || event.headers.host);

    const attributes = {
      line_items: [{ name: plan.name, amount: plan.pesos * 100, currency: 'PHP', quantity: 1 }],
      payment_method_types: methods,
      success_url: origin + '/app/?paid=1',
      cancel_url: origin + '/app/?paid=0',
      description: plan.name + (ref ? ' · invited by ' + ref : '') + (invite ? ' · buyer invite code ' + invite : ''),
      send_email_receipt: true,
      metadata: { app: 'testpaperfastchecker', plan: planKey, user_id: userId, invite, ref, device }
    };
    if (email) attributes.billing = { email };

    const r = await fetch('https://api.paymongo.com/v2/checkout_sessions', {
      method: 'POST',
      headers: { Authorization: paymongoAuth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { attributes } })
    });
    if (!r.ok) return json(502, { error: 'Could not open the payment page (' + r.status + '). Please try again.', detail: await r.text() });
    const d = await r.json();
    const url = d && d.data && d.data.attributes && d.data.attributes.checkout_url;
    if (!url) return json(502, { error: 'PayMongo did not send a payment page.' });

    // Remember this payment under the teacher's account.
    const store = getStore('tpfc-accounts');
    const acct = (await store.get(userId, { type: 'json' })) || { loads: [], pending: [], devices: [] };
    acct.pending = (acct.pending || []).filter(p => Date.now() - p.at < 3 * 864e5);
    acct.pending.push({ id: d.data.id, plan: planKey, at: Date.now() });
    if (email) acct.email = email;
    if (invite) acct.invite = invite;
    if (ref && !acct.ref) acct.ref = ref;
    await store.setJSON(userId, acct);

    return json(200, { checkout_url: url, session_id: d.data.id });
  } catch (err) {
    return json(500, { error: err.message });
  }
};
