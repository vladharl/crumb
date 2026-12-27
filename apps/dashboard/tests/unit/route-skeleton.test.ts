import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
// The unit config compiles JSX to React.createElement without importing React.
vi.stubGlobal("React", await import("react"));
const { skeletonFor } = await import("@/components/skeletons/RouteSkeleton");

const root = resolve(__dirname, "../..");
const pages = (dir: string): string[] => !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter(e => e.name === "page.tsx").map(e => join(e.parentPath, e.name).slice(dir.length));

// Only send people on, so nobody waits on them.
const isRedirect = (dir: string, page: string) => /^\s*redirect\(/m.test(readFileSync(join(dir, page), "utf8")) && !/<\w/.test(readFileSync(join(dir, page), "utf8"));

describe("page skeletons", () => {
  const dirs = [join(root, "app/(app)"), join(root, "ee/app/(app)")];
  const all = dirs.flatMap(d => pages(d).filter(p => !isRedirect(d, p)));

  it("finds the pages", () => expect(all.length).toBeGreaterThan(50));

  // Without its own, a page would open with a general skeleton that isn't its shape.
  it.each([...new Set(all)])("%s has its own", page => {
    const path = page.replace(/\/page\.tsx$/, "").replace(/\[\w+\]/g, "x") || "/";
    expect(skeletonFor(path, new URLSearchParams())).not.toBeNull();
  });
});
