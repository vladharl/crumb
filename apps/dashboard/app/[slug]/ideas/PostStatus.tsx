import { PORTAL_STATUS } from "@/lib/portal/config";

export function PostStatus({ status }: { status: string }) {
  const label = PORTAL_STATUS[status] ?? "Open";
  const tone = ["planned", "progress", "shipped"].includes(status) ? status : "";
  return <span className={`portal-status ${tone}`}>{label}</span>;
}
