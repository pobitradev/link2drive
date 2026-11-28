'use strict';
/*
 * Link2Drive — SSRF guard + filename parsing (v1.0).
 *
 * Every URL the server is asked to fetch passes through here FIRST
 * (security checklist: SSRF is the headline risk of a "paste a link and
 * the server downloads it" tool).
 *
 * Rules enforced:
 *   - Scheme must be http: or https: — file:, ftp:, gopher:, data: etc.
 *     are rejected before anything else happens.
 *   - The hostname must not be "localhost", a *.local name, or a literal
 *     IP in a private / loopback / link-local / reserved range. The
 *     cloud metadata address 169.254.169.254 is inside the link-local
 *     range and is blocked by the same check (named here explicitly
 *     because it is the #1 target).
 *   - Non-literal hostnames are resolved through DNS and EVERY resolved
 *     address must be public — a public name that resolves to a private
 *     address is blocked.
 *   - Redirects are followed manually (max 5) and the FULL guard runs
 *     again on every hop, so a public URL cannot bounce the fetcher
 *     into an internal address.
 *
 * Known residual risk (accepted for v1, standard practice): DNS
 * rebinding between the check and the fetch (TOCTOU). The window is
 * one request and the target is a single-user tool.
 *
 * Nothing in this file logs a full URL — callers log hostnames only,
 * because query strings routinely carry signed download tokens.
 */

const dns = require('dns').promises;

/* ------------------------------------------------------------------ */
/* IP range checks                                                     */
/* ------------------------------------------------------------------ */

/** Parse a dotted IPv4 string to a 32-bit number, or null. */
function parseIpv4(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function ipv4In(ipNum, base, prefixBits) {
  const mask = prefixBits === 0 ? 0 : (0xffffffff << (32 - prefixBits)) >>> 0;
  return (ipNum & mask) === (parseIpv4(base) & mask);
}

/** True when an IPv4 number is NOT safe to fetch (private/reserved/etc). */
function isBlockedIpv4(ip) {
  const n = typeof ip === 'number' ? ip : parseIpv4(ip);
  if (n === null) return true; // unparseable = blocked
  return (
    ipv4In(n, '0.0.0.0', 8) ||        // "this" network / unspecified
    ipv4In(n, '10.0.0.0', 8) ||       // private
    ipv4In(n, '100.64.0.0', 10) ||    // CGNAT shared space
    ipv4In(n, '127.0.0.0', 8) ||      // loopback
    ipv4In(n, '169.254.0.0', 16) ||   // link-local — includes 169.254.169.254 (cloud metadata)
    ipv4In(n, '172.16.0.0', 12) ||    // private
    ipv4In(n, '192.0.0.0', 24) ||     // IETF protocol assignments
    ipv4In(n, '192.0.2.0', 24) ||     // TEST-NET-1 (documentation)
    ipv4In(n, '192.88.99.0', 24) ||   // 6to4 relay (deprecated)
    ipv4In(n, '192.168.0.0', 16) ||   // private
    ipv4In(n, '198.18.0.0', 15) ||    // benchmarking
    ipv4In(n, '198.51.100.0', 24) ||  // TEST-NET-2
    ipv4In(n, '203.0.113.0', 24) ||   // TEST-NET-3
    ipv4In(n, '224.0.0.0', 4) ||      // multicast
    ipv4In(n, '240.0.0.0', 4)         // reserved (incl. 255.255.255.255)
  );
}

/** True when an IP literal (v4 or v6) is NOT safe to fetch. */
function isBlockedIp(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!s) return true;
  if (s.includes(':')) {
    // IPv6. Handle the IPv4-mapped form ::ffff:a.b.c.d by checking the v4 tail.
    const mapped = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIpv4(mapped[1]);
    if (s === '::1' || s === '::') return true;               // loopback / unspecified
    if (/^fe[89ab]/.test(s)) return true;                     // fe80::/10 link-local
    if (/^f[cd]/.test(s)) return true;                        // fc00::/7 unique-local
    if (/^ff/.test(s)) return true;                           // ff00::/8 multicast
    if (s.startsWith('2001:db8')) return true;                // documentation
    return false; // other global IPv6
  }
  return isBlockedIpv4(s);
}

/** True when the string looks like an IP literal (v4, or v6 in brackets/plain). */
function isIpLiteral(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '');
  return parseIpv4(h) !== null || h.includes(':');
}

/* ------------------------------------------------------------------ */
/* URL validation                                                      */
/* ------------------------------------------------------------------ */

