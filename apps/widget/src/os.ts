// The device's real OS version, for the request's and the replay's device
// line. Every browser's user agent says macOS 10.15.7 and Windows 10 whatever
// the machine runs, and Chrome's says Android 10. Chrome, Edge and Opera give the real version here, on
// https pages; Safari and Firefox don't, and then nothing is sent.

type UaHints = { platform?: string; getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }> };

export function osLabel(platform: string | undefined, version: string | undefined): string | undefined {
  const v = /^\d+(\.\d+)*$/.test(version ?? "") ? version! : "";
  const major = parseInt(v, 10);
  if (!major) return undefined;
  if (platform === "macOS" || platform === "Android") return `${platform} ${v.replace(/(\.0)+$/, "")}`;
  // Windows 11 reports 13 and up, Windows 10 reports 1 to 10:
  // learn.microsoft.com/microsoft-edge/web-platform/how-to-detect-win11
  if (platform === "Windows") return major >= 13 ? "Windows 11" : major <= 10 ? "Windows 10" : undefined;
  return undefined;
}

let os: string | undefined;

/** Ask once, early: the answer is async and a submission doesn't wait for it. */
export async function readOs(): Promise<void> {
  try {
    const ua = (navigator as Navigator & { userAgentData?: UaHints }).userAgentData;
    os = osLabel(ua?.platform, (await ua?.getHighEntropyValues?.(["platformVersion"]))?.platformVersion);
  } catch { /* refused by the browser or the page's policy: no version */ }
}

export function currentOs(): string | undefined {
  return os;
}
