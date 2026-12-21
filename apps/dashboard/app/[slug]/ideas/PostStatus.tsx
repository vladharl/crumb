import type { Locale } from "@/lib/i18n/locales";
import { publicStrings } from "@/lib/i18n/public";

// Item statuses as the portal names them. Internal ones (review, duplicate)
// read as plain open or merged, so the portal never says a teammate is looking
// at it (lib/portal/config PORTAL_STATUS, in the visitor's language).
const KEY: Record<string, "open" | "planned" | "progress" | "shipped" | "closed" | "merged"> = {
  open: "open", review: "open", planned: "planned", progress: "progress", shipped: "shipped",
  declined: "closed", deferred: "closed", duplicate: "merged", resolved: "closed",
};

export function PostStatus({ status, locale = "en" }: { status: string; locale?: Locale }) {
  const label = publicStrings(locale).status[KEY[status] ?? "open"];
  const tone = ["planned", "progress", "shipped"].includes(status) ? status : "";
  return <span className={`portal-status ${tone}`}>{label}</span>;
}
