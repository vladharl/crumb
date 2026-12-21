#!/usr/bin/env node
// Local stand-in for the App Store Connect, Google Play, Reddit, X and
// Discourse APIs, for trying Signals without real accounts. Serves made-up reviews for three
// releases (4.1.0, 4.2.0 with a login crash, 4.2.1 with the fix) plus
// TestFlight notes for 4.3.0, in several languages.
//
//   node scripts/signals-standin.mjs 4799
//   CRUMB_SIGNALS_TEST_ORIGIN=http://127.0.0.1:4799 pnpm dev
//
// Then add an App Store, TestFlight or Google Play source in Settings >
// Signal sources with any ids and any key (a real EC/RSA key is still needed
// to sign: generate one with openssl). Ignored in production builds.

import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 4799);
const DAY = 86_400_000;
const now = Date.now();

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = (a) => a[Math.floor(rnd() * a.length)];

const LINES = {
  login: [
    ["en", "Crashes every time I try to log in since the update", 1],
    ["en", "Can't sign in anymore, app closes right after I enter my password", 1],
    ["es", "La aplicación se cierra al iniciar sesión desde la última actualización", 1],
    ["de", "Absturz beim Anmelden seit dem Update", 1],
    ["fr", "L'appli plante à la connexion depuis la mise à jour", 2],
    ["pt", "O app fecha sozinho quando tento entrar na conta", 1],
  ],
  battery: [
    ["en", "Battery drains fast when the app runs in the background", 2],
    ["de", "Der Akku ist nach einer Stunde leer, wenn die App offen ist", 2],
    ["en", "Phone gets hot and battery drops while syncing", 3],
  ],
  sync: [
    ["en", "Sync takes forever on cellular", 3],
    ["fr", "La synchronisation est très lente", 3],
    ["ja", "同期がとても遅いです", 2],
  ],
  dark: [
    ["en", "Please add a dark mode, the white screen hurts at night", 4],
    ["es", "Me encantaría un modo oscuro", 4],
  ],
  love: [
    ["en", "Love the new widget, saves me time every day", 5],
    ["en", "Clean and fast, best app in its category", 5],
    ["pt", "Muito bom, uso todos os dias", 5],
    ["de", "Sehr praktisch und übersichtlich", 5],
    ["fr", "Super appli, simple et efficace", 5],
  ],
  price: [
    ["en", "Too expensive for what it does since the price change", 2],
    ["es", "Demasiado caro para lo que ofrece", 2],
  ],
};

const RELEASES = [
  { v: "4.1.0", from: 85, to: 45, mix: { love: 5, battery: 2, sync: 2, dark: 2, price: 1 }, n: 70 },
  { v: "4.2.0", from: 45, to: 20, mix: { login: 7, love: 2, battery: 2, sync: 1, dark: 1, price: 1 }, n: 120 },
  { v: "4.2.1", from: 20, to: 0, mix: { love: 6, login: 1, battery: 3, sync: 2, dark: 2, price: 1 }, n: 90 },
];
const IOS = ["iPhone16,2", "iPhone15,3", "iPhone14,7", "iPad13,18"];
const ANDROID = [["Google", "Pixel 9"], ["Samsung", "Galaxy S24"], ["Samsung", "Galaxy A54"], ["OnePlus", "12"]];
const TERR = { en: ["USA", "GBR", "CAN"], es: ["ESP", "MEX"], de: ["DEU"], fr: ["FRA"], pt: ["BRA"], ja: ["JPN"] };

function draw(mix) {
  const bag = Object.entries(mix).flatMap(([k, w]) => Array(w).fill(k));
  return pick(LINES[pick(bag)]);
}

const ios = [], android = [], beta = [];
let id = 0;
for (const r of RELEASES) {
  for (let i = 0; i < r.n; i++) {
    const [lang, text, stars] = draw(r.mix);
    const at = new Date(now - (r.to + rnd() * (r.from - r.to)) * DAY - rnd() * 3_600_000).toISOString();
    const rating = Math.max(1, Math.min(5, stars + (rnd() < 0.2 ? (rnd() < 0.5 ? -1 : 1) : 0)));
    if (rnd() < 0.55) {
      ios.push({ id: `as-${++id}`, version: r.v, attributes: { rating, title: rnd() < 0.3 ? null : ({ 1: "Broken", 2: "Frustrating", 3: "Okay", 4: "Good", 5: "Great app" })[rating], body: text, reviewerNickname: `user${id}`, createdDate: at, territory: pick(TERR[lang]) } });
    } else {
      const [mf, model] = pick(ANDROID);
      android.push({ reviewId: `gp-${++id}`, authorName: `User ${id}`, comments: [{ userComment: {
        text, starRating: rating, reviewerLanguage: lang, lastModified: { seconds: String(Math.floor(Date.parse(at) / 1000)) },
        appVersionName: r.v, androidOsVersion: pick([33, 34, 35]), deviceMetadata: { manufacturer: mf, productName: model },
      } }] });
    }
  }
}
for (let i = 0; i < 24; i++) {
  const [lang, text] = pick([...LINES.love, ...LINES.sync, ...LINES.dark, ["en", "The new onboarding is confusing on the second screen", 3], ["en", "Widget settings reset after restarting", 2]]);
  beta.push({ id: `tf-${i}`, type: "betaFeedbackScreenshotSubmissions", attributes: {
    createdDate: new Date(now - rnd() * 6 * DAY).toISOString(), comment: text, deviceModel: pick(IOS), osVersion: pick(["26.1", "26.2"]),
    locale: `${lang}-US`, appPlatform: "IOS", deviceFamily: "IPHONE",
  }, relationships: { build: { data: { id: "b430", type: "builds" } } } });
}

