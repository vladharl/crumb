import { afterEach, describe, expect, it, vi } from "vitest";
import { knownOsVersion, parseUserAgent } from "@/lib/replay/ua";
import { currentOs, osLabel, readOs } from "../../../widget/src/os";

// Every browser's user agent says macOS 10.15.7 on a newer Mac, so requests
// showed a version nobody ran. Without a real version, only "macOS" shows.

const mac = (os: string, rest: string) => `Mozilla/5.0 (Macintosh; Intel Mac OS X ${os}) ${rest}`;

describe("OS version from the user agent", () => {
  it("drops the version every browser reports for a Mac", () => {
    const safari = mac("10_15_7", "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15");
    const chrome = mac("10_15_7", "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36");
    const firefox = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0";
    for (const ua of [safari, chrome, firefox]) expect(parseUserAgent(ua)).toMatchObject({ osName: "macOS", osVersion: null });
    expect(parseUserAgent(safari)).toMatchObject({ browserName: "Safari", browserVersion: "27.0" });
  });

  it("keeps a version that can be real", () => {
    expect(parseUserAgent(mac("10_14_6", "Version/14.1 Safari/605.1.15")).osVersion).toBe("10.14.6");
    expect(knownOsVersion("macOS", "15.6")).toBe("15.6");
    expect(knownOsVersion("iOS", "10.15")).toBe("10.15");
    expect(knownOsVersion("macOS", null)).toBeNull();
  });
});

describe("OS version from the browser's client hints", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names the version", () => {
    expect(osLabel("macOS", "15.6.1")).toBe("macOS 15.6.1");
    expect(osLabel("macOS", "26.0.0")).toBe("macOS 26");
    expect(osLabel("Windows", "15.0.0")).toBe("Windows 11");
    expect(osLabel("Windows", "10.0.0")).toBe("Windows 10");
  });

  it("says nothing when it can't tell", () => {
    for (const [p, v] of [["Windows", "0.3.0"], ["Windows", "11.0.0"], ["macOS", ""], ["macOS", undefined], ["macOS", "<b>"], ["Android", "15.0.0"], [undefined, "15"]] as const) {
      expect(osLabel(p, v)).toBeUndefined();
    }
  });

  it("reads it where the browser has it, and stays quiet where it doesn't", async () => {
    vi.stubGlobal("navigator", { userAgentData: { platform: "macOS", getHighEntropyValues: async () => ({ platformVersion: "15.6.0" }) } });
    await readOs();
    expect(currentOs()).toBe("macOS 15.6");
    vi.stubGlobal("navigator", {}); // Safari, Firefox
    await readOs();
    expect(currentOs()).toBeUndefined();
    vi.stubGlobal("navigator", { userAgentData: { platform: "macOS", getHighEntropyValues: async () => { throw new Error("NotAllowedError"); } } });
    await expect(readOs()).resolves.toBeUndefined();
  });
});
