import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyLicense } from "@/lib/license";

// Self-hosted Enterprise license keys: Ed25519-signed, checked offline.

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"), privateKey };
};
const { pub, privateKey } = pair();
const mint = (payload: object, key = privateKey) => {
  const head = `crumb1.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  return `${head}.${sign(null, Buffer.from(head), key).toString("base64url")}`;
};
const at = (d: string) => new Date(`${d}T12:00:00Z`);
const good = mint({ sub: "Acme", features: ["sso", "scim"], exp: "2027-06-30" });

describe("verifyLicense", () => {
  it("accepts a key signed by Crumb", () => {
    const l = verifyLicense(good, pub, at("2027-01-01"));
    expect(l.ok && l.payload.sub).toBe("Acme");
    expect(l.ok && l.expired).toBe(false);
  });

  it("keeps working for 14 days after expiry, then stops", () => {
    const grace = verifyLicense(good, pub, at("2027-07-10"));
    expect(grace.ok && grace.expired).toBe(true);
    expect(verifyLicense(good, pub, at("2027-07-20"))).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses an edited payload, another signer and junk", () => {
    const [h, , s] = good.split(".");
    const edited = `${h}.${Buffer.from(JSON.stringify({ sub: "Acme", features: ["sso", "scim"], exp: "2099-01-01" })).toString("base64url")}.${s}`;
    expect(verifyLicense(edited, pub, at("2027-01-01"))).toEqual({ ok: false, reason: "signature" });
    const forged = mint({ sub: "Me", features: ["sso"], exp: "2099-01-01" }, pair().privateKey);
    expect(verifyLicense(forged, pub, at("2027-01-01"))).toEqual({ ok: false, reason: "signature" });
    expect(verifyLicense("hello", pub)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyLicense("", pub)).toEqual({ ok: false, reason: "missing" });
  });

  it("accepts nothing until Crumb's public key is set", () => {
    expect(verifyLicense(good, "")).toEqual({ ok: false, reason: "no_public_key" });
  });
});
