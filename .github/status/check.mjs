// Uptime monitor for the public status page (crumb.localhostlabs.net/status).
// Runs from .github/workflows/status.yml every 5 minutes, outside Crumb's own
// infrastructure, so it still reports when the app is down.
//
// Reads status.json from the working directory (the `status` branch), checks
// each component, and writes the file back. The page reads it from
// raw.githubusercontent.com. Shape:
//   updated     ISO time of this check
//   components  { [key]: { name, state: "up" | "down", since } }
//   days        { "YYYY-MM-DD": { [key]: [upChecks, totalChecks] } }, 90 days
//   incidents   [{ component, start, end | null }], newest first, 50 kept
// A component is down only when two tries 20 seconds apart both fail, so one
// dropped request does not open an incident.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const COMPONENTS = [
  { key: "app", name: "App, API and widget", url: "https://crumb-app.localhostlabs.net/api/health/ready" },
  { key: "site", name: "Website and docs", url: "https://crumb.localhostlabs.net/" },
];
const TIMEOUT_MS = 10_000;
const KEEP_DAYS = 90;

async function once(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "crumb-status-check" } });
    return res.ok;
  } catch {
    return false;
  }
}

async function check(url) {
  if (await once(url)) return true;
  await new Promise(r => setTimeout(r, 20_000));
  return once(url);
}

const file = "status.json";
const data = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { components: {}, days: {}, incidents: [] };
const now = new Date();
const iso = now.toISOString();
const day = iso.slice(0, 10);

const results = await Promise.all(COMPONENTS.map(async c => ({ ...c, up: await check(c.url) })));
data.days[day] ??= {};
for (const r of results) {
  const prev = data.components[r.key];
  const state = r.up ? "up" : "down";
  if (!prev || prev.state !== state) {
    if (state === "down") data.incidents.unshift({ component: r.key, start: iso, end: null });
    else {
      const open = data.incidents.find(i => i.component === r.key && i.end === null);
      if (open) open.end = iso;
    }
  }
  data.components[r.key] = { name: r.name, state, since: prev && prev.state === state ? prev.since : iso };
  const [up, total] = data.days[day][r.key] ?? [0, 0];
  data.days[day][r.key] = [up + (r.up ? 1 : 0), total + 1];
}
for (const d of Object.keys(data.days).sort().slice(0, -KEEP_DAYS)) delete data.days[d];
data.incidents = data.incidents.slice(0, 50);
data.updated = iso;
writeFileSync(file, JSON.stringify(data, null, 1) + "\n");
console.log(results.map(r => `${r.key}=${r.up ? "up" : "down"}`).join(" "));
