import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkWorkflow, WORKFLOW_PRINT, workflowPrint } from "@/lib/fix/workflow";

// The workflow customers copy (public/crumb-fix.yml): is a copy still ours, and
// do its own shell steps refuse what they must? The steps run here as they are,
// with real git and a stand-in for GitHub's command line.

const YML = readFileSync(join(__dirname, "../../public/crumb-fix.yml"), "utf8");
const OWN = readFileSync(join(__dirname, "../../../../.github/workflows/crumb-fix.yml"), "utf8");

describe("is it still ours", () => {
  const swap = (from: string, to: string) => { expect(YML).toContain(from); return YML.replace(from, () => to); };

  it("knows the file it ships, and Crumb's own copy", () => {
    expect(workflowPrint(YML)).toBe(WORKFLOW_PRINT);
    expect(checkWorkflow(YML)).toBe("ok");
    expect(checkWorkflow(OWN)).toBe("ok");
    expect(checkWorkflow(YML.replace(/\n/g, "\r\n"))).toBe("ok");
  });
  it("lets a team set its own parts and comments", () => {
    expect(checkWorkflow(swap("  TEST: npm test", "  TEST: |\n    make lint\n    make test"))).toBe("ok");
    expect(checkWorkflow(swap("      - run: npm ci", `      - uses: actions/setup-node@${"a".repeat(40)} # v6\n        with:\n          node-version: 22\n      - run: pnpm i`))).toBe("ok");
    expect(checkWorkflow(swap("name: Crumb fix\n", "# Ours since May\nname: Crumb fix\n"))).toBe("ok");
  });
  it.each([
    ["a bigger limit", 'MAX_LINES: "20"', 'MAX_LINES: "2000"'],
    ["no sender check", "github.event.sender.login == 'crumb-by-localhostlabs[bot]' &&", "true &&"],
    ["publishing without the scan", "needs.scan.result == 'success' && ", ""],
    ["an extra job", "jobs:\n", "jobs:\n  extra:\n    runs-on: ubuntu-latest\n"],
    ["a mark taken out", "      # crumb:end\n", ""],
    ["a third way out of a part", "      - run: npm ci", "      - run: npm ci\n  other:\n    runs-on: ubuntu-latest"],
    ["a variable every job would run", "  TEST: npm test", "  TEST: npm test\n  BASH_ENV: ./x.sh"],
    ["another shell for the tests", "    timeout-minutes: 30\n    # crumb:end", "    timeout-minutes: 30\n    defaults:\n      run:\n        shell: 'true {0}'\n    # crumb:end"],
    ["a moving version of an action", "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803", "actions/checkout@v6"],
  ])("refuses %s", (_n, from, to) => expect(checkWorkflow(swap(from, to))).toBe("changed"));
  it("refuses secrets, more rights and loose versions next to the new code", () => {
    const step = (s: string) => checkWorkflow(swap("      - run: npm ci", s));
    expect(step("      - run: npm ci\n        env:\n          T: ${{ secrets.NPM }}")).toBe("secrets");
    expect(step("      - run: npm ci\n        env:\n          T: ${{ github.token }}")).toBe("secrets");
    expect(step("      - run: npm ci\n        continue-on-error: true")).toBe("secrets");
    expect(step("      - uses: actions/setup-node@v4")).toBe("unpinned");
    expect(step("      - { uses: actions/setup-node@v4 }")).toBe("unpinned");
    expect(step("      - uses: ./.github/setup")).toBe("ok");
  });
});

// ── its steps ────────────────────────────────────────────────

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The script of one step, as GitHub would run it. */
function script(name: string): string {
  const all = YML.split("\n");
  const at = all.findIndex((l) => l.trim() === `- name: ${name}`);
  const run = all.findIndex((l, i) => i > at && /^\s+run: /.test(l));
  const one = all[run]!.match(/run: (?!\|)(.+)$/);
  if (one) return one[1]!;
  const pad = all[run]!.search(/\S/) + 2;
  const out: string[] = [];
  for (const l of all.slice(run + 1)) { if (l.trim() && l.search(/\S/) < pad) break; out.push(l.slice(pad)); }
  return out.join("\n");
}
const GIT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.test", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const git = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", env: { ...process.env, ...GIT } });

