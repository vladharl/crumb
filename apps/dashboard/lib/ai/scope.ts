import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// Per-call AI settings that the model client reads without every AI helper
// taking a workspace. withAiBudget (lib/ai/run) and the other metered paths
// run their model calls inside runAiScoped with the workspace's settings.
// noFallback: never send this call to the backup AI server
// (workspaces.ai_fallback_disabled). background: the background reviewer's
// calls (lib/agent), which wait behind every live request in the model queue.
// Outside any scope the default applies.
type AiScope = { noFallback: boolean; background?: boolean };

const store = new AsyncLocalStorage<AiScope>();

export function runAiScoped<T>(scope: AiScope, fn: () => Promise<T>): Promise<T> {
  return store.run(scope, fn);
}

export function aiScope(): AiScope | undefined {
  return store.getStore();
}
