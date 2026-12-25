import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// Per-call AI settings that the model client reads without every AI helper
// taking a workspace. withAiBudget (lib/ai/run) and the other metered paths
// run their model calls inside runAiScoped with what takeAi granted.
// workspace: whose call this is, and where its chat calls go. lib/ai/aistack
//   refuses a call without one, so a forgotten scope can't send a customer's
//   text to the wrong model.
// noFallback: never send this call to the backup AI server
//   (workspaces.ai_fallback_disabled).
// background: bulk work nobody watches (the reviewer, reviews and synced
//   tickets, refilled embeddings), which waits behind every live request.
//
// An inner scope adds to the outer one and never loosens it: the workspace
// stays unless the inner scope names one, and noFallback and background stay
// on once they are on.

// "crumb": Crumb's own models. { own }: the server the workspace's admin
// connected, and only that one. No workspace has one yet.
export type OwnEndpoint = { name: "own"; base: string; key: string; model: string; reasoningEffort?: string };
export type AiRoute = "crumb" | { own: OwnEndpoint };
export type AiScope = { workspace?: { id: string; route: AiRoute }; noFallback?: boolean; background?: boolean };

const store = new AsyncLocalStorage<AiScope>();

export function runAiScoped<T>(scope: AiScope, fn: () => Promise<T>): Promise<T> {
  const outer = store.getStore();
  return store.run({
    workspace: scope.workspace ?? outer?.workspace,
    noFallback: !!(scope.noFallback || outer?.noFallback),
    background: !!(scope.background || outer?.background),
  }, fn);
}

export function aiScope(): AiScope | undefined {
  return store.getStore();
}

// The one place that says where a workspace's AI calls go.
export function scopeOf(ws: { id: string; aiFallbackDisabled: boolean }): AiScope {
  return { workspace: { id: ws.id, route: "crumb" }, noFallback: ws.aiFallbackDisabled };
}
