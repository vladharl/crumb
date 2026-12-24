import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// Per-call AI settings that the model client reads without every AI helper
// taking a workspace. withAiBudget (lib/ai/run) and the other metered paths
// run their model calls inside runAiScoped with the workspace's settings.
// noFallback: never send this call to the backup AI server
// (workspaces.ai_fallback_disabled). background: bulk work nobody watches (the
// reviewer, reviews and synced tickets, refilled embeddings), which waits
// behind every live request in the model queue. A scope inside a background
// one stays background.
// Outside any scope the default applies.
type AiScope = { noFallback: boolean; background?: boolean };

const store = new AsyncLocalStorage<AiScope>();

export function runAiScoped<T>(scope: AiScope, fn: () => Promise<T>): Promise<T> {
  return store.run({ ...scope, background: scope.background ?? store.getStore()?.background }, fn);
}

export function aiScope(): AiScope | undefined {
  return store.getStore();
}
