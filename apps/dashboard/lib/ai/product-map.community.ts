import "server-only";
import type { DraftTheme } from "@/lib/product-map-parse";

// Community-edition stub for lib/ai/product-map.ts, aliased in when
// CRUMB_EDITION != cloud. AI is off on self-host, so the map is built from a
// pasted outline or by hand.

export function productMapAiConfigured(): boolean { return false; }

export type ScanInput = { repo: string; productName: string; readme: string | null; listing: string };
export async function scanRepoMap(_input: ScanInput): Promise<{ themes: DraftTheme[]; warnings: string[] } | null> { return null; }

export type PlaceRequest = { id: string; title: string; summary: string | null };
export type PlaceArea = { id: string; path: string };
export async function placeRequests(_reqs: PlaceRequest[], _areas: PlaceArea[]): Promise<Map<string, string> | null> { return null; }
