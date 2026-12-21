// A report the mobile SDK queued offline: how much later it arrived, when that
// is more than a few minutes ("Written offline, sent 3 hours later").
export function sentLater(writtenAt: string | undefined, createdAt: Date | string): string | null {
  if (!writtenAt) return null;
  const w = Date.parse(writtenAt);
  const c = new Date(createdAt).getTime();
  if (!Number.isFinite(w) || !Number.isFinite(c)) return null;
  const min = Math.round((c - w) / 60_000);
  if (min < 5) return null;
  const [n, unit] = min < 60 ? [min, "minute"] : min < 48 * 60 ? [Math.round(min / 60), "hour"] : [Math.round(min / 1440), "day"];
  return `Written offline, sent ${n} ${unit}${n === 1 ? "" : "s"} later`;
}
