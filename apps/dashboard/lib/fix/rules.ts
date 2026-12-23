// What an AI-written fix may touch, and how big it may be. Anything past these
// goes to people. Pure, and checked twice: here when Crumb writes the change,
// and again by the customer's own workflow (public/crumb-fix.yml) before it
// opens a pull request.

// Lines added plus lines removed: changing one line counts as two.
export const MAX_CHANGED_LINES = 20;
export const MAX_FILES = 2;

export type PeopleWhy = "too_big" | "sensitive" | "unsure" | "no_code" | "no_test" | "failed";

// Never edited, whatever the size: what runs in CI or at install, what holds
// secrets, and what steers other tools.
const BLOCKED = [
  /(^|\/)\.[^/]+(\/|$)/, // .github, .git, .env, .npmrc, .husky …
  /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|Package\.(swift|resolved)|Podfile(\.lock)?|Gemfile(\.lock)?|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|composer\.(json|lock)|Makefile|Dockerfile[^/]*|docker-compose[^/]*|wrangler\.[a-z]+|vercel\.json)$/i,
  /(^|\/)(CLAUDE|AGENTS|GEMINI)\.md$/i,
  /\.(sh|bash|zsh|ps1|bat|pem|key|p12|entitlements|plist|ya?ml|sql)$/i,
  /(^|\/)(migrations?|drizzle|scripts|ci|deploy|infra|terraform|vendor|node_modules)\//i,
];

// Code where a small mistake is expensive. A person writes these.
const SENSITIVE = /(auth|oauth|login|sign-?in|password|passkey|credential|keychain|secret|token|crypt|billing|payment|checkout|invoice|stripe|permission|entitlement|licen[cs]e|security|privacy|redact|sso|saml|scim|webhook)/i;

const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|css|scss|less|html|swift|kt|java|rb|py|go|rs|php|cs|dart|m|mm|c|cc|cpp|h|ex|exs|astro)$/i;
const NOT_SOURCE = /(^|\/)(tests?|__tests__|spec|e2e|fixtures?|__mocks__|dist|build|out|coverage)\/|\.(test|spec|min|d)\.[a-z]+$|Tests?\.swift$/i;

export const blockedPath = (path: string) => path.startsWith("/") || path.split("/").includes("..") || BLOCKED.some((r) => r.test(path));
// The team's own list: a folder or a file from the top of the repository.
export const offLimits = (path: string, never: readonly string[]) => never.some((n) => path.toLowerCase() === n.toLowerCase() || path.toLowerCase().startsWith(`${n.toLowerCase()}/`));
export const sensitivePath = (path: string) => SENSITIVE.test(path);
export const sourcePath = (path: string) => CODE.test(path) && !NOT_SOURCE.test(path) && !testPath(path) && !blockedPath(path);

// Where a new test may go: a file that already holds tests. Browser tests need
// a running app, so they are left out. The workflow has the same list.
const TEST = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|Tests?\.(swift|java|kt|cs)$|_spec\.rb$/;
const NOT_UNIT = /(^|\/)(e2e[^/]*|fixtures?|__mocks__|helpers?|dist|build|out|coverage)\/|\.(css|scss|less|html|d\.ts)$/i;
export const testPath = (path: string) => CODE.test(path) && TEST.test(path) && !NOT_UNIT.test(path) && !blockedPath(path);
export const MAX_TEST_LINES = 40;

// Lines a small bug fix has no reason to add. `before` is the whole file as it
// was: a link already in it may move, a new one may not arrive.
const RISKY: RegExp[] = [
  /\b(eval|exec|execSync|spawn|spawnSync|system|popen|NSTask)\s*\(|\bnew Function\s*\(|\bProcess\s*\(\s*\)|child_process|\bsubprocess\b/,
  /\bprocess\.env\b|\bos\.environ\b|\bProcessInfo\b/,
  /dangerouslySetInnerHTML|\.innerHTML\s*=|document\.cookie|<script\b/i,
  /[A-Za-z0-9+/]{80,}/,
];

export function riskyAddition(added: string[], before: string): boolean {
  for (const line of added) {
    if (RISKY.some((r) => r.test(line)) && !before.includes(line.trim())) return true;
    for (const url of line.match(/\b(?:https?|wss?|ftp):\/\/[^\s"'`<>)]+/gi) ?? []) if (!before.includes(url)) return true;
  }
  return false;
}

// Lines that stop something: a small bug fix may change one, never drop one.
// A line that only guards against a missing value is ordinary code.
const CHECK = /\b(throw|guard|assert\w*|precondition|require[ds]?|validat\w*|verif\w*|confirm\w*|forbid\w*|denied|deny)\b|^\s*(\}\s*)?(else\s+)?if\b|\breturn\s+("[^"]+"|false|nil|null|None)\s*;?\s*$/i;

export function removesCheck(removed: string[], added: string[]): boolean {
  const n = (lines: string[]) => lines.filter((l) => !/^\s*(\/\/|#|\*)/.test(l) && CHECK.test(l)).length;
  return n(removed) > n(added);
}

// Names the change calls that appear nowhere in the repository: the model made
// them up, or the change needs something a small fix shouldn't add.
// In JavaScript, everyday methods that only read a text, number or list always
// exist, also where a small repository hasn't used them yet.
const JS_BUILTINS = new Set(("toLowerCase toUpperCase toLocaleLowerCase trim trimStart trimEnd startsWith endsWith includes indexOf slice split join padStart padEnd "
  + "length map filter some every find findIndex reduce flat concat toFixed toString localeCompare isArray keys values entries round floor ceil min max abs trunc").split(" "));
const JS_FILE = /\.(m|c)?(j|t)sx?$/;

export function unknownNames(added: string[], everywhere: string, files: string[] = []): string[] {
  const js = files.length > 0 && files.every((f) => JS_FILE.test(f));
  const names = added.flatMap((l) => [...l.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/.*$/g, "").matchAll(/\.([A-Za-z_]\w{2,})/g)].map((m) => m[1]!));
  return [...new Set(names)].filter((n) => !(js && JS_BUILTINS.has(n)) && !new RegExp(`\\b${n}\\b`).test(everywhere));
}