function repo(files: Record<string, string>): string {
  const top = mkdtempSync(join(tmpdir(), "crumb-fix-"));
  made.push(top);
  const dir = join(top, "code");
  mkdirSync(join(top, "tmp"), { recursive: true });
  for (const [p, t] of Object.entries(files)) { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), t); }
  git(dir, "init", "-q", "-b", "main"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "start");
  return dir;
}
function diffOf(dir: string, edit: () => void): string {
  edit();
  git(dir, "add", "-A");
  const d = git(dir, "diff", "--cached");
  git(dir, "reset", "-q", "--hard");
  return d;
}
function step(dir: string, name: string, env: Record<string, string>) {
  const out = join(dir, "../out");
  writeFileSync(out, "");
  const r = spawnSync("bash", ["-eo", "pipefail", "-c", script(name)], { cwd: dir, encoding: "utf8", timeout: 50_000, env: { ...process.env, ...GIT, RUNNER_TEMP: join(dir, "../tmp"), GITHUB_OUTPUT: out, MAX_LINES: "20", MAX_FILES: "2", MAX_TEST_LINES: "40", ...env } });
  return { ok: r.status === 0, said: `${r.stdout}${r.stderr}`, out: readFileSync(out, "utf8") };
}
const FENCE = "~~~~~~~";
const issue = (fix: string, test: string | null) => `Crumb wrote this.\r\n\r\n${FENCE}diff\n${fix}${FENCE}\n${test === null ? "" : `\n${FENCE}test\n${test}${FENCE}\n`}`;

const FILES = {
  "src/sum.mjs": "export function sum(a, b) {\n  return a - b;\n}\n",
  "test/sum.test.mjs": 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { sum } from "../src/sum.mjs";\n\ntest("zero", () => assert.equal(sum(0, 0), 0));\n',
  "package.json": '{ "name": "x" }\n',
  "deploy.sh": "echo hi\n",
};
const FIXED = FILES["src/sum.mjs"].replace("a - b", "a + b");
const TESTED = `${FILES["test/sum.test.mjs"]}\ntest("adds", () => assert.equal(sum(1, 2), 3));\n`;
const at = (dir: string, p: string, t: string) => () => writeFileSync(join(dir, p), t);

