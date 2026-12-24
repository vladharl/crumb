import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { zip, files, SDKS, OUT_DIR } from "../../../../sdks/pack.mjs";
import { outputs } from "../../../../sdks/strings.mjs";
import { RESERVED_SLUGS } from "@/lib/provision";

// The download zips on Settings > Install are built from sdks/ by
// `node sdks/pack.mjs`. A source change without a repack fails here.
describe("mobile SDK download zips", () => {
  for (const sdk of Object.keys(SDKS)) {
    it(`crumb-${sdk}.zip matches the sources`, () => {
      const onDisk = readFileSync(join(OUT_DIR, `crumb-${sdk}.zip`));
      expect(onDisk.equals(zip(sdk))).toBe(true);
      const names: string[] = files(sdk);
      expect(names).toContain("README.md");
      expect(names.some(n => /(^|\/)(build|\.build|\.gradle)\//.test(n))).toBe(false);
    });
  }

  it("ships the app wiring and the core for each platform", () => {
    expect(files("ios")).toEqual(expect.arrayContaining(["Package.swift", "Sources/Crumb/Crumb.swift", "Sources/Crumb/CrumbApp.swift"]));
    expect(files("android")).toEqual(expect.arrayContaining([
      "crumb-core/src/main/kotlin/com/crumb/sdk/Crumb.kt", "crumb/src/main/kotlin/com/crumb/sdk/android/CrumbAndroid.kt",
    ]));
    expect(files("react-native")).toEqual(expect.arrayContaining(["src/core.ts", "src/index.ts", "src/screens.tsx", "package.json"]));
    expect(files("flutter")).toEqual(expect.arrayContaining(["pubspec.yaml", "lib/crumb_flutter.dart", "lib/src/core.dart"]));
  });

  it("has the screens' words up to date with the widget (node sdks/strings.mjs)", async () => {
    for (const [path, text] of Object.entries(await outputs())) expect(readFileSync(join(__dirname, "../../../../sdks", path), "utf8") === text, path).toBe(true);
  });

  it("keeps /sdk out of workspace slugs", () => {
    expect(RESERVED_SLUGS.has("sdk")).toBe(true);
  });
});
