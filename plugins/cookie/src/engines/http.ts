import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { AccessError } from '../runtime/policy.js';

const MAX_BYTES = 2 * 1024 * 1024;
const RESPONSE_HEADERS = ['content-type', 'location', 'content-security-policy'] as const;

export function isPublicAddress(address: string): boolean {
  if (!isIP(address) || address.includes('%')) return false;
  const ip = ipaddr.parse(address);
  if (ip.range() !== 'unicast') return false;
  // Keep only currently allocated IPv6 global unicast space, even for unknown ranges.
  return ip instanceof ipaddr.IPv4 || ip.match(ipaddr.IPv6.parse('2000::'), 3);
}

// This is the socket's actual lookup. No second resolution can change the destination.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true }, (error, addresses) => {
    const first = addresses?.[0];
    if (error || !first || addresses.some(({ address }) => !isPublicAddress(address))) {
      return callback(new AccessError('DNS_OR_DESTINATION_DENIED'), '');
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

type Response = { status: number; headers: Record<string, string>; body: Buffer };

/** Anonymous GET only. The caller authorizes each hop, including any redirects. */
export async function fetchOnce(
  url: URL, signal: AbortSignal, charge?: (bytes: number) => void,
): Promise<Response> {
  const target = new URL(url.href);
  const host = target.hostname.replace(/^\[|\]$/g, '');
  // Node skips lookup for IP literals, including URL-normalized decimal IPv4.
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password
    || (isIP(host) && !isPublicAddress(host)) || /(^|\.)(localhost|local|internal)\.?$/i.test(host)) {
    throw new AccessError('DESTINATION_DENIED');
  }
  if (signal.aborted) throw new Error('HTTP request aborted');
  const client = target.protocol === 'https:' ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const fail = (error?: Error) => reject(error instanceof AccessError
      ? error : new Error(signal.aborted ? 'HTTP request aborted' : 'HTTP request failed'));
    function receive(res: http.IncomingMessage) {
      res.on('error', fail);
      const encoding = res.headers['content-encoding']?.toLowerCase();
      const transfer = res.headers['transfer-encoding']?.toLowerCase();
      if ((encoding !== undefined && encoding !== 'identity')
        || (transfer !== undefined && transfer !== 'chunked')) {
        reject(new Error('Unsupported HTTP encoding'));
        res.destroy();
        return;
      }
      const headers: Record<string, string> = {};
      for (const key of RESPONSE_HEADERS) {
        const value = res.headers[key];
        if (typeof value === 'string') headers[key] = value;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      function tooLarge() {
        reject(new Error('HTTP response exceeds 2 MiB'));
        res.destroy();
      }
      if (Number(res.headers['content-length']) > MAX_BYTES) return tooLarge();
      res.on('data', (chunk: Buffer) => {
        try {
          charge?.(chunk.length);
        } catch (error) {
          reject(error);
          res.destroy();
          return;
        }
        size += chunk.length;
        if (size > MAX_BYTES) return tooLarge();
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (!res.complete || !res.statusCode) return fail(new Error('Incomplete response'));
        resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks, size) });
      });
    }
    try {
      const request = client.get(target, {
        agent: false,
        lookup: publicLookup,
        signal,
        headers: { 'accept-encoding': 'identity' },
      }, receive);
      request.on('error', fail);
      request.maxHeadersCount = 0; // Retain CSP after many small fields. Byte limit still applies.
    } catch {
      fail();
    }
  });
}
