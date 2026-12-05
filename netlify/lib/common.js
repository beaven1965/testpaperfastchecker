// Shared helpers for TestPaper FastChecker's server functions.
// These run on Netlify's servers, never in the teacher's browser.

const crypto = require('crypto');

// ---------------------------------------------------------------------
//  PRICES — change these lines to change what teachers pay.
//  (Also change the same numbers in app/index.html, index.html,
//   pay/index.html and terms/index.html so the pages match.)
// ---------------------------------------------------------------------
const PLANS = {
  load:   { pesos: 149, papers: 300, name: 'TestPaper FastChecker load — 300 papers' },
  reload: { pesos: 100, papers: 150, name: 'TestPaper FastChecker reload — 150 papers' }
};
const LOAD_DAYS = 60;          // a load ends after 60 days or when its papers run out, whichever comes first
const MAX_DEVICES = 2;         // one account can use its loads on up to 2 devices (phone + laptop)

// This is the PUBLIC Clerk key (safe to show). Change it when you switch
// Clerk to Production (the new key starts with pk_live_).
const CLERK_PUBLISHABLE_KEY = 'pk_test_dGFsZW50ZWQtd2VyZXdvbGYtNTg4Mi5jbGVyay5hY2NvdW50cy5kZXYk';
// ---------------------------------------------------------------------

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body)
});

// The Clerk "frontend API" address is hidden inside the publishable key.
function clerkFrontendApi() {
  const b64 = CLERK_PUBLISHABLE_KEY.replace(/^pk_(test|live)_/, '');
  return Buffer.from(b64, 'base64').toString('utf8').replace(/\$$/, '');
}

let jwksCache = { at: 0, keys: [] };
async function clerkKeys() {
  if (Date.now() - jwksCache.at < 60 * 60 * 1000 && jwksCache.keys.length) return jwksCache.keys;
  const r = await fetch('https://' + clerkFrontendApi() + '/.well-known/jwks.json');
  if (!r.ok) throw new Error('Could not reach Clerk to check the sign-in (' + r.status + ').');
  const d = await r.json();
  jwksCache = { at: Date.now(), keys: d.keys || [] };
  return jwksCache.keys;
}

const b64url = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// Checks the sign-in token the app sends (Authorization: Bearer ...).
// Returns the Clerk user id, or null if the token is missing, fake or old.
async function signedInUser(event) {
  const h = event.headers || {};
  const auth = h.authorization || h.Authorization || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(b64url(parts[0]).toString('utf8'));
    payload = JSON.parse(b64url(parts[1]).toString('utf8'));
  } catch (e) { return null; }
  if (header.alg !== 'RS256') return null;
  const jwk = (await clerkKeys()).find(k => k.kid === header.kid);
  if (!jwk) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64url(parts[2]));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < now - 10) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 10) return null;
  if (payload.iss !== 'https://' + clerkFrontendApi()) return null;
  return payload.sub || null;
}

// Optional: the teacher's email, only if CLERK_SECRET_KEY is set in Netlify.
async function userEmail(userId) {
  const key = process.env.CLERK_SECRET_KEY;
  if (!key) return '';
  try {
    const r = await fetch('https://api.clerk.com/v1/users/' + encodeURIComponent(userId), { headers: { Authorization: 'Bearer ' + key } });
    if (!r.ok) return '';
    const u = await r.json();
    const p = (u.email_addresses || []).find(e => e.id === u.primary_email_address_id) || (u.email_addresses || [])[0];
    return p ? p.email_address : '';
  } catch (e) { return ''; }
}

function paymongoAuth() {
  const k = process.env.PAYMONGO_SECRET_KEY;
  if (!k) throw new Error('The PayMongo key is not set in Netlify yet (PAYMONGO_SECRET_KEY).');
  return 'Basic ' + Buffer.from(k + ':').toString('base64');
}

// Asks PayMongo whether a checkout was paid. Returns the session data, or null if not paid yet.
async function paidSession(sessionId) {
  const r = await fetch('https://api.paymongo.com/v2/checkout_sessions/' + encodeURIComponent(sessionId), {
    headers: { Authorization: paymongoAuth() }
  });
  if (r.status === 404) return { gone: true };
  if (!r.ok) throw new Error('Could not check the payment with PayMongo (' + r.status + ').');
  const d = await r.json();
  const a = d && d.data && d.data.attributes;
  if (!a) return null;
  const pi = a.payment_intent && a.payment_intent.attributes && a.payment_intent.attributes.status;
  const paid = pi === 'succeeded' || (Array.isArray(a.payments) && a.payments.some(p => p.attributes && p.attributes.status === 'paid'));
  return paid ? { paid: true, attrs: a } : { paid: false, attrs: a };
}

module.exports = { PLANS, LOAD_DAYS, MAX_DEVICES, json, signedInUser, userEmail, paymongoAuth, paidSession };
