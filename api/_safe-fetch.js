/* ============================================================
   _safe-fetch.js — downloads a public HTML page for /api/link-preview
   ------------------------------------------------------------
   The URL comes from the user, so this module blocks SSRF: only
   http/https on default ports, only public IP addresses (checked at
   connect time, which also defeats DNS rebinding), every redirect is
   re-validated, and size and time are capped.
   ============================================================ */
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 4;
const MAX_HTML_BYTES = 512 * 1024;
const TOTAL_TIMEOUT_MS = 6000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = 'Mozilla/5.0 (compatible; MoswadaLinkPreview/1.0)';

const BLOCKED_IPV4 = buildBlockList('ipv4', [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]);
/* IPv6 is allow-listed (global unicast only), minus its special-purpose ranges. */
const GLOBAL_IPV6 = buildBlockList('ipv6', [['2000::', 3]]);
const BLOCKED_IPV6 = buildBlockList('ipv6', [['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]);

/** @param {'ipv4'|'ipv6'} family @param {[string, number][]} subnets @returns {net.BlockList} */
function buildBlockList(family, subnets) {
  const list = new net.BlockList();
  subnets.forEach(([address, prefix]) => list.addSubnet(address, prefix, family));
  return list;
}

/** @param {string} address @returns {boolean} True only for a publicly routable IP. */
function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) return !BLOCKED_IPV4.check(address, 'ipv4');
  if (version === 6) return GLOBAL_IPV6.check(address, 'ipv6') && !BLOCKED_IPV6.check(address, 'ipv6');
  return false;
}

/**
 * Validates a user-supplied URL.
 * @param {unknown} rawUrl
 * @returns {URL|null} null when the URL must not be fetched.
 * @example parsePublicUrl('https://example.com/a') // URL
 */
function parsePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_URL_LENGTH || !URL.canParse(rawUrl)) return null;
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isPublicAddress(host) ? url : null;
  return host.includes('.') ? url : null;
}

/** DNS lookup that refuses to hand a private address to the socket. */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || !addresses.every((entry) => isPublicAddress(entry.address))) {
      return callback(new Error('blocked_address'));
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/** @param {URL} url @param {AbortSignal} signal @returns {Promise<http.IncomingMessage>} */
function requestOnce(url, signal) {
  const transport = url.protocol === 'https:' ? https : http;
  const headers = { 'User-Agent': USER_AGENT, Accept: 'text/html', 'Accept-Language': 'ar,en;q=0.8', 'Accept-Encoding': 'gzip, br' };
  return new Promise((resolve, reject) => {
    const request = transport.request(url, { headers, signal, lookup: publicLookup, agent: false }, resolve);
    request.on('error', reject);
    request.end();
  });
}

/** @param {http.IncomingMessage} response @returns {NodeJS.ReadableStream} Decompressed body. */
function decodedStream(response) {
  const decoders = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress };
  const createDecoder = decoders[response.headers['content-encoding']];
  if (!createDecoder) return response;
  const decoder = createDecoder();
  response.on('error', (error) => decoder.destroy(error));
  return response.pipe(decoder);
}

/** Reads at most MAX_HTML_BYTES (the metadata lives at the top of the page). */
async function readCapped(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_HTML_BYTES) break;
  }
  return Buffer.concat(chunks).subarray(0, MAX_HTML_BYTES);
}

/** Decodes the page using its declared charset (many Arabic sites use windows-1256). */
function decodeHtml(body, contentType) {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.toString('latin1', 0, 4096))?.[1];
  try {
    return new TextDecoder(fromHeader || fromMeta || 'utf-8').decode(body);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error; // RangeError = unknown charset label
    return new TextDecoder('utf-8').decode(body);
  }
}

/**
 * Downloads a public HTML page, following validated redirects.
 * @param {URL} startUrl  Result of parsePublicUrl().
 * @returns {Promise<{html: string, finalUrl: URL}>} Rejects on any blocked or failed step.
 * @example const { html } = await fetchPublicHtml(parsePublicUrl('https://example.com'));
 */
async function fetchPublicHtml(startUrl) {
  const signal = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await requestOnce(url, signal);
    if (REDIRECT_STATUSES.has(response.statusCode)) {
      response.destroy();
      url = parsePublicUrl(new URL(response.headers.location || '', url).href);
      if (!url) throw new Error('blocked_redirect');
      continue;
    }
    const contentType = response.headers['content-type'] || '';
    if (response.statusCode !== 200 || !/text\/html|application\/xhtml/i.test(contentType)) {
      response.destroy();
      throw new Error(`unusable_response_${response.statusCode}`);
    }
    const body = await readCapped(decodedStream(response));
    response.destroy();
    return { html: decodeHtml(body, contentType), finalUrl: url };
  }
  throw new Error('too_many_redirects');
}

module.exports = { isPublicAddress, parsePublicUrl, fetchPublicHtml };
