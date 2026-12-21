// "bytes=0-1", "bytes=100-", "bytes=-500" → an inclusive range inside the file.
// One range only; anything else (or out of bounds) serves the whole file.
export function byteRange(h: string | null, size: number): { start: number; end: number } | null {
  const m = h?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || size === 0 || (!m[1] && !m[2])) return null;
  let start: number, end: number;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  return start <= end && start < size ? { start, end } : null;
}
