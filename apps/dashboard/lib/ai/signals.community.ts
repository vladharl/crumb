import "server-only";

// Community-edition stub for lib/ai/signals.ts. Signals AI is Cloud only, so
// self-host stores and counts signals but never sends them to a model.

export const SIGNALS_MODEL = "none";
export type ReadInput = { id: string; text: string; lang: string | null };
export type ReadOutput = { id: string; sentiment: number; aspects: Array<{ topic: string; sentiment: number }>; gist: string | null };
export type TopicName = { name: string; description: string };

export function signalsAiConfigured(): boolean { return false; }
export function parseRead(): ReadOutput[] { return []; }
export function parseTopicName(): TopicName | null { return null; }
export async function readSignals(): Promise<ReadOutput[] | null> { return null; }
export async function nameTopic(): Promise<TopicName | null> { return null; }
