#!/usr/bin/env node
// Crumb's license tool. Run by Crumb only; the private key never enters the repo.
//
//   node scripts/license.mjs keygen
//     Prints a new Ed25519 keypair. Put the public key in lib/license.ts
//     (LICENSE_PUBLIC_KEY) and keep the private key in a password manager.
//
//   CRUMB_LICENSE_PRIVATE_KEY=<base64> node scripts/license.mjs sign "<customer>" <YYYY-MM-DD> [features]
//     Prints a license key. Features default to sso,scim. Add phi for health information protection.
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";

const [cmd, sub, exp, features = "sso,scim"] = process.argv.slice(2);
if (cmd === "keygen") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  console.log("public  (lib/license.ts):", publicKey.export({ format: "der", type: "spki" }).toString("base64"));
  console.log("private (keep secret):   ", privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"));
} else if (cmd === "sign" && sub && /^\d{4}-\d{2}-\d{2}$/.test(exp ?? "")) {
  const raw = process.env.CRUMB_LICENSE_PRIVATE_KEY;
  if (!raw) { console.error("Set CRUMB_LICENSE_PRIVATE_KEY"); process.exit(1); }
  const key = createPrivateKey({ key: Buffer.from(raw, "base64"), format: "der", type: "pkcs8" });
  const payload = Buffer.from(JSON.stringify({ sub, features: features.split(","), exp })).toString("base64url");
  const head = `crumb1.${payload}`;
  console.log(`${head}.${sign(null, Buffer.from(head), key).toString("base64url")}`);
} else {
  console.error('usage: license.mjs keygen | license.mjs sign "<customer>" <YYYY-MM-DD> [sso,scim,phi]');
  process.exit(1);
}
