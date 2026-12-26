// Fetches pages people paste in, without letting a link reach this machine's own network.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { UserError } from './errors.js';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16]]) blocked.addSubnet(a, p, 'ipv6');

export function isPrivateAddress(ip) {
  const v = net.isIP(ip);
  if (!v) return true;
  const mapped = v === 6 && ip.toLowerCase().match(/^::ffff:(.+)$/);
  if (mapped) return net.isIPv4(mapped[1]) ? isPrivateAddress(mapped[1]) : true;
  return blocked.check(ip, v === 6 ? 'ipv6' : 'ipv4');
}
const allowPrivate = () => process.env.LARDER_ALLOW_PRIVATE_FETCH === '1'; // tests only

// Checked at connection time, so a name can't resolve safely once and privately the next time.
function safeLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!allowPrivate() && list.some((a) => isPrivateAddress(a.address))) return cb(new UserError('That link points to a private network address.'));
    return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export async function safeFetch(url, { maxBytes = 8e6, timeout = 20000, headers = {}, redirects = 6 } = {}) {
  let u;
  try { u = new URL(url); } catch { throw new UserError('That does not look like a web address.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new UserError('Only http and https links can be imported.');
  if (!allowPrivate()) {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivateAddress(host)) throw new UserError('That link points to a private network address.');
    if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) throw new UserError('That link uses an unusual port.');
  }
  const res = await new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      lookup: safeLookup, agent: false, signal: AbortSignal.timeout(timeout),
      headers: { 'user-agent': BROWSER_UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9', 'accept-encoding': 'gzip, deflate, br', ...headers },
    }, (r) => {
      if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location) { r.destroy(); return resolve({ redirect: r.headers.location }); }
      const enc = r.headers['content-encoding'];
      const body = enc === 'gzip' || enc === 'deflate' ? r.pipe(zlib.createUnzip()) : enc === 'br' ? r.pipe(zlib.createBrotliDecompress()) : r;
      const chunks = []; let size = 0;
      r.on('error', reject);
      body.on('error', reject);
      body.on('data', (c) => { size += c.length; if (size > maxBytes) { r.destroy(); reject(new UserError('That page is too large to import.')); } else chunks.push(c); });
      body.on('end', () => resolve({ status: r.statusCode, headers: r.headers, url: u.href, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
  }).catch((e) => {
    if (e instanceof UserError) throw e;
    if (e.name === 'AbortError' || e.name === 'TimeoutError') throw new UserError(`${u.hostname} took too long to answer.`, 502);
    throw new UserError(`Couldn't reach ${u.hostname}.`, 502);
  });
  if (res.redirect) {
    if (redirects <= 0) throw new UserError('That link redirects too many times.');
    return safeFetch(new URL(res.redirect, u).href, { maxBytes, timeout, headers, redirects: redirects - 1 });
  }
  return res;
}

export async function fetchPage(url, opts) {
  const r = await safeFetch(url, opts);
  if (r.status >= 400) {
    throw new UserError(r.status === 404 ? 'That page no longer exists.'
      : [401, 402, 403, 429].includes(r.status) ? `${new URL(r.url).hostname} blocked the request. Paste the text or add a screenshot instead.`
        : `${new URL(r.url).hostname} answered with an error (${r.status}).`, 502);
  }
  const charset = /charset=["']?([\w-]+)/i.exec(r.headers['content-type'] ?? '')?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(r.body.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  let html;
  try { html = new TextDecoder(charset).decode(r.body); } catch { html = r.body.toString('utf8'); }
  return { url: r.url, html };
}
