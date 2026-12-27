// A server action can start on one page and reach the server when the person
// is already on the next one: a map edit saved on the way out, Undo in a toast.
// Next then hands it to the first place in its manifest that holds the action.
// /api/mcp imports most actions and sorts first, but a route handler can't run
// one. It answered 401, and Next told the browser that all was well, so the
// change was lost without a word. This puts pages before route handlers, and
// pages with a fixed address before the ones with a part like [shortId].

const MANIFEST = /server-reference-manifest\.json$/;

const rank = worker => (worker.endsWith("/page") ? (worker.includes("[") ? 1 : 0) : 2);

/** The manifest's text with each action's workers in that order. */
export function pageFirst(json) {
  const manifest = JSON.parse(json);
  for (const runtime of ["node", "edge"]) {
    for (const action of Object.values(manifest[runtime] ?? {})) {
      action.workers = Object.fromEntries(Object.entries(action.workers).sort(([a], [b]) => rank(a) - rank(b)));
    }
  }
  return JSON.stringify(manifest);
}

export class PageFirstActions {
  apply(compiler) {
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap("PageFirstActions", compilation => {
      compilation.hooks.processAssets.tap(
        // Next writes the manifest at OPTIMIZE_HASH.
        { name: "PageFirstActions", stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_HASH + 1 },
        assets => {
          for (const name of Object.keys(assets)) {
            if (MANIFEST.test(name)) compilation.updateAsset(name, new sources.RawSource(pageFirst(assets[name].source().toString())));
          }
        },
      );
    });
  }
}