describe("the rules", () => {
  const check = (fix: (d: string) => () => void, test: ((d: string) => () => void) | null) => {
    const dir = repo(FILES);
    return step(dir, "Check the change", { ISSUE_BODY: issue(diffOf(dir, fix(dir)), test && diffOf(dir, test(dir))) });
  };
  const good = (d: string) => at(d, "src/sum.mjs", FIXED), tested = (d: string) => at(d, "test/sum.test.mjs", TESTED);

  it("passes a small fix with its test", () => {
    const r = check(good, tested);
    expect(r.said).not.toContain("::error::");
    expect(r.out).toMatch(/^base=[0-9a-f]{40}$/m);
  });
  it.each([
    ["no test", good, null, "without a test"],
    ["a big fix", (d: string) => at(d, "src/sum.mjs", FIXED + "// x\n".repeat(30)), tested, "Too big"],
    ["a fix that edits a test", (d: string) => at(d, "test/sum.test.mjs", TESTED), tested, "changes a test"],
    ["a script", (d: string) => at(d, "deploy.sh", "echo bye\n"), tested, "may change"],
    ["a new file", (d: string) => at(d, "src/new.mjs", "1\n"), tested, "existing files"],
    ["a test that drops another test", good, (d: string) => at(d, "test/sum.test.mjs", TESTED.replace(/test\("zero.*\n/, "")), "may only add"],
    ["a very long test", good, (d: string) => at(d, "test/sum.test.mjs", TESTED + "// x\n".repeat(60)), "may only add"],
    ["a test outside the tests", good, (d: string) => at(d, "src/sum.mjs", `${FILES["src/sum.mjs"]}// t\n`), "not in a test file"],
  ])("stops %s", (_n, fix, test, why) => {
    const r = check(fix as typeof good, test as typeof good | null);
    expect(r.ok).toBe(false);
    expect(r.said).toContain(why);
  });
});

describe("the new test", () => {
  const run = (newTest: string, fix = FIXED, TEST = "node --test") => {
    const dir = repo(FILES);
    const env = { TEST, ISSUE_BODY: issue(diffOf(dir, at(dir, "src/sum.mjs", fix)), diffOf(dir, at(dir, "test/sum.test.mjs", newTest))) };
    const before = step(dir, "The new test fails without the fix", env);
    return { before, after: before.ok ? step(dir, "Every test passes with the fix", env) : null };
  };
  it("must fail without the fix and pass with it", () => {
    const r = run(TESTED);
    expect(r.before.ok).toBe(true);
    expect(r.after!.ok).toBe(true);
  });
  it("is refused when it passes either way", () => {
    expect(run(`${FILES["test/sum.test.mjs"]}\ntest("nothing", () => assert.equal(1, 1));\n`).before.said).toContain("proves nothing");
  });
  it("is refused when the fix doesn't make it pass, or it is broken", () => {
    expect(run(TESTED, FIXED.replace("a + b", "a * b")).after!.ok).toBe(false);
    expect(run(`${FILES["test/sum.test.mjs"]}\ntest("oops", () => {\n`).after!.ok).toBe(false);
  });
  it("doesn't take a missing command for a failing test", () => {
    expect(run(TESTED, FIXED, "no-such-command").before.said).toContain("didn't run");
  });
});

describe("shipping", () => {
  // A stand-in for GitHub: `gh` writes down what it is asked, and answers from
  // the files beside it. Waiting takes no time.
  function world(o: { health: string; deploy?: string; watch?: string; merge?: string }) {
    const dir = repo(FILES);
    const bin = join(dir, "../bin");
    mkdirSync(bin);
    const sha = "c".repeat(40);
    writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash
echo "$*" >> "$LOG"
case "$*" in
  "pr merge"*) exit ${o.merge ?? "0"} ;;
  "pr create"*) echo https://github.com/a/b/pull/9 ;;
  *mergeCommit*) echo ${sha} ;;
  *"/runs?"*) echo 77 ;;
  *"/actions/runs/77"*) echo "completed ${o.deploy ?? "success"}" ;;
esac
`);
    writeFileSync(join(bin, "sleep"), "#!/usr/bin/env bash\nexit 0\n");
    // The clock moves half a minute each time someone looks at it.
    writeFileSync(join(bin, "date"), `#!/usr/bin/env bash
[ "$1" = "+%s" ] || exec /bin/date "$@"
n=$(cat "$LOG.clock" 2>/dev/null || echo 0); echo $((n + 30)) > "$LOG.clock"; echo "$n"
`);
    for (const f of ["gh", "sleep", "date"]) chmodSync(join(bin, f), 0o755);
    const env = {
      PATH: `${bin}:${process.env.PATH}`, LOG: join(dir, "../log"), GH_REPO: "a/b", NUMBER: "5", PR_URL: "https://github.com/a/b/pull/8", HEAD_SHA: "d".repeat(40),
      BASE_BRANCH: "main", RUN_URL: "https://run", CHECK: "test", DEPLOY: "deploy.yml", HEALTH: o.health, WATCH_MINUTES: o.watch ?? "0",
    };
    return { dir, sha, go: (name: string, more: Record<string, string> = {}) => step(dir, name, { ...env, ...more }), log: () => (existsSync(env.LOG) ? readFileSync(env.LOG, "utf8") : "") };
  }

  it("reports the check, merges, deploys and says it is live", () => {
    const w = world({ health: "true" });
    for (const s of ["Get ready", "The app is healthy now", "Merge", "Deploy", "Watch the app"]) expect(w.go(s), s).toMatchObject({ ok: true });
    const log = w.log();
    expect(log).toContain(`api repos/a/b/statuses/${"d".repeat(40)} -f state=success -f context=test`);
    const order = ["add-label crumb-fix-shipping", "pr merge", "workflow run deploy.yml --ref main", "add-label crumb-fix-shipped"].map((s) => log.indexOf(s));
    expect(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!))).toBe(true);
  });
  it("ships nothing when it isn't set up, or the app is already broken", () => {
    expect(world({ health: "" }).go("Get ready").ok).toBe(false);
    const w = world({ health: "false" });
    w.go("Get ready");
    expect(w.go("The app is healthy now").said).toContain("already fails");
    expect(w.log()).toBe("");
  });
  it("stops when GitHub won't merge, when the deploy fails, and when errors come later", () => {
    const blocked = world({ health: "true", merge: "1" });
    blocked.go("Get ready");
    expect(blocked.go("Merge")).toMatchObject({ ok: false, out: "" });
    const failed = world({ health: "true", deploy: "failure" });
    failed.go("Get ready");
    expect(failed.go("Deploy").said).toContain("The deploy failed");
    expect(failed.log()).not.toContain("crumb-fix-shipped");
    const down = world({ health: "false", watch: "10" });
    down.go("Get ready");
    expect(down.go("Watch the app").said).toContain("Failed look 3");
  });
  it("takes one bad look as chance", () => {
    // Fails every second time, so never three times in a row.
    const w = world({ health: 'n=$(cat "$RUNNER_TEMP/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$RUNNER_TEMP/n"; [ $((n % 2)) = 1 ]', watch: "10" });
    w.go("Get ready");
    const r = w.go("Watch the app");
    expect(r.ok).toBe(true);
    expect(r.said.match(/Failed look 1/g)!.length).toBeGreaterThan(5);
  });
  it("takes the change back with a pull request, and deploys again", () => {
    const w = world({ health: "true" });
    w.go("Get ready");
    git(w.dir, "init", "-q", "--bare", "../origin.git"); git(w.dir, "remote", "add", "origin", "../origin.git");
    writeFileSync(join(w.dir, "src/sum.mjs"), FIXED); git(w.dir, "commit", "-qam", "fix");
    const bad = git(w.dir, "rev-parse", "HEAD").trim();
    const raw = script("Take the change back").replaceAll("${{ github.run_id }}", "1");
    const r = spawnSync("bash", ["-eo", "pipefail", "-c", raw], { cwd: w.dir, encoding: "utf8", env: { ...process.env, ...GIT, PATH: `${join(w.dir, "../bin")}:${process.env.PATH}`, LOG: join(w.dir, "../log"), RUNNER_TEMP: join(w.dir, "../tmp"), SHA: bad, GH_REPO: "a/b", NUMBER: "5", BASE_BRANCH: "main", RUN_URL: "u", CHECK: "", DEPLOY: "deploy.yml", HEALTH: "true" } });
    expect(r.status, r.stderr).toBe(0);
    expect(git(w.dir, "show", "HEAD:src/sum.mjs")).toBe(FILES["src/sum.mjs"]);
    expect(git(w.dir, "ls-remote", "origin")).toContain("refs/heads/crumb/undo-5-1");
    expect(w.log()).toMatch(/pr merge https:\/\/github.com\/a\/b\/pull\/9[\s\S]*workflow run deploy.yml/);
    expect(w.log()).not.toContain("statuses"); // no check name, nothing reported
  });
});
