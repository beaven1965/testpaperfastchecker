// Gives the app the teacher's paid loads. Runs on Netlify's servers.
//
// Every time the app opens (or after paying), it asks here. We check any
// payments still waiting with PayMongo; the paid ones become loads on the
// teacher's account. Because loads belong to the account, a teacher who
// signs in on a second device (phone + laptop) gets them there too.
// Each payment can only ever become ONE load.

const { getStore, connectLambda } = require('@netlify/blobs');
const { PLANS, LOAD_DAYS, MAX_DEVICES, json, signedInUser, paidSession } = require('../lib/common');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  try {
    connectLambda(event);
    const userId = await signedInUser(event);
    if (!userId) return json(401, { error: 'Please sign in again.' });

    const body = JSON.parse(event.body || '{}');
    const device = typeof body.device === 'string' && /^d-[a-z0-9]{12,40}$/.test(body.device) ? body.device : '';
    const store = getStore('tpfc-accounts');
    const acct = (await store.get(userId, { type: 'json' })) || { loads: [], pending: [], devices: [] };
    acct.loads = acct.loads || []; acct.pending = acct.pending || []; acct.devices = acct.devices || [];
    let changed = false, waiting = 0, added = 0;

    // 1. Check payments that are still waiting.
    const still = [];
    for (const p of acct.pending) {
      const res = await paidSession(p.id).catch(() => null);
      const meta = res && res.attrs && res.attrs.metadata || {};
      if (res && res.paid && meta.user_id === userId) {
        const id = 'PM-' + p.id.replace(/^cs_/, '').toUpperCase();
        if (!acct.loads.some(l => l.id === id)) {
          const plan = PLANS[p.plan] || PLANS.load, now = Date.now();
          acct.loads.push({ id, plan: p.plan, papers: plan.papers, pesos: plan.pesos, paidAt: now, exp: now + LOAD_DAYS * 864e5 });
          added++;
        }
        changed = true;
      } else if (res && res.gone) {
        changed = true;
      } else if (Date.now() - p.at > 3 * 864e5) {
        changed = true;                       // unpaid after 3 days: forget it
      } else {
        still.push(p); waiting++;
      }
    }
    acct.pending = still;

    // 2. Count this device (up to 2 per account).
    if (device && !acct.devices.includes(device)) {
      if (acct.devices.length >= MAX_DEVICES) {
        if (changed) await store.setJSON(userId, acct);
        return json(200, { loads: [], waiting, added: 0, tooManyDevices: true });
      }
      acct.devices.push(device); changed = true;
    }

    if (changed) await store.setJSON(userId, acct);
    const now = Date.now();
    const loads = acct.loads.filter(l => l.exp > now).map(l => ({ id: l.id, papers: l.papers, paidAt: l.paidAt, exp: l.exp }));
    return json(200, { loads, waiting, added });
  } catch (err) {
    return json(500, { error: err.message });
  }
};
