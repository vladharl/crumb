// Reviews, posts, survey answers and reactions for the demo workspace
// (demo.ts), with the topics, checks, alert and outcomes the Signals pages
// report on. The story they tell: Googol Mail 6.2 for iPhone loses drafts and
// drains the battery, and the Android build of the same version is better.
//
// Every row is written as already read by Crumb AI (embeddedAt, readAt), so
// the signals cron spends no model calls on the demo. Text comes from the
// lists below through a seeded generator: two reseeds give the same demo.
import { eq, sql } from "drizzle-orm";
import { db } from "./client";
import {
  signals, signalSources, signalTopics, signalTaxonomyVersions, signalReviews, signalEvals,
  signalAlertRules, signalAlerts, signalOutcomes,
  type EvalResult, type GoldRow, type NewSignal, type SignalSourceConfig, type SignalSourceKind, type TaxonomySnapshot,
} from "./schema";

const DAY = 86_400_000;

/** A small seeded generator (mulberry32), so the demo is the same every time. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

type Mood = "bad" | "mixed" | "good";
type TopicSeed = {
  key: string; parent: string | null; name: string; description: string;
  status?: "emerging"; lines?: Partial<Record<Mood, string[]>>;
};

const TOPICS: TopicSeed[] = [
  { key: "send", parent: null, name: "Writing and sending mail", description: "Drafts, attachments, undo send and scheduled mail" },
  { key: "drafts", parent: "send", name: "Lost drafts", description: "A draft disappears or comes back empty", lines: {
    bad: [
      "Wrote a long email, switched apps to check a date, came back and the draft was empty.",
      "Drafts vanish if I lock my phone while writing.",
      "Second time this week my draft is gone. I now write everything in Notes first.",
      "The draft says saved, then opens blank.",
      "Lost a reply to a client because the app reloaded in the middle of it.",
      "Drafts from my laptop don't show up on the phone anymore.",
      "Auto save stopped working after the update.",
      "An hour of writing gone. There is no version history for drafts.",
    ],
  } },
  { key: "undo", parent: "send", name: "Undo send", description: "The time you have to take an email back", lines: {
    bad: ["Undo send disappears before I notice the typo.", "30 seconds is too short to catch a wrong attachment.", "There is no undo send on the phone app."],
    mixed: ["Undo send saved me twice, but please let me set a longer time.", "Undo works on the web. I need it on my phone too."],
    good: ["Undo send is the feature I use most.", "Love undo send. A minute would be perfect."],
  } },
  { key: "attach", parent: "send", name: "Attachments", description: "Adding, finding and opening files in mail", lines: {
    bad: ["Attaching more than five photos fails without a message.", "PDF attachments open as a grey page.", "I can't find an email by a word inside its attachment."],
    good: ["Drag and drop for attachments finally works well.", "Attaching a Drive file now asks who can open it. Good change."],
  } },
  { key: "speed", parent: null, name: "Speed and stability", description: "Crashes, battery use and slow screens" },
  { key: "battery", parent: "speed", name: "Battery drain", description: "The app uses a lot of battery", lines: {
    bad: [
      "Mail is at the top of my battery list since the last version.",
      "Phone is hot and at 40% by lunch. It's this app.",
      "Battery drain is back. I had to turn off background refresh.",
      "Uses 30% of my battery without being opened.",
      "Fine until the update. Now I charge twice a day.",
    ],
  } },
  { key: "crash", parent: "speed", name: "Crashes", description: "The app closes by itself", lines: {
    bad: [
      "Crashes when I open an email with a calendar invite.",
      "Closes by itself when I scroll a long thread.",
      "Won't open at all on my old phone since yesterday.",
      "Crashes every time I share a photo into it.",
    ],
    good: ["No crashes since the update. Thank you."],
  } },
  { key: "slow", parent: "speed", name: "Slow to open", description: "Waiting for the inbox or a message to load", lines: {
    bad: ["Takes ten seconds to show my inbox on mobile data.", "Search spins forever on a big mailbox."],
    good: ["Opens right away now, even on my three year old phone.", "The inbox loads much faster than before.", "So much quicker on Android since this version."],
  } },
  { key: "notify", parent: null, name: "Notifications", description: "Alerts that are late, missing or too many" },
  { key: "late", parent: "notify", name: "Late or missing alerts", description: "Notifications arrive late or not at all", lines: {
    bad: ["Notifications come ten minutes late when the app is in the background.", "I only hear about new mail when I open the app.", "Chat messages reach my phone long after my laptop."],
    good: ["Notifications arrive on time again.", "Alerts were late for months. Fixed for me now."],
  } },
  { key: "toomany", parent: "notify", name: "Too many alerts", description: "People want to mute or group alerts", lines: {
    bad: ["Please group notifications. I got 40 for one thread.", "Muting a thread lasts one day and then it starts again."],
    mixed: ["Quiet hours are nice. I want them per account."],
  } },
  { key: "design", parent: null, name: "Look and layout", description: "Dark mode, text size and where things are" },
  { key: "dark", parent: "design", name: "Dark mode", description: "Dark theme in Mail and Docs", lines: {
    bad: ["Docs still has no dark mode. It's blinding at night.", "Dark mode turns pasted text invisible."],
    good: ["Dark mode in Mail looks great.", "Finally a dark theme that is easy to read."],
  } },
  { key: "layout", parent: "design", name: "New compose screen", description: "The compose screen changed in 6.2", lines: {
    bad: ["Why did you move the send button next to the back button?", "The new compose screen hides the subject line on small phones."],
    mixed: ["The new compose screen is cleaner, but the send button is too close to back."],
    good: ["The new compose screen is much easier with one hand.", "Clean new look. Took a day to get used to it."],
  } },
  { key: "meet", parent: null, name: "Meetings and captions", description: "Meet calls and live captions" },
  { key: "captions", parent: "meet", name: "Caption languages", description: "Live captions in more languages", lines: {
    bad: ["No captions in Polish, so half of my team is lost.", "Captions go back to English in every new meeting."],
    mixed: ["Captions are good in English. Please add Vietnamese."],
    good: ["Live captions changed how my deaf colleague works with us.", "Spanish captions are surprisingly accurate."],
  } },
  { key: "callq", parent: "meet", name: "Call quality", description: "Sound and picture in calls", lines: {
    bad: ["Audio drops when I switch from wifi to mobile data."],
    good: ["Calls are clearer than the tool we used before.", "Background noise removal is excellent."],
  } },
  { key: "storage", parent: null, name: "Storage full", description: "Running out of space with no warning", lines: {
    bad: ["My mail stopped arriving because Drive was full. A warning would help.", "It says storage is full but doesn't show what uses it."],
    mixed: ["Storage is generous. I just want to see the biggest files first."],
  } },
  { key: "invites", parent: null, name: "Wrong time zone on invites", description: "Calendar invites show another city's time", status: "emerging", lines: {
    bad: [
      "Calendar invites show the wrong time zone on my phone.",
      "Missed a call because the invite was an hour off.",
      "Travelling to Lisbon and every meeting moved by an hour.",
      "The invite says 3pm on my phone and 4pm on my laptop.",
    ],
  } },
];

const CLOSERS: Record<Mood, string[]> = {
  bad: ["", "", "Please fix this.", "I've used this app for years.", "Going back to the old version if I can.", "Support told me to reinstall. It didn't help.", "Two stars until it's fixed.", "Same on my partner's phone.", "It was fine last month.", "I need this for work."],
  mixed: ["", "", "Otherwise a solid app.", "Would give five stars with this."],
  good: ["", "", "Keep it up.", "Five stars.", "Our whole office uses it.", "Worth the update.", "Best mail app I've used."],
};

// Reviews in other languages keep their own words, with the English gist
// Crumb AI writes for the list. [language, country, topic, stars, text, gist]
const FOREIGN: Array<[string, string, string, number, string, string]> = [
  ["es", "MX", "drafts", 1, "Perdí un correo largo porque el borrador se borró solo. Muy frustrante.", "Lost a long email because the draft deleted itself."],
  ["es", "ES", "battery", 2, "Desde la última versión la batería no me dura ni medio día.", "Battery lasts less than half a day since the last version."],
  ["es", "CO", "captions", 5, "Los subtítulos en español funcionan muy bien en las reuniones.", "Spanish captions work very well in meetings."],
  ["pt", "BR", "drafts", 1, "O rascunho some quando troco de aplicativo. Perdi duas respostas hoje.", "Drafts vanish when switching apps. Lost two replies today."],
  ["pt", "PT", "invites", 2, "Os convites aparecem com o fuso horário errado no telemóvel.", "Invites show the wrong time zone on the phone."],
  ["de", "DE", "battery", 1, "Nach dem Update ist der Akku mittags leer. Bitte beheben.", "Battery is empty by noon after the update."],
  ["de", "AT", "dark", 4, "Der dunkle Modus ist sehr angenehm. Bitte auch für Docs.", "Dark mode is pleasant. Wants it in Docs too."],
  ["fr", "FR", "drafts", 2, "Mes brouillons disparaissent quand je verrouille le téléphone.", "Drafts disappear when the phone is locked."],
  ["fr", "CA", "slow", 5, "L'application s'ouvre beaucoup plus vite qu'avant sur Android.", "The app opens much faster than before on Android."],
  ["pl", "PL", "captions", 2, "Brakuje polskich napisów w Meet. Połowa zespołu nie nadąża.", "Polish captions are missing in Meet. Half the team can't follow."],
  ["ja", "JP", "crash", 1, "予定の招待を開くとアプリが落ちます。", "The app crashes when opening a calendar invite."],
  ["ja", "JP", "layout", 4, "新しい作成画面は片手で使いやすいです。", "The new compose screen is easy to use with one hand."],
  ["vi", "VN", "captions", 3, "Mong có phụ đề tiếng Việt cho các buổi họp phụ huynh.", "Hopes for Vietnamese captions in parent meetings."],
];

const FIRST = ["Alex", "Maya", "Jules", "Rosa", "Theo", "Nina", "Omar", "Beth", "Carl", "Lucía", "Femi", "Anna", "Ravi", "Sam", "Tara", "Ugo", "Wes", "Yara", "Zoe", "Dario", "Elif", "Finn", "Gita", "Hugo", "Inés", "Joon", "Kai", "Lena", "Milo", "Noor"];
const LAST = ["B.", "C.", "D.", "F.", "G.", "H.", "K.", "L.", "M.", "N.", "P.", "R.", "S.", "T.", "V.", "W."];
const HANDLES = ["mailperson", "inboxzero", "lena_writes", "opsdiego", "nightshift", "tabhoarder", "quietkai", "busybeth", "roadwarrior", "pixelmilo", "teamlead_no", "remoterosa"];
const IOS_DEVICES = ["iPhone 16", "iPhone 15 Pro", "iPhone 14", "iPhone 13 mini", "iPhone SE", "iPad Air"];
const ANDROID_DEVICES = ["Pixel 9", "Pixel 7a", "Galaxy S24", "Galaxy A54", "OnePlus 12", "Moto G84"];
const COUNTRIES = ["US", "US", "US", "GB", "CA", "AU", "IE", "NZ", "IN"];

const MOOD_SENT: Record<Mood, [number, number]> = { bad: [-0.95, -0.5], mixed: [-0.2, 0.25], good: [0.5, 0.95] };
const STARS: Record<Mood, number[]> = { bad: [1, 1, 1, 2, 2], mixed: [3, 3, 4], good: [4, 5, 5, 5] };

// How often each topic comes up, by app build. [topic, mood, weight]
type Mix = Array<[string, Mood, number]>;
const MIX: Record<"iosNew" | "iosOld" | "droidNew" | "droidOld" | "social", Mix> = {
  iosNew: [["drafts", "bad", 27], ["battery", "bad", 22], ["crash", "bad", 9], ["layout", "bad", 7], ["layout", "mixed", 3], ["layout", "good", 12], ["invites", "bad", 6], ["dark", "good", 9], ["undo", "mixed", 4], ["late", "bad", 3], ["captions", "good", 4]],
  iosOld: [["drafts", "bad", 3], ["battery", "bad", 4], ["crash", "bad", 5], ["undo", "bad", 6], ["undo", "good", 10], ["undo", "mixed", 6], ["attach", "good", 9], ["attach", "bad", 6], ["dark", "good", 14], ["toomany", "bad", 6], ["toomany", "mixed", 4], ["late", "bad", 4], ["callq", "good", 10], ["captions", "good", 8], ["storage", "bad", 4]],
  droidNew: [["slow", "good", 24], ["late", "good", 14], ["layout", "good", 12], ["crash", "good", 8], ["dark", "good", 8], ["layout", "mixed", 5], ["drafts", "bad", 4], ["toomany", "bad", 5], ["storage", "mixed", 3], ["invites", "bad", 3], ["callq", "good", 5]],
  droidOld: [["slow", "bad", 16], ["late", "bad", 20], ["crash", "bad", 9], ["battery", "bad", 5], ["attach", "bad", 7], ["undo", "bad", 5], ["dark", "good", 10], ["callq", "good", 9], ["captions", "good", 6], ["toomany", "mixed", 5], ["storage", "bad", 5]],
  social: [["drafts", "bad", 12], ["dark", "bad", 10], ["captions", "bad", 8], ["captions", "mixed", 8], ["undo", "mixed", 8], ["undo", "good", 6], ["storage", "bad", 8], ["storage", "mixed", 6], ["callq", "good", 8], ["callq", "bad", 5], ["late", "bad", 6], ["attach", "bad", 5], ["layout", "bad", 6]],
};

export type SignalsCtx = {
  wsId: string;
  now: number;
  /** Teammate ids by initials. */
  tm: Record<string, string>;
  /** Accounts by name. */
  acct: Record<string, string>;
  /** Request ids by the start of their title. */
  item: (title: string) => string;
};

