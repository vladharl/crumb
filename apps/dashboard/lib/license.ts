import "server-only";
import { createPublicKey, verify } from "node:crypto";

// Self-hosted Enterprise license. Crumb signs a key with its Ed25519 private
// key (scripts/license.mjs, run by Crumb, never shipped); a self-hoster sets
// it as CRUMB_LICENSE_KEY. This file only checks the signature, with the
// public key below, so a self-hoster can't mint their own.
//
// Key format: crumb1.<base64url JSON payload>.<base64url signature over
// "crumb1.<payload>">. Payload: { sub: customer, features: ["sso", "scim"],
// exp: "YYYY-MM-DD" }. A key keeps working for GRACE_DAYS after exp, so a
// late renewal doesn't lock a team out.

// Crumb's license public key (Ed25519, SPKI DER, base64). Made 2026-12-21.
// Its private key is kept by Crumb outside the repo; changing this key voids
// every license key already signed.
export const LICENSE_PUBLIC_KEY = "MCowBQYDK2VwAyEAzXyEmkDJJwU2jaeJEVuSD0OY4Xd4Wp5O18E5QFkwFkc=";

export const GRACE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

export type LicenseFeature = "sso" | "scim" | "phi";
export type LicensePayload = { sub: string; features: LicenseFeature[]; exp: string };
export type License =
  | { ok: true; payload: LicensePayload; expired: boolean; graceEnds: Date }
  | { ok: false; reason: "missing" | "malformed" | "signature" | "expired" | "no_public_key" };

const b64u = (s: string) => Buffer.from(s, "base64url");

export function verifyLicense(raw: string | undefined | null, publicKey = LICENSE_PUBLIC_KEY, now = new Date()): License {
  const key = raw?.trim();
  if (!key) return { ok: false, reason: "missing" };
  if (!publicKey) return { ok: false, reason: "no_public_key" };
  const parts = key.split(".");
  if (parts.length !== 3 || parts[0] !== "crumb1") return { ok: false, reason: "malformed" };
  let good = false;
  try {
    const pub = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    good = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), pub, b64u(parts[2]));
  } catch { good = false; }
  if (!good) return { ok: false, reason: "signature" };
  let payload: LicensePayload;
  try {
    payload = JSON.parse(b64u(parts[1]).toString("utf8"));
  } catch { return { ok: false, reason: "malformed" }; }
  const exp = new Date(`${payload.exp}T23:59:59Z`);
  if (!payload.sub || !Array.isArray(payload.features) || Number.isNaN(exp.getTime())) return { ok: false, reason: "malformed" };
  const graceEnds = new Date(exp.getTime() + GRACE_DAYS * DAY);
  if (now > graceEnds) return { ok: false, reason: "expired" };
  return { ok: true, payload, expired: now > exp, graceEnds };
}

let cached: { raw: string | undefined; at: number; lic: License } | null = null;

// This install's license, from CRUMB_LICENSE_KEY (re-checked hourly).
export function license(): License {
  const raw = process.env.CRUMB_LICENSE_KEY;
  if (!cached || cached.raw !== raw || Date.now() - cached.at > 60 * 60 * 1000) {
    cached = { raw, at: Date.now(), lic: verifyLicense(raw) };
  }
  return cached.lic;
}

export function licensed(feature: LicenseFeature): boolean {
  const l = license();
  return l.ok && l.payload.features.includes(feature);
}
