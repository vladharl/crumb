// Product analytics tools Crumb reads cohorts from. Pure: no server imports.

export type AnalyticsProvider = "posthog" | "amplitude";
export const ANALYTICS_PROVIDERS: AnalyticsProvider[] = ["posthog", "amplitude"];
export const ANALYTICS_NAMES: Record<AnalyticsProvider, string> = { posthog: "PostHog", amplitude: "Amplitude" };

// PostHog Cloud regions. Only these hosts get the key, so a typed host can't
// send it anywhere else.
export const POSTHOG_HOSTS = { us: "https://us.posthog.com", eu: "https://eu.posthog.com" } as const;
// Amplitude's REST hosts ("analytics.amplitude.com" is the web app, not the API).
export const AMPLITUDE_HOSTS = { us: "https://amplitude.com", eu: "https://analytics.eu.amplitude.com" } as const;
export type Region = "us" | "eu";

export type AnalyticsConfig = { region?: Region; projectId?: string };

// A cohort as the tool lists it.
export type RemoteCohort = { id: string; name: string; size: number | null };

// Most cohorts a workspace can pull at once. Amplitude counts each download
// against a monthly quota (500 on Growth), and each pull is a daily job.
export const MAX_SELECTED = 20;

// How often a selected cohort is pulled again. Amplitude's quota makes daily
// the right pace there; PostHog has no such quota.
export const REFRESH_MS: Record<AnalyticsProvider, number> = {
  posthog: 60 * 60 * 1000,
  amplitude: 24 * 60 * 60 * 1000,
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const asEmail = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s.length <= 254 && EMAIL.test(s) ? s : null;
};