export async function seedSignals(c: SignalsCtx): Promise<number> {
  const r = rng(620);
  const ago = (days: number) => new Date(c.now - days * DAY);

  // ── topics ──
  const topicId: Record<string, string> = {};
  for (const level of [null, "child"] as const) {
    const list = TOPICS.filter((t) => (t.parent === null) === (level === null));
    const rows = await db.insert(signalTopics).values(list.map((t) => ({
      workspaceId: c.wsId, parentId: t.parent ? topicId[t.parent]! : null, name: t.name, description: t.description,
      status: t.status ?? "active", origin: t.status || t.parent ? "ai" : "human",
      createdAt: t.status ? ago(4) : ago(80), updatedAt: ago(4),
    }))).returning({ id: signalTopics.id });
    list.forEach((t, i) => { topicId[t.key] = rows[i]!.id; });
  }
  const topicName = (key: string) => TOPICS.find((t) => t.key === key)!.name;
  const snapshot = (skip: string[]): TaxonomySnapshot => TOPICS.filter((t) => !skip.includes(t.key)).map((t) => ({
    id: topicId[t.key]!, parentId: t.parent ? topicId[t.parent]! : null, name: t.name, status: t.status ?? "active",
  }));
  await db.insert(signalTaxonomyVersions).values([
    { workspaceId: c.wsId, version: 1, note: "First topics found by Crumb AI", snapshot: snapshot(["layout", "invites", "toomany"]), createdAt: ago(80) },
    { workspaceId: c.wsId, version: 2, note: "Split “Too many alerts” from “Late or missing alerts”", byWorkspaceUserId: c.tm.HS, snapshot: snapshot(["layout", "invites"]), createdAt: ago(45) },
    { workspaceId: c.wsId, version: 3, note: "Added “New compose screen” for Mail 6.2", byWorkspaceUserId: c.tm.PR, snapshot: snapshot(["invites"]), createdAt: ago(11) },
    { workspaceId: c.wsId, version: 4, note: "Crumb AI found “Wrong time zone on invites”", snapshot: snapshot([]), createdAt: ago(4) },
  ]);

  // ── sources ── No secrets: the signals cron never syncs the demo.
  const sources: Array<[kind: SignalSourceKind, name: string, config: SignalSourceConfig]> = [
    ["appstore", "Googol Mail on the App Store", { appId: "6000000001" }],
    ["testflight", "Googol Mail beta", { appId: "6000000001" }],
    ["googleplay", "Googol Mail on Google Play", { packageName: "example.googol.mail" }],
    ["reddit", "r/googol", { query: "googol mail", subreddits: ["googol"] }],
    ["discourse", "Googol community forum", { baseUrl: "https://community.googol.example" }],
  ];
  const src = await db.insert(signalSources).values(sources.map(([kind, name, config]) => ({
    workspaceId: c.wsId, kind, name, config, status: "active", lastSyncedAt: ago(0.01), createdAt: ago(95), updatedAt: ago(0.01),
  }))).returning({ id: signalSources.id, kind: signalSources.kind });
  const srcId = Object.fromEntries(src.map((s) => [s.kind, s.id]));

  // ── the signals ──
  const used = new Set<string>();
  const say = (key: string, mood: Mood): string => {
    const lines = TOPICS.find((t) => t.key === key)!.lines![mood]!;
    let text = "";
    for (let i = 0; i < 40; i++) {
      const closer = r.pick(CLOSERS[mood]);
      text = closer ? `${r.pick(lines)} ${closer}` : r.pick(lines);
      if (!used.has(text)) break;
    }
    used.add(text);
    return text;
  };
  const draw = (mix: Mix): [string, Mood] => {
    let x = r.next() * mix.reduce((n, [, , w]) => n + w, 0);
    for (const [k, m, w] of mix) { x -= w; if (x <= 0) return [k, m]; }
    return [mix[0]![0], mix[0]![1]];
  };
  const sent = (m: Mood) => Math.round((MOOD_SENT[m][0] + r.next() * (MOOD_SENT[m][1] - MOOD_SENT[m][0])) * 100) / 100;

  const rows: NewSignal[] = [];
  let n = 0;
  const add = (key: string | null, s: Partial<NewSignal> & { kind: string; body: string; occurredAt: Date; sentiment: number }) => {
    n++;
    const read = new Date(Math.min(s.occurredAt.getTime() + 300_000, c.now));
    rows.push({
      workspaceId: c.wsId, externalId: `demo-${s.kind}-${n}`, lang: "en", sourceId: srcId[s.kind] ?? null,
      topicId: key ? topicId[key]! : null, topicSource: key ? "ai" : null, topicScore: key ? 0.62 + r.next() * 0.3 : null,
      aspects: key ? [{ t: topicId[key]!, s: s.sentiment }] : [],
      sortedAt: read, embeddedAt: read, readAt: read, createdAt: s.occurredAt, ...s,
    });
  };

  // App reviews. Mail 6.2 came out 12 days ago on iPhone, 10 on Android.
  const review = (platform: "ios" | "android", version: string, mix: Mix, from: number, to: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const [key, mood] = draw(mix);
      add(key, {
        kind: platform === "ios" ? "appstore" : "googleplay", platform, appVersion: version,
        body: say(key, mood), sentiment: sent(mood), rating: r.pick(STARS[mood]),
        author: `${r.pick(FIRST)} ${r.pick(LAST)}`, country: r.pick(COUNTRIES),
        device: r.pick(platform === "ios" ? IOS_DEVICES : ANDROID_DEVICES), osVersion: platform === "ios" ? r.pick(["18.2", "18.1", "17.7"]) : r.pick(["15", "14", "13"]),
        occurredAt: ago(to + r.next() * (from - to)),
      });
    }
  };
  review("ios", "6.0.3", MIX.iosOld, 88, 45, 34);
  review("ios", "6.1.0", MIX.iosOld, 45, 12, 46);
  review("ios", "6.2.0", MIX.iosNew, 12, 0.1, 64);
  review("android", "6.0.3", MIX.droidOld, 88, 45, 30);
  review("android", "6.1.0", MIX.droidOld, 45, 10, 40);
  review("android", "6.2.0", MIX.droidNew, 10, 0.1, 44);
  FOREIGN.forEach(([lang, country, key, stars, body, gist], i) => {
    const ios = i % 3 !== 2;
    add(key, {
      kind: ios ? "appstore" : "googleplay", platform: ios ? "ios" : "android", appVersion: "6.2.0", body, gist, lang, country, rating: stars,
      sentiment: stars <= 2 ? -0.8 : stars === 3 ? 0 : 0.8, author: `${r.pick(FIRST)} ${r.pick(LAST)}`,
      device: r.pick(ios ? IOS_DEVICES : ANDROID_DEVICES), occurredAt: ago(0.4 + i * 0.7),
    });
  });
  // Beta notes: the drafts bug was reported in TestFlight before 6.2 shipped.
  for (let i = 0; i < 12; i++) {
    const [key, mood] = i < 5 ? (["drafts", "bad"] as [string, Mood]) : draw(MIX.iosNew);
    add(key, { kind: "testflight", channel: "beta", platform: "ios", appVersion: "6.2.0", body: say(key, mood), sentiment: sent(mood),
      device: r.pick(IOS_DEVICES), author: `${r.pick(FIRST)} ${r.pick(LAST)}`, occurredAt: ago(13 + r.next() * 9) });
  }
  // Posts on Reddit and the forum.
  for (let i = 0; i < 46; i++) {
    const [key, mood] = draw(MIX.social);
    const kind = r.pick(["reddit", "reddit", "discourse"]);
    add(key, { kind, title: `${topicName(key)}: anyone else?`, body: say(key, mood), sentiment: sent(mood), author: r.pick(HANDLES), occurredAt: ago(r.next() * 80) });
  }
  // One-tap reactions inside the product.
  const reactions: Array<[string, Mood, number]> = [["layout", "good", 14], ["layout", "bad", 6], ["captions", "good", 9], ["dark", "good", 7]];
  for (const [key, mood, count] of reactions) for (let i = 0; i < count; i++) {
    add(key, { kind: "reaction", title: key === "layout" ? "Compose screen" : key === "captions" ? "Meet captions" : "Dark mode",
      body: mood === "good" ? "👍" : "👎", sentiment: mood === "good" ? 0.8 : -0.8, platform: "web", rating: mood === "good" ? 5 : 1, occurredAt: ago(r.next() * 25) });
  }

  // Survey answers from known people, so topics can be set against who left
  // and who upgraded. Lost drafts sit beside churn, captions beside upgrades.
  const outcomes: Array<typeof signalOutcomes.$inferInsert> = [];
  const survey = (key: string, mood: Mood, count: number, churned: number, upgraded: number) => {
    for (let i = 0; i < count; i++) {
      const person = `${r.pick(FIRST).normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase()}${n + 101}@mailuser.example`;
      const at = 55 + r.next() * 40;
      add(key, { kind: "api", title: "Quarterly survey", body: say(key, mood), sentiment: sent(mood), author: person, occurredAt: ago(at), rating: r.pick(STARS[mood]), meta: { survey: "Q4 customer survey" } });
      const outcome = i < churned ? "churn" : i < churned + upgraded ? "convert" : null;
      if (!outcome) continue;
      const when = ago(at - 12 - r.next() * 28);
      outcomes.push({ workspaceId: c.wsId, person, outcome, occurredAt: when, valueCents: (outcome === "churn" ? 1_440 : 2_160) * 100 * r.int(1, 4),
        dedupeKey: `p:${person}|${outcome}|${when.toISOString().slice(0, 10)}` });
    }
  };
  survey("drafts", "bad", 24, 11, 0);
  survey("captions", "good", 5, 0, 4);
  survey("captions", "mixed", 4, 0, 2);
  survey("callq", "good", 11, 0, 5);
  survey("dark", "good", 12, 1, 2);
  survey("toomany", "bad", 14, 2, 1);
  survey("undo", "good", 10, 0, 1);
  survey("storage", "bad", 13, 3, 0);

  // Reviews a teammate added to a request as evidence.
  const evidence: Array<[string, string]> = [["undo", "Undo send window"], ["captions", "Live captions in Polish"], ["late", "Chat messages arrive late"], ["dark", "Dark mode for Googol Docs"], ["invites", "Calendar invites show"], ["storage", "Shared drive hit its limit"]];
  for (const [key, title] of evidence) {
    const id = c.item(title);
    rows.filter((s) => s.topicId === topicId[key] && !s.evidenceItemId && s.kind !== "api" && s.kind !== "reaction").slice(-3).forEach((s) => { s.evidenceItemId = id; });
  }
  // The newest reviews still wait in the Inbox under "Not sorted yet".
  rows.filter((s) => (s.kind === "appstore" || s.kind === "googleplay" || s.kind === "reddit") && !s.evidenceItemId)
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime()).slice(0, 14).forEach((s) => { s.sortedAt = null; });

  const saved: Array<{ id: string; topicId: string | null; sentiment: number | null; externalId: string; kind: string; occurredAt: Date }> = [];
  for (let i = 0; i < rows.length; i += 200) {
    saved.push(...await db.insert(signals).values(rows.slice(i, i + 200)).returning({
      id: signals.id, topicId: signals.topicId, sentiment: signals.sentiment, externalId: signals.externalId, kind: signals.kind, occurredAt: signals.occurredAt,
    }));
  }
  await db.insert(signalOutcomes).values(outcomes);

  // ── a teammate's checks of the AI ── 2 of 48 sampled ones were wrong.
  const keyOf = Object.fromEntries(Object.entries(topicId).map(([k, id]) => [id, k]));
  const checked = saved.filter((s) => s.topicId && s.kind !== "reaction").filter((_, i) => i % 7 === 0).slice(0, 51);
  await db.insert(signalReviews).values(checked.map((s, i) => {
    const key = keyOf[s.topicId!]!;
    const correction = i >= 48;
    const wrong = correction || i === 9 || i === 30;
    const human = wrong ? (key === "late" ? "toomany" : key === "drafts" ? "crash" : "late") : key;
    const mood = (s.sentiment ?? 0) > 0.25 ? 1 : (s.sentiment ?? 0) < -0.25 ? -1 : 0;
    return {
      workspaceId: c.wsId, signalId: s.id, via: correction ? "correction" : "sample",
      aiTopicId: s.topicId, aiTopicName: topicName(key), humanTopicId: topicId[human]!, humanTopicName: topicName(human), topicRight: !wrong,
      aiSentiment: s.sentiment, humanSentiment: i === 17 ? 0 : mood, taxonomyVersion: i < 24 ? 3 : 4,
      byWorkspaceUserId: i % 2 ? c.tm.HS : c.tm.PR, createdAt: ago(1 + (i % 6) * 5),
    };
  }));

  // ── a finished test on the team's own labeled examples ──
  const gold: GoldRow[] = saved.filter((s) => s.topicId && s.kind === "appstore").slice(0, 60).map((s) => ({
    text: rows.find((x) => x.externalId === s.externalId)!.body, lang: "en", topic: topicName(keyOf[s.topicId!]!), sentiment: (s.sentiment ?? 0) > 0.25 ? 1 : (s.sentiment ?? 0) < -0.25 ? -1 : 0,
  }));
  const per = new Map<string, number>();
  for (const g of gold) per.set(g.topic!, (per.get(g.topic!) ?? 0) + 1);
  const perTopic = [...per].sort((a, b) => b[1] - a[1]).map(([name, count], i) => ({ name, tp: count - (i < 4 ? 1 : 0), fp: i > 0 && i < 4 ? 1 : 0, fn: i < 4 ? 1 : 0 }));
  const correct = perTopic.reduce((k, t) => k + t.tp, 0);
  const result: EvalResult = {
    n: gold.length, placeMin: 0.55, model: "demo",
    topic: { labeled: gold.length, correct, abstained: 1, perTopic,
      confusion: perTopic.slice(1, 4).map((t, i) => ({ expected: perTopic[i]!.name, got: t.name, n: 1 })) },
    sentiment: { labeled: gold.length, correct: gold.length - 3 },
    sweep: [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8].map((placeMin, i) => ({ placeMin, precision: Math.min(0.99, 0.86 + i * 0.016), coverage: Math.max(0.5, 1 - Math.max(0, i - 2) * 0.07) })),
  };
  await db.insert(signalEvals).values({
    workspaceId: c.wsId, name: "Hana's 60 labeled reviews", status: "done", rows: gold, result, taxonomyVersion: 3,
    byWorkspaceUserId: c.tm.HS, createdAt: ago(8), startedAt: ago(8), finishedAt: new Date(ago(8).getTime() + 240_000),
  });

  // ── the spike alert that caught the bad release ── Off, so the cron can't
  // fire on the demo again and mail a made-up address.
  const [rule] = await db.insert(signalAlertRules).values({
    workspaceId: c.wsId, name: "Bad reviews on iPhone", enabled: false, byWorkspaceUserId: c.tm.PR, lastCheckedAt: ago(0.01), createdAt: ago(60), updatedAt: ago(60),
    config: { query: "platform=ios", metric: "negative", windowHours: 24, sensitivity: "normal", perTopic: true, recipients: [c.tm.PR!, c.tm.HS!], slack: { id: "C0GOOGOL", name: "mobile-alerts" }, webhook: false },
  }).returning({ id: signalAlertRules.id });
  const sample = (key: string) => saved.filter((s) => s.topicId === topicId[key] && s.kind === "appstore").sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime()).slice(0, 5).map((s) => s.id);
  await db.insert(signalAlerts).values([
    { workspaceId: c.wsId, ruleId: rule!.id, ruleName: "Bad reviews on iPhone", topicId: topicId.drafts, topicName: topicName("drafts"), metric: "negative",
      windowStart: ago(10.5), windowEnd: ago(9.5), observed: 7, expected: 0.5, p: 1e-6, sampleIds: sample("drafts"), delivered: { emails: 2, slack: true, webhook: false }, createdAt: ago(9.5) },
    { workspaceId: c.wsId, ruleId: rule!.id, ruleName: "Bad reviews on iPhone", topicId: topicId.battery, topicName: topicName("battery"), metric: "negative",
      windowStart: ago(8.4), windowEnd: ago(7.4), observed: 6, expected: 0.5, p: 1.4e-5, sampleIds: sample("battery"), delivered: { emails: 2, slack: true, webhook: false }, createdAt: ago(7.4) },
  ]);

  // ── requests as signals ── The cron would copy these and ask the AI to read
  // them; copy them here, already read.
  await db.execute(sql`SELECT crumb_mirror_items('-infinity')`);
  const TOPIC_BY_TITLE: Array<[RegExp, string]> = [
    [/undo send|recall an email/i, "undo"], [/draft/i, "drafts"], [/caption/i, "captions"], [/time zone/i, "invites"], [/dark mode/i, "dark"],
    [/storage|shared drive|quota/i, "storage"], [/arrive late|notification/i, "late"], [/attachment/i, "attach"], [/crash/i, "crash"], [/battery/i, "battery"], [/meet /i, "callq"],
  ];
  const mirrored = await db.select({ id: signals.id, title: signals.title, at: signals.occurredAt, meta: signals.meta }).from(signals)
    .where(sql`${signals.workspaceId} = ${c.wsId} AND ${signals.kind} = 'crumb'`);
  for (const m of mirrored) {
    const key = TOPIC_BY_TITLE.find(([re]) => re.test(m.title ?? ""))?.[1] ?? null;
    const s = (m.meta as { type?: string }).type === "bug" ? -0.6 : (m.meta as { type?: string }).type === "idea" ? -0.1 : 0;
    await db.update(signals).set({
      topicId: key ? topicId[key]! : null, topicSource: key ? "ai" : null, topicScore: key ? 0.8 : null, sentiment: s,
      aspects: key ? [{ t: topicId[key]!, s }] : [], embeddedAt: m.at, readAt: m.at,
    }).where(eq(signals.id, m.id));
  }
  return rows.length + mirrored.length;
}
