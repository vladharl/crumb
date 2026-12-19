// Shrinks a repository's file list into a listing a small model can read in
// one call: the folders that hold product code (with file counts) and the
// files that usually name a customer-facing surface (pages, routes, screens,
// controllers). Pure, so it is unit-tested without GitHub.

const SKIP_DIR = /(^|\/)(node_modules|\.git|\.next|dist|build|out|coverage|vendor|third_party|\.cache|tmp|fixtures|__snapshots__|__mocks__|__tests__|tests?|spec|e2e|cypress|playwright|migrations?|drizzle|\.github|\.vscode|\.idea|storybook-static|public\/(fonts|images|img|icons))(\/|$)/i;
const SKIP_FILE = /(\.(lock|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|mp4|mov|map|min\.js|snap)$)|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.DS_Store|LICENSE.*)$|(\.(test|spec|stories)\.[a-z]+$)/i;
// Files whose path names a surface customers reach.
const SURFACE = /(^|\/)(page|route|layout|index|screen|view|controller|handler)s?\.[a-z]+$|(^|\/)(pages|routes|screens|views|controllers|handlers|api|endpoints|features|modules)\/[^/]+(\/|$)|\.(vue|svelte|astro)$|_controller\.rb$|views\.py$|urls\.py$/i;

export type RepoListing = { listing: string; files: number; kept: number };

export function condenseTree(paths: string[], maxChars = 12_000): RepoListing {
  const files = paths.filter((p) => !SKIP_DIR.test(p) && !SKIP_FILE.test(p));
  const dirCount = new Map<string, number>();
  for (const f of files) {
    const parts = f.split("/");
    for (let d = 1; d < parts.length && d <= 5; d++) {
      const dir = parts.slice(0, d).join("/") + "/";
      dirCount.set(dir, (dirCount.get(dir) ?? 0) + 1);
    }
  }
  const surfaces = files.filter((f) => SURFACE.test(f));
  const dirs = [...dirCount.entries()].filter(([, n]) => n >= 2).sort(([a], [b]) => a.localeCompare(b));

  const out: string[] = [];
  let used = 0;
  const push = (line: string) => {
    if (used + line.length + 1 > maxChars) return false;
    out.push(line); used += line.length + 1; return true;
  };
  push("# Folders (files inside)");
  for (const [d, n] of dirs) if (!push(`${d} (${n})`)) break;
  push("");
  push("# Pages, routes and screens");
  for (const f of surfaces) if (!push(f)) break;
  return { listing: out.join("\n"), files: paths.length, kept: files.length };
}
