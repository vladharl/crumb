// Lets `node --experimental-strip-types` run scripts that import app modules
// written without file extensions (import "./protocol") or through the "@/"
// alias: an import that is not found is tried again with ".ts". The
// "server-only" marker resolves to nothing. Used by scripts/line-eval.mts and
// scripts/fix-eval.mts.
import { register } from "node:module";

// These scripts call the model for no workspace (lib/ai/aistack isAiTool).
process.env.CRUMB_AI_TOOL = "1";

const root = new URL("../", import.meta.url).href;

register("data:text/javascript," + encodeURIComponent(`
const root = ${JSON.stringify(root)};
export async function resolve(spec, ctx, next) {
  if (spec === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
  const s = spec.startsWith("@/") ? root + spec.slice(2) : spec;
  try { return await next(s, ctx); }
  catch (e) {
    if (e?.code === "ERR_MODULE_NOT_FOUND" && (s !== spec || /^\\.\\.?\\//.test(s)) && !/\\.[cm]?[jt]s$/.test(s)) return next(s + ".ts", ctx);
    if (e?.code === "ERR_UNSUPPORTED_DIR_IMPORT") return next(s + ".ts", ctx).catch(() => next(s + "/index.ts", ctx));
    throw e;
  }
}`));
