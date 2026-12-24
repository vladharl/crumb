// Packs each SDK folder into apps/dashboard/public/sdk/crumb-<name>.zip, which
// Settings > Install offers for download. Stored (no compression), sorted,
// with a fixed date, so the same sources always give the same bytes and
// tests/unit/mobile-sdk-pack.test.ts can check the zips are current.
// Run: node sdks/pack.mjs
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = join(here, "../apps/dashboard/public/sdk");
export const SDKS = { ios: "ios", android: "android", "react-native": "react-native", flutter: "flutter" };
// Build output and machine-local files never ship.
const SKIP = new Set(["build", ".build", ".gradle", ".swiftpm", "node_modules", "local.properties", ".DS_Store", ".kotlin", ".dart_tool", "pubspec.lock", ".flutter-plugins-dependencies"]);

export function files(sdk) {
  const root = join(here, SDKS[sdk]);
  const out = [];
  const walk = d => {
    for (const n of readdirSync(d).sort()) {
      if (SKIP.has(n)) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(root, p).split("\\").join("/"));
    }
  };
  walk(root);
  return out;
}

const TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// Entries sit under one top folder (crumb-ios/…), so unzipping gives one folder.
export function zip(sdk) {
  const root = join(here, SDKS[sdk]);
  const names = files(sdk);
  const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1; // 2026-01-01 00:00
  const local = [], central = [];
  let offset = 0;
  for (const name of names) {
    const data = readFileSync(join(root, name));
    const n = Buffer.from(`crumb-${sdk}/${name}`);
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0, 8);
    h.writeUInt16LE(DOS_TIME, 10); h.writeUInt16LE(DOS_DATE, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(0, 10);
    c.writeUInt16LE(DOS_TIME, 12); c.writeUInt16LE(DOS_DATE, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const sdk of Object.keys(SDKS)) {
    writeFileSync(join(OUT_DIR, `crumb-${sdk}.zip`), zip(sdk));
    console.log(`crumb-${sdk}.zip: ${files(sdk).length} files`);
  }
}