const BLOCKED_HOSTNAMES = new Set(['localhost']);

function guardError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * Validate ONE url (no redirect following).
 * `lookup` is injectable for tests: async (hostname) => [ip, ...].
 * Returns the parsed URL on success; throws a coded Error otherwise.
 */
async function checkUrl(rawUrl, lookup) {
  let u;
  try {
    u = new URL(String(rawUrl || ''));
  } catch (e) {
    throw guardError('BAD_URL', 'That link is not a valid URL.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw guardError('BAD_SCHEME', 'Only http:// and https:// links are allowed.');
  }
  if (u.username || u.password) {
    throw guardError('BAD_URL', 'Links with a built-in username/password are not allowed.');
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw guardError('BAD_URL', 'That link has no host name.');
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw guardError('BLOCKED_HOST', 'That host is not allowed.');
  }
  if (isIpLiteral(host)) {
    if (isBlockedIp(host)) {
      throw guardError('BLOCKED_IP', 'That link points to a private or internal address, which is not allowed.');
    }
    return u;
  }
  const doLookup = lookup || (async (h) => {
    const rows = await dns.lookup(h, { all: true, verbatim: true });
    return rows.map((r) => r.address);
  });
  let addresses;
  try {
    addresses = await doLookup(host);
  } catch (e) {
    throw guardError('DNS_FAIL', 'Could not resolve that host name.');
  }
  if (!addresses || !addresses.length) {
    throw guardError('DNS_FAIL', 'Could not resolve that host name.');
  }
  for (const addr of addresses) {
    if (isBlockedIp(addr)) {
      throw guardError('BLOCKED_IP', 'That link resolves to a private or internal address, which is not allowed.');
    }
  }
  return u;
}

const MAX_REDIRECTS = 5;

/**
 * Follow redirects manually, running the full guard on every hop.
 * `headFetch(url)` is injectable: async (url) => { status, location } —
 * it must NOT follow redirects itself. In production the transfer module
 * passes a fetch-based implementation that reuses the final response.
 * Returns { url } — the final URL after redirects (status < 300), or
 * throws a coded Error.
 */
async function followRedirects(rawUrl, opts) {
  const { lookup, headFetch } = opts || {};
  let current = String(rawUrl || '');
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = await checkUrl(current, lookup);
    const resp = await headFetch(u.toString());
    const status = resp && resp.status;
    if (status >= 300 && status < 400 && resp.location) {
      if (hop === MAX_REDIRECTS) break;
      current = new URL(resp.location, u).toString();
      continue;
    }
    return { url: u.toString(), status };
  }
  throw guardError('TOO_MANY_REDIRECTS', 'That link redirects too many times.');
}

/* ------------------------------------------------------------------ */
/* Filename parsing                                                    */
/* ------------------------------------------------------------------ */

/** Strip anything that would make a filename unsafe or absurd. */
function sanitizeFilename(name) {
  let s = String(name || '');
  s = s.replace(/[\u0000-\u001f\u007f]/g, '');       // control chars
  s = s.replace(/[\\/:*?"<>|]/g, '_');               // path/hostile chars
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '');                          // leading dots (dotfiles)
  if (s.length > 180) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : '';
    s = s.slice(0, 180 - ext.length) + ext;
  }
  return s;
}

/**
 * Best filename for a download: Content-Disposition first
 * (filename*= UTF-8 wins over filename=), then the URL path basename,
 * then a generic fallback. Always sanitized.
 */
function filenameFrom(urlStr, contentDisposition) {
  const cd = String(contentDisposition || '');
  let name = '';
  const star = cd.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
  if (star) {
    try { name = decodeURIComponent(star[1].replace(/^"|"$/g, '')); } catch (e) { name = ''; }
  }
  if (!name) {
    const plain = cd.match(/filename\s*=\s*"([^"]+)"/) || cd.match(/filename\s*=\s*([^;]+)/);
    if (plain) name = plain[1].trim();
  }
  if (!name && urlStr) {
    try {
      const u = new URL(urlStr);
      const base = u.pathname.split('/').filter(Boolean).pop() || '';
      try { name = decodeURIComponent(base); } catch (e) { name = base; }
    } catch (e) { /* fall through */ }
  }
  name = sanitizeFilename(name);
  return name || 'download.bin';
}

module.exports = {
  parseIpv4,
  isBlockedIp,
  isBlockedIpv4,
  isIpLiteral,
  checkUrl,
  followRedirects,
  sanitizeFilename,
  filenameFrom,
  MAX_REDIRECTS,
};
