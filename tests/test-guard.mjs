/* Link2Drive — SSRF guard unit tests.
 * Run: node tests/test-guard.mjs  (exit 0 = all pass)
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const guard = require('../api/_guard.js');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; }
  else { fail++; console.error('FAIL:', label); }
}
async function expectCode(promise, code, label) {
  try {
    await promise;
    fail++; console.error('FAIL (no throw):', label);
  } catch (e) {
    if (e.code === code) pass++;
    else { fail++; console.error('FAIL (code ' + e.code + ' ≠ ' + code + '):', label); }
  }
}

/* ------------------------- isBlockedIp ------------------------- */
const blocked = [
  '127.0.0.1', '127.255.0.9', '10.0.0.1', '10.255.255.255',
  '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255',
  '169.254.169.254', '169.254.0.1', '0.0.0.0', '0.1.2.3',
  '100.64.0.1', '100.127.255.255', '198.18.0.5', '198.19.1.1',
  '192.0.2.10', '198.51.100.7', '203.0.113.9', '224.0.0.1', '240.0.0.1',
  '255.255.255.255', '::1', '::', 'fe80::1', 'fe90::abcd', 'fc00::1', 'fd12::1',
  'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.8', 'not-an-ip', '',
];
for (const ip of blocked) ok(guard.isBlockedIp(ip) === true, 'blocked: ' + ip);

const allowed = [
  '8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '172.15.0.1',
  '100.63.0.1', '100.128.0.1', '192.169.0.1', '2606:4700:4700::1111',
  '::ffff:8.8.8.8', '2001:4860:4860::8888',
];
for (const ip of allowed) ok(guard.isBlockedIp(ip) === false, 'allowed: ' + ip);

/* --------------------------- checkUrl --------------------------- */
const publicLookup = async () => ['93.184.216.34'];
const privateLookup = async () => ['10.0.0.9'];
const mixedLookup = async () => ['93.184.216.34', '192.168.1.1'];
const failLookup = async () => { throw new Error('ENOTFOUND'); };

{
  const u = await guard.checkUrl('https://example.com/file.zip', publicLookup);
  ok(u.hostname === 'example.com', 'public https passes');
}
{
  const u = await guard.checkUrl('http://8.8.8.8/file', failLookup); // literal: no DNS needed
  ok(u.hostname === '8.8.8.8', 'public literal passes without DNS');
}
await expectCode(guard.checkUrl('http://192.168.0.5/x', publicLookup), 'BLOCKED_IP', 'private literal blocked');
await expectCode(guard.checkUrl('http://169.254.169.254/latest/meta-data', publicLookup), 'BLOCKED_IP', 'metadata IP blocked');
await expectCode(guard.checkUrl('http://127.0.0.1:8080/admin', publicLookup), 'BLOCKED_IP', 'loopback blocked');
await expectCode(guard.checkUrl('file:///etc/passwd', publicLookup), 'BAD_SCHEME', 'file: scheme blocked');
await expectCode(guard.checkUrl('ftp://example.com/x', publicLookup), 'BAD_SCHEME', 'ftp: scheme blocked');
await expectCode(guard.checkUrl('gopher://example.com/x', publicLookup), 'BAD_SCHEME', 'gopher: scheme blocked');
await expectCode(guard.checkUrl('data:text/plain;base64,AAAA', publicLookup), 'BAD_SCHEME', 'data: scheme blocked');
await expectCode(guard.checkUrl('https://evil.example.com/x', privateLookup), 'BLOCKED_IP', 'public name resolving private blocked');
await expectCode(guard.checkUrl('https://evil.example.com/x', mixedLookup), 'BLOCKED_IP', 'one private address among many blocked');
await expectCode(guard.checkUrl('https://localhost/x', publicLookup), 'BLOCKED_HOST', 'localhost blocked');
await expectCode(guard.checkUrl('https://printer.local/x', publicLookup), 'BLOCKED_HOST', '.local blocked');
await expectCode(guard.checkUrl('https://db.internal/x', publicLookup), 'BLOCKED_HOST', '.internal blocked');
await expectCode(guard.checkUrl('not a url', publicLookup), 'BAD_URL', 'garbage URL rejected');
await expectCode(guard.checkUrl('https://user:pass@example.com/x', publicLookup), 'BAD_URL', 'embedded credentials rejected');
await expectCode(guard.checkUrl('https://gone.example.com/x', failLookup), 'DNS_FAIL', 'DNS failure coded');

/* ------------------------- followRedirects ------------------------- */
function headFetchFrom(map) {
  return async (url) => map[url] || { status: 200 };
}
const A = 'https://a.example.com/start';
const B = 'https://b.example.com/mid';
const PRIV = 'http://192.168.1.10/secret';
const PRIVNAME = 'https://sneaky.example.com/x';

{
  const out = await guard.followRedirects(A, {
    lookup: publicLookup,
    headFetch: headFetchFrom({ [A]: { status: 302, location: B }, [B]: { status: 200 } }),
  });
  ok(out.url === B && out.status === 200, 'public → public redirect followed');
}
await expectCode(
  guard.followRedirects(A, {
    lookup: publicLookup,
    headFetch: headFetchFrom({ [A]: { status: 302, location: PRIV } }),
  }),
  'BLOCKED_IP', 'redirect to private literal blocked at hop 2'
);
await expectCode(
  guard.followRedirects(A, {
    lookup: async (h) => (h === 'sneaky.example.com' ? ['172.16.5.5'] : ['93.184.216.34']),
    headFetch: headFetchFrom({ [A]: { status: 301, location: PRIVNAME } }),
  }),
  'BLOCKED_IP', 'redirect to name resolving private blocked at hop 2'
);
await expectCode(
  guard.followRedirects(A, {
    lookup: publicLookup,
    headFetch: async () => ({ status: 302, location: A }),
  }),
  'TOO_MANY_REDIRECTS', 'redirect loop stopped at max hops'
);
{
  // Relative Location resolves against the current URL.
  const out = await guard.followRedirects(A, {
    lookup: publicLookup,
    headFetch: headFetchFrom({ [A]: { status: 302, location: '/final' }, 'https://a.example.com/final': { status: 200 } }),
  });
  ok(out.url === 'https://a.example.com/final', 'relative redirect resolved');
}

console.log(`test-guard: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
