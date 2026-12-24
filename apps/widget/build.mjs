// `pnpm --filter @crumb/widget build`: widget.js, widget-record.js and talk.js into the
// dashboard's public/. The stylesheet is one string in styles.ts, which
// --minify can't see inside, so minifyCss (unit-tested) runs on it here, once,
// instead of in every customer's browser. `pnpm dev` ships it as written.
import { build, transform } from "esbuild";
import { readFile } from "node:fs/promises";

const bakedCss = {
  name: "baked-css",
  setup(b) {
    b.onLoad({ filter: /[\\/]styles\.ts$/ }, async ({ path }) => {
      const { code } = await transform(await readFile(path, "utf8"), { loader: "ts", format: "esm" });
      const { css, minifyCss } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
      return { loader: "js", contents: `export const css = ${JSON.stringify(minifyCss(css))};` };
    });
  },
};

// The bundles run on customers' pages, so each one names its license (MIT). The
// recorder also carries rrweb's notice, which rrweb's MIT license asks for.
const notice = "/*! Crumb widget. MIT License. Copyright (c) 2026 Localhost Labs LLC. https://github.com/vladharl/crumb/blob/main/apps/widget/LICENSE */";
const rrweb = `/*! Includes rrweb. ${(await readFile("licenses/rrweb.txt", "utf8")).trim()} */`;

const common = { bundle: true, minify: true, format: "iife", target: "es2018", logLevel: "info" };
await build({ ...common, entryPoints: ["src/widget.ts"], outfile: "../dashboard/public/widget.js", banner: { js: notice }, plugins: [bakedCss] });
await build({ ...common, entryPoints: ["src/widget-record.ts"], outfile: "../dashboard/public/widget-record.js", banner: { js: `${notice}\n${rrweb}` } });
await build({ ...common, entryPoints: ["src/talk.ts"], outfile: "../dashboard/public/talk.js", banner: { js: notice } });
