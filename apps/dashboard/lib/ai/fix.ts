import "server-only";
import { isCloud } from "@/lib/tier";
import { aistackChat, aistackConfigured, AISTACK_MODEL } from "@/lib/ai/aistack";
import { runAiScoped } from "@/lib/ai/scope";
import type { FixChat } from "@/lib/fix/write";

// The model behind "Fix with AI" (lib/fix/write.ts). Cloud only. The prompts
// hold the customer's source code, so they never go to the backup AI server,
// whatever the workspace chose for feedback text. When the main one is down,
// the request goes to a person.
export const FIX_MODEL = AISTACK_MODEL;
export const fixConfigured = (): boolean => isCloud() && aistackConfigured();
export const fixChat: FixChat = (prompt, { guard: g, ...o }) =>
  runAiScoped({ noFallback: true }, () => aistackChat(prompt, { ...o, guard: g, scope: "crumb/ai/fix" }));
