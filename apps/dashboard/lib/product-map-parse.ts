// Turns a pasted product map into themes and areas. Pure, so it runs in the
// browser for the live preview and on the server before anything is saved.
//
// Accepts what a coding agent is likely to hand back:
//   - a Mermaid mindmap (what our prompt asks for),
//   - a Mermaid flowchart / graph (A[Mail] --> B[Search]),
//   - a Markdown outline (# Theme, - Area) or any indented list,
//   - JSON: { themes: [{ name, areas: [{ name }] }] } or nested { name, children }.
// The map keeps three levels: themes, areas and sub-areas. A single top node
// (the product itself) is dropped, and anything deeper than a sub-area is
// left out with a warning.

export type DraftArea = { name: string; evidence?: string[]; subs?: DraftArea[] };
export type DraftTheme = { name: string; areas: DraftArea[]; evidence?: string[] };
export type ParseResult = {
  themes: DraftTheme[];
  format: "mindmap" | "flowchart" | "outline" | "json" | "empty";
  warnings: string[];
};

type Raw = { name: string; children: Raw[]; evidence?: string[] };

const NAME_MAX = 80;

export function cleanName(s: string): string {
  return s
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX);
}

// Mermaid node text: `id((Text))`, `id[Text]`, `id(Text)`, `id{{Text}}`, `id>Text]`, `"Text"` or bare text.
function mermaidLabel(token: string): { id: string; label: string } {
  const t = token.trim();
  const m = t.match(/^([A-Za-z0-9_\-.]*)\s*(\(\(|\(\[|\[\[|\[\(|\{\{|\[|\(|\{|>)(.*?)(\)\)|\]\)|\]\]|\)\]|\}\}|\]|\)|\})\s*$/);
  if (m) return { id: m[1] || cleanName(m[3]!), label: cleanName(m[3]!) };
  return { id: t, label: cleanName(t) };
}

function stripFences(text: string): string {
  const fenced = text.match(/```[a-zA-Z]*\s*\n([\s\S]*?)```/);
  return (fenced ? fenced[1]! : text).replace(/\r\n?/g, "\n");
}

const indentOf = (line: string) => line.replace(/\t/g, "    ").match(/^ */)![0].length;

// Build a forest from (depth, label) lines with any indentation scheme.
function fromIndented(lines: Array<{ indent: number; name: string }>): Raw[] {
  const roots: Raw[] = [];
  const stack: Array<{ indent: number; node: Raw }> = [];
  for (const { indent, name } of lines) {
    if (!name) continue;
    const node: Raw = { name, children: [] };
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    if (stack.length) stack[stack.length - 1]!.node.children.push(node);
    else roots.push(node);
    stack.push({ indent, node });
  }
  return roots;
}

function parseMindmap(body: string): Raw[] {
  const lines = body.split("\n")
    .filter((l) => l.trim() && !/^\s*mindmap\s*$/i.test(l) && !/^\s*%%/.test(l) && !/^\s*::icon\(/.test(l) && !/^\s*:::/.test(l))
    .map((l) => ({ indent: indentOf(l), name: mermaidLabel(l.replace(/:::.*$/, "")).label }));
  return fromIndented(lines);
}

function parseFlowchart(body: string): Raw[] {
  const label = new Map<string, string>();
  const kids = new Map<string, string[]>();
  const hasParent = new Set<string>();
  const order: string[] = [];
  const see = (tok: string) => {
    const { id, label: l } = mermaidLabel(tok);
    if (!label.has(id)) order.push(id);
    if (l && (l !== id || !label.get(id))) label.set(id, l);
    return id;
  };
  for (const raw of body.split("\n")) {
    const line = raw.trim().replace(/;$/, "");
    if (!line || /^(flowchart|graph)\b/i.test(line) || /^(%%|classDef|class |style |linkStyle|click |subgraph|end$|direction )/i.test(line)) continue;
    // Split a chain like A --> B --> C, dropping edge labels (-->|x| and -- x -->).
    const parts = line.split(/\s*(?:-->|---|==>|-\.->|-\.-|--[^-]*?-->|--o|--x)\s*(?:\|[^|]*\|)?\s*/);
    const ids = parts.filter(Boolean).flatMap((p) => p.split(/\s*&\s*/)).map(see);
    for (let i = 0; i + 1 < ids.length; i++) {
      const [from, to] = [ids[i]!, ids[i + 1]!];
      if (from === to) continue;
      kids.set(from, [...(kids.get(from) ?? []), to]);
      hasParent.add(to);
    }
  }
  const build = (id: string, seen: Set<string>): Raw => ({
    name: label.get(id) || id,
    children: (kids.get(id) ?? []).filter((k) => !seen.has(k)).map((k) => build(k, new Set([...seen, k]))),
  });
  return order.filter((id) => !hasParent.has(id)).map((id) => build(id, new Set([id])));
}

function parseOutline(body: string): Raw[] {
  const lines: Array<{ indent: number; name: string }> = [];
  for (const l of body.split("\n")) {
    if (!l.trim()) continue;
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { lines.push({ indent: h[1]!.length - 10, name: cleanName(h[2]!) }); continue; }
    const b = l.match(/^(\s*)(?:[-*+•]|\d+[.)])\s+(.*)$/);
    lines.push({ indent: b ? indentOf(b[1]!) : indentOf(l), name: cleanName((b ? b[2]! : l).replace(/:$/, "")) });
  }
  return fromIndented(lines);
}

