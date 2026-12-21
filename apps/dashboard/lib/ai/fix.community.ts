import "server-only";
import type { FixChat } from "@/lib/fix/write";

// Community-edition stub for lib/ai/fix.ts: no "Fix with AI" on self-host.
export const FIX_MODEL = "";
export const fixConfigured = (): boolean => false;
export const fixChat: FixChat = async () => null;
