import "server-only";
import { isCloud } from "@/lib/tier";
import { aistackChat, aistackConfigured, AISTACK_MODEL } from "@/lib/ai/aistack";
import type { FixChat } from "@/lib/fix/write";

// The model behind "Fix with AI" (lib/fix/write.ts). Cloud only.
export const FIX_MODEL = AISTACK_MODEL;
export const fixConfigured = (): boolean => isCloud() && aistackConfigured();
export const fixChat: FixChat = (prompt, { guard: g, ...o }) => aistackChat(prompt, { ...o, guard: g, scope: "crumb/ai/fix" });
