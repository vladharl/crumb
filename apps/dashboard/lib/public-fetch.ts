import "server-only";
import net from "node:net";
import { lookup as lookupCb } from "node:dns";
import { lookup } from "node:dns/promises";
import { Agent } from "undici";
import { isCloud } from "./tier";

// Requests to an address a customer typed in (a webhook, their site, their
// forum, their identity provider). On Cloud such an address must not reach our
// own network: cloud metadata (169.254.169.254), localhost, private ranges.
// Self-host is single-tenant (the admin owns the box and may target their own
// services), so the guard is Cloud-only.

const blocked = new net.BlockList();
for (const [range, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) blocked.addSubnet(range, bits, "ipv4");
for (const [range, bits] of [
  // Unspecified and loopback, unique-local, link-local, site-local, multicast.
  ["::", 127], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
  // Addresses that carry an IPv4 one inside: NAT64, Teredo, 6to4.
  ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2001::", 32], ["2002::", 16],
] as const) blocked.addSubnet(range, bits, "ipv6");

/** An address on a private, local or reserved network. An IPv4 one written as IPv6 counts as itself. */
export function ipIsPrivate(ip: string): boolean {
  const family = net.isIP(ip);
  return family === 0 || blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** Whether Crumb may call `url`: http(s), and on Cloud a host with public addresses only. */
export async function isDeliverableUrl(url: string): Promise<boolean> {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    host = u.hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (!isCloud()) return true; // self-host owns its network
  if (net.isIP(host)) return !ipIsPrivate(host);
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.length > 0 && addrs.every(a => !ipIsPrivate(a.address));
  } catch {
    return false;
  }
}

// A name can answer with a public address for the check above and a private
// one a moment later, so the address is checked again as the connection opens.
const checkedLookup: net.LookupFunction = (host, options, done) => {
  lookupCb(host, { ...options, all: true }, (err, found) => {
    if (err) return done(err, "", 0);
    const list = found as unknown as Array<{ address: string; family: number }>;
    if (list.length === 0 || list.some(a => ipIsPrivate(a.address))) return done(new Error("blocked_address"), "", 0);
    if (options.all) return (done as unknown as (e: null, a: typeof list) => void)(null, list);
    done(null, list[0]!.address, list[0]!.family);
  });
};
let agent: Agent | undefined;

/**
 * fetch() for such an address. Throws when it may not be called. Never follows
 * a redirect: the check covers this address, not where a 30x points.
 */
export async function publicFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  if (!(await isDeliverableUrl(String(url)))) throw new Error("blocked_address");
  const safe: RequestInit & { dispatcher?: Agent } = { ...init, redirect: "manual" };
  if (isCloud()) safe.dispatcher = agent ??= new Agent({ connect: { lookup: checkedLookup } });
  return fetch(url, safe);
}

/** The body as text, stopping at `max` bytes. */
export async function readTextUpTo(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value.subarray(0, max - size));
    size += value.length;
  }
  void reader.cancel().catch(() => {});
  return Buffer.concat(parts).toString("utf8");
}
