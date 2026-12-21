#!/usr/bin/env node
// A fake AI server for trying Signals topics locally. It is NOT a model: it
// knows a few product concepts in six languages (enough for the reviews in
// signals-standin.mjs) and answers the two Signals prompts from them.
//
//   node scripts/signals-ai-stub.mjs 4798
//   CRUMB_TIER=cloud AISTACK_BASE_URL=http://127.0.0.1:4798/v1 AISTACK_API_KEY=x pnpm dev
//
// /v1/embeddings       one strong dimension per concept found, plus hashed
//                      words, so the same complaint in two languages lands
//                      close together, as a multilingual model would place it.
// /v1/chat/completions the Signals "read" prompt (sentiment, aspects, gist)
//                      and the "name this topic" prompt. Anything else gets {}.

import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 4798);
const DIM = 1024;

const CONCEPTS = {
  login:   { re: /log ?in|sign ?in|password|iniciar sesi|anmeld|connexion|entrar na conta/i, name: "Login crashes", s: -0.9, gist: "The app crashes when signing in" },
  crash:   { re: /crash|closes|se cierra|absturz|plante|fecha sozinho/i, name: "Crashes", s: -0.9, gist: "The app crashes" },
  battery: { re: /battery|akku|gets hot/i, name: "Battery drain", s: -0.6, gist: "The app drains the battery" },
  sync:    { re: /sync|synchronisation|同期/i, name: "Slow sync", s: -0.4, gist: "Sync is very slow" },
  dark:    { re: /dark mode|modo oscuro|white screen/i, name: "Dark mode", s: 0.1, gist: "Would love a dark mode" },
  price:   { re: /expensive|caro|price/i, name: "Pricing", s: -0.6, gist: "Too expensive for what it offers" },
  praise:  { re: /love|best app|clean and fast|muito bom|praktisch|super appli|übersichtlich|saves me time/i, name: "Praise", s: 0.9, gist: "Very good, uses it every day" },
  onboard: { re: /onboarding/i, name: "Onboarding", s: -0.3, gist: "Onboarding is confusing" },
  widget:  { re: /widget/i, name: "Widget", s: 0.2, gist: "About the widget" },
};
const KEYS = Object.keys(CONCEPTS);
const conceptsOf = (t) => KEYS.filter(k => CONCEPTS[k].re.test(t));

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return Math.abs(h); }

function embed(text) {
  const v = new Float64Array(DIM);
  const cs = conceptsOf(text);
  cs.forEach(k => { v[KEYS.indexOf(k)] += 3; });
  for (const w of String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) v[32 + (hash(w) % (DIM - 32))] += 0.35;
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  return Array.from(v, x => x / n);
}

function read(prompt) {
  const topics = [...prompt.matchAll(/^- (.+)$/gm)].map(m => m[1]).filter(t => t !== "(none yet)");
  const items = [...prompt.split("Feedback:")[1]?.matchAll(/^(\d+)\. \[([^\]]*)\] (.*)$/gm) ?? []];
  return items.map(([, i, lang, text]) => {
    const cs = conceptsOf(text);
    const s = cs.length ? cs.reduce((a, k) => a + CONCEPTS[k].s, 0) / cs.length : 0;
    const a = topics.filter(t => cs.some(k => t.toLowerCase().includes(CONCEPTS[k].name.toLowerCase().split(" ")[0].toLowerCase())))
      .slice(0, 3).map(t => ({ t, s: Math.round(s * 100) / 100 }));
    const g = lang !== "en" && cs.length ? CONCEPTS[cs[0]].gist : "";
    return JSON.stringify({ i: Number(i), s: Math.round(s * 100) / 100, a, g });
  }).join("\n");
}

function name(prompt) {
  const samples = prompt.split("\n").filter(l => /^\d+\. /.test(l));
  const count = {};
  for (const l of samples) for (const k of conceptsOf(l)) count[k] = (count[k] ?? 0) + 1;
  const taken = (prompt.match(/Do not reuse these names: (.*)\./)?.[1] ?? "").toLowerCase();
  const best = Object.entries(count).sort((a, b) => b[1] - a[1]).map(([k]) => k).find(k => !taken.includes(CONCEPTS[k].name.toLowerCase()));
  if (!best) return JSON.stringify({ name: `Other feedback ${samples.length}`, description: "Mixed feedback." });
  return JSON.stringify({ name: CONCEPTS[best].name, description: `Customers write about ${CONCEPTS[best].name.toLowerCase()}.` });
}

const send = (res, body) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
createServer((req, res) => {
  let raw = "";
  req.on("data", c => { raw += c; });
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    if (req.url?.endsWith("/embeddings")) {
      const input = Array.isArray(body.input) ? body.input : [body.input];
      return send(res, { data: input.map((t, index) => ({ index, embedding: embed(t) })) });
    }
    if (req.url?.endsWith("/chat/completions")) {
      const prompt = (body.messages ?? []).map(m => m.content).join("\n");
      const content = prompt.includes("You read customer feedback") ? read(prompt)
        : prompt.includes("Name the shared topic") ? name(prompt) : "{}";
      return send(res, { choices: [{ message: { role: "assistant", content } }] });
    }
    send(res, { ok: true });
  });
}).listen(port, "127.0.0.1", () => console.log(`signals AI stub on :${port}`));
