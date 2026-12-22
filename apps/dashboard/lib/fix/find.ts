// Which files a request is about, and which parts of them to show the model.
// Plain word matching, no model: it runs over the whole repository, and the
// model then picks from the short list it makes.

export type RepoFile = { path: string; text: string };
export type Candidate = { path: string; score: number; lines: string[] };

const STOP = new Set(("a an and are as at be been but by can cant could did do does doesnt dont for from get gets got had has have he her his how i if in into is isnt it its just "
  + "like me my no not of off on once one only or our out over please same she should so some than that the their them then there these they thing this those to too up us use used using very was wasnt we were "
  + "what when where which while who why will with wont would you your every each after before again also always never still even really see seem seems want need make makes made go goes "
  + "bug fix issue problem wrong broken work works working app page screen button click show shows showing shown display thanks hi hello feature request customer").split(" "));

const stem = (w: string) => (w.length > 5 ? w.replace(/(ing|ed|es|s)$/, "") : w.length > 3 ? w.replace(/s$/, "") : w);

export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

// BM25 over files, with the path and quoted phrases counted extra.
export function rankFiles(files: RepoFile[], request: string, limit = 25): Candidate[] {
  const query = [...new Set(words(request))];
  if (query.length === 0 || files.length === 0) return [];
  const quoted = [...request.matchAll(/["“'‘]([^"”'’\n]{3,60})["”'’]/g)].map((m) => m[1]!.toLowerCase());
  const docs = files.map((f) => {
    const tf = new Map<string, number>();
    const all = words(f.text);
    for (const w of all) tf.set(w, (tf.get(w) ?? 0) + 1);
    return { f, tf, len: all.length, path: new Set(words(f.path)) };
  });
  const avg = docs.reduce((n, d) => n + d.len, 0) / docs.length || 1;
  const idf = new Map(query.map((q) => {
    const n = docs.filter((d) => d.tf.has(q) || d.path.has(q)).length;
    return [q, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))] as const;
  }));
  return docs
    .map(({ f, tf, len, path }) => {
      let score = 0;
      for (const q of query) {
        const t = tf.get(q) ?? 0;
        score += idf.get(q)! * ((t * 2.2) / (t + 1.2 * (0.4 + 0.6 * (len / avg))) + (path.has(q) ? 1.5 : 0));
      }
      const lower = quoted.length ? f.text.toLowerCase() : "";
      for (const p of quoted) if (lower.includes(p)) score += 6;
      return { path: f.path, score, lines: [] as string[] };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((c) => ({ ...c, lines: bestLines(files.find((f) => f.path === c.path)!.text, query, idf, 3) }));
}

function lineScores(text: string, query: string[], idf: Map<string, number>): number[] {
  const q = new Set(query);
  return text.split("\n").map((l) => {
    let s = 0;
    for (const w of new Set(words(l))) if (q.has(w)) s += idf.get(w) ?? 1;
    return s;
  });
}

function bestLines(text: string, query: string[], idf: Map<string, number>, n: number): string[] {
  const lines = text.split("\n");
  return lineScores(text, query, idf)
    .map((s, i) => ({ s, i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => lines[x.i]!.trim().slice(0, 110));
}

export type Excerpt = { path: string; parts: Array<{ from: number; text: string }>; whole: boolean };

// The parts of one file worth reading, at most `budget` characters: the whole
// file when it fits, else the stretches with the most of the request's words.
export function excerpt(file: RepoFile, request: string, budget: number): Excerpt {
  const lines = file.text.split("\n");
  if (file.text.length <= budget) return { path: file.path, parts: [{ from: 1, text: file.text }], whole: true };
  const query = [...new Set(words(request))];
  const scores = lineScores(file.text, query, new Map());
  const W = 18;
  // Score of a line counts toward its neighbours, so a dense stretch wins.
  const near = lines.map((_, i) => {
    let s = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(lines.length - 1, i + W); k++) s += scores[k]! * (1 - Math.abs(k - i) / (W + 1));
    return s + scores[i]!;
  });
  const keep = new Set<number>();
  let used = 0;
  for (const { i } of near.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s)) {
    const add: number[] = [];
    let cost = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(lines.length - 1, i + W); k++) if (!keep.has(k)) { add.push(k); cost += lines[k]!.length + 1; }
    if (add.length === 0) continue;
    if (used + cost > budget) break;
    for (const k of add) keep.add(k);
    used += cost;
  }
  const parts: Excerpt["parts"] = [];
  let prev = -2;
  for (const k of [...keep].sort((a, b) => a - b)) {
    if (k === prev + 1) parts[parts.length - 1]!.text += `\n${lines[k]}`;
    else parts.push({ from: k + 1, text: lines[k]! });
    prev = k;
  }
  return { path: file.path, parts, whole: false };
}