function parseJson(body: string): Raw[] | null {
  let v: unknown;
  try { v = JSON.parse(body); } catch { return null; }
  const toRaw = (x: unknown): Raw | null => {
    if (typeof x === "string") return { name: cleanName(x), children: [] };
    if (!x || typeof x !== "object") return null;
    const o = x as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name : typeof o.title === "string" ? o.title : null;
    if (!name) return null;
    const kids = (o.areas ?? o.children ?? o.features ?? []) as unknown[];
    const evidence = Array.isArray(o.evidence) ? o.evidence.filter((e): e is string => typeof e === "string").slice(0, 8) : undefined;
    return { name: cleanName(name), evidence, children: Array.isArray(kids) ? kids.map(toRaw).filter((r): r is Raw => !!r) : [] };
  };
  const o = v as Record<string, unknown>;
  const list = Array.isArray(v) ? v : Array.isArray(o?.themes) ? o.themes : o?.name ? [v] : null;
  return list ? (list as unknown[]).map(toRaw).filter((r): r is Raw => !!r) : null;
}

export function parseMapText(input: string): ParseResult {
  const body = stripFences(input ?? "").trim();
  if (!body) return { themes: [], format: "empty", warnings: [] };
  let format: ParseResult["format"];
  let forest: Raw[];
  const first = body.split("\n").find((l) => l.trim() && !l.trim().startsWith("%%"))?.trim() ?? "";
  const json = /^[[{]/.test(body) ? parseJson(body) : null;
  // `{ themes: [...] }` names its top level, so even one theme is a theme.
  if (json) return normalize(json, "json", !/^\s*\{\s*"themes"/.test(body));
  else if (/^mindmap\b/i.test(first)) { format = "mindmap"; forest = parseMindmap(body); }
  else if (/^(flowchart|graph)\b/i.test(first) || /-->|---/.test(body)) { format = "flowchart"; forest = parseFlowchart(body); }
  else { format = "outline"; forest = parseOutline(body); }
  return normalize(forest, format);
}

// One top node with children is the product itself: drop it. Keep three levels.
export function normalize(forest: Raw[], format: ParseResult["format"], dropRoot = true): ParseResult {
  const warnings: string[] = [];
  let tops = forest;
  if (dropRoot && tops.length === 1 && tops[0]!.children.length > 0) tops = tops[0]!.children;
  let dropped = 0;
  const count = (r: Raw): number => r.children.reduce((n, c) => n + 1 + count(c), 0);
  const themes: DraftTheme[] = [];
  const seenThemes = new Map<string, DraftTheme>();
  for (const t of tops) {
    if (!t.name) continue;
    const key = t.name.toLowerCase();
    const theme = seenThemes.get(key) ?? { name: t.name, areas: [], evidence: t.evidence };
    if (!seenThemes.has(key)) { seenThemes.set(key, theme); themes.push(theme); }
    for (const a of t.children) {
      if (!a.name) continue;
      let area = theme.areas.find((x) => x.name.toLowerCase() === a.name.toLowerCase());
      if (!area) { area = { name: a.name, evidence: a.evidence }; theme.areas.push(area); }
      for (const sub of a.children) {
        if (!sub.name) continue;
        dropped += count(sub);
        area.subs ??= [];
        if (!area.subs.some((x) => x.name.toLowerCase() === sub.name.toLowerCase())) area.subs.push({ name: sub.name, evidence: sub.evidence });
      }
    }
  }
  if (dropped) warnings.push(`${dropped} item${dropped === 1 ? "" : "s"} below the sub-area level ${dropped === 1 ? "was" : "were"} left out. The map keeps areas and two levels of sub-areas.`);
  if (!themes.length) warnings.push("No areas found. Paste a Mermaid mindmap, a flowchart or an indented list.");
  return { themes, format, warnings };
}
