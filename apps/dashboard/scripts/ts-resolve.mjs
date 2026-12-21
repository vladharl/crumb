// Lets `node --experimental-strip-types` run scripts that import app modules
// written without file extensions (import "./protocol"): a relative import
// that is not found is tried again with ".ts". Used by scripts/line-eval.mts.
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (e) {
    if (e?.code === "ERR_MODULE_NOT_FOUND" && /^\\.\\.?\\//.test(spec) && !/\\.[cm]?[jt]s$/.test(spec)) return next(spec + ".ts", ctx);
    throw e;
  }
}`));