// Social posts: Reddit, X and a Discourse forum, the last 6 days.
const SOCIAL = [
  ["Acme app keeps crashing when I log in after the 4.2 update, anyone else?", "login"],
  ["Is there a way to stop Acme draining my battery? It's at the top of my battery list", "battery"],
  ["Acme sync is so slow on cellular, takes minutes to load my lists", "sync"],
  ["Acme really needs a dark mode. Using it at night is painful", "dark"],
  ["Switched to Acme last month and honestly it's the best app for this, the widget is great", "love"],
  ["Acme raised prices again. Not sure it's worth it anymore", "price"],
  ["Login loop on Acme: it signs me out every time I open it", "login"],
  ["Acme support fixed my sync issue in an hour, impressed", "love"],
  ["Does Acme work with SSO? Our IT team wants Okta before we roll it out", "sso"],
  ["The Acme onboarding skipped the import step for me, had to start over", "onboarding"],
];
const reddit = [], xposts = [], forum = [];
for (let i = 0; i < 60; i++) {
  const [text, theme] = SOCIAL[i % SOCIAL.length];
  const at = now - rnd() * 6 * DAY;
  const sub = pick(["acmeapp", "productivity", "androidapps", "iphone"]);
  if (i % 3 === 0) reddit.push({ kind: "t3", data: { id: `r${i}`, name: `t3_r${i}`, title: text, selftext: rnd() < 0.5 ? "Version 4.2.1, tried reinstalling." : "", author: `redditor${i}`, created_utc: Math.floor(at / 1000), permalink: `/r/${sub}/comments/r${i}/post/`, subreddit: sub, score: Math.floor(rnd() * 80), num_comments: Math.floor(rnd() * 30), over_18: false } });
  else if (i % 3 === 1) xposts.push({ id: String(1870000000000000000n + BigInt(Math.floor(at))), text, created_at: new Date(at).toISOString(), author_id: `u${i}`, lang: "en", public_metrics: { like_count: Math.floor(rnd() * 40), retweet_count: Math.floor(rnd() * 5), reply_count: Math.floor(rnd() * 8) } });
  else forum.push({ id: 1000 + i, username: `member${i}`, created_at: new Date(at).toISOString(), cooked: `<p>${text}</p>`, topic_id: 200 + i, topic_slug: theme, topic_title: text.slice(0, 60), post_number: 1, post_type: 1 });
}

const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const desc = (a, key) => [...a].sort((x, y) => (key(y) > key(x) ? 1 : -1));

createServer((req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const p = u.pathname;
  if (p === "/token") return send(res, 200, { access_token: "standin", expires_in: 3600 });
  if (/^\/v1\/apps\/\d+\/appStoreVersions$/.test(p)) {
    return send(res, 200, { data: RELEASES.map((r, i) => ({ id: `v-${r.v}`, type: "appStoreVersions", attributes: { versionString: r.v, platform: "IOS", createdDate: new Date(now - r.from * DAY).toISOString() } })) });
  }
  let m = p.match(/^\/v1\/appStoreVersions\/v-([\d.]+)\/customerReviews$/);
  if (m) return send(res, 200, { data: desc(ios.filter(x => x.version === m[1]), x => x.attributes.createdDate).map(({ version, ...x }) => ({ ...x, type: "customerReviews" })) });
  if (/^\/v1\/apps\/\d+\/customerReviews$/.test(p)) return send(res, 200, { data: [] });
  if (/^\/v1\/apps\/\d+\/betaFeedbackScreenshotSubmissions$/.test(p)) {
    return send(res, 200, { data: desc(beta, x => x.attributes.createdDate), included: [{ id: "b430", type: "builds", attributes: { version: "4.3.0" } }] });
  }
  if (/^\/v1\/apps\/\d+\/betaFeedbackCrashSubmissions$/.test(p)) return send(res, 200, { data: [] });
  if (/^\/androidpublisher\/v3\/applications\/[\w.]+\/reviews$/.test(p)) {
    const all = desc(android, x => x.comments[0].userComment.lastModified.seconds);
    const start = Number(u.searchParams.get("token") ?? 0);
    const page = all.slice(start, start + 100);
    return send(res, 200, { reviews: page, ...(start + 100 < all.length ? { tokenPagination: { nextPageToken: String(start + 100) } } : {}) });
  }
  if (p === "/api/v1/access_token") return send(res, 200, { access_token: "standin-reddit", token_type: "bearer", expires_in: 86400 });
  if (/^\/(r\/[\w+]+\/)?search$/.test(p)) {
    const all = desc(reddit, x => x.data.created_utc);
    const start = Number(u.searchParams.get("after")?.replace("p", "") ?? 0);
    const page = all.slice(start, start + 100);
    return send(res, 200, { kind: "Listing", data: { children: page, after: start + 100 < all.length ? `p${start + 100}` : null } });
  }
  if (p === "/2/tweets/search/recent") {
    const since = u.searchParams.get("since_id");
    const all = desc(xposts, x => BigInt(x.id)).filter(x => !since || BigInt(x.id) > BigInt(since));
    return send(res, 200, all.length
      ? { data: all, includes: { users: all.map(x => ({ id: x.author_id, username: `fan_${x.author_id}` })) }, meta: { newest_id: all[0].id, oldest_id: all.at(-1).id, result_count: all.length } }
      : { meta: { result_count: 0 } });
  }
  if (p.endsWith("/posts.json")) {
    const before = Number(u.searchParams.get("before") ?? Infinity);
    return send(res, 200, { latest_posts: desc(forum, x => x.id).filter(x => x.id < before).slice(0, 50) });
  }
  send(res, 404, { errors: [{ status: "404", detail: p }] });
}).listen(port, "127.0.0.1", () => console.log(`signals stand-in on http://127.0.0.1:${port}`));
