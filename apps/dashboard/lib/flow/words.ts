// The checks and stops of lib/flow in plain words. Client-safe.
import type { CheckKey } from "./decide";

export const CHECK_TEXT: Record<CheckKey, string> = {
  repo: "A repository is connected",
  ai: "Crumb AI may read it",
  bug: "It's a bug report",
  words: "It says what goes wrong",
  topic: "No lost data, money, security, legal or safety topic",
  steer: "It doesn't give the AI instructions",
  source: "From a known customer",
  same: "No other fix for the same problem",
  customer: "Within the limit for one customer",
  today: "Within the daily limit",
  paused: "Auto-fix isn't paused",
  dial: "Auto-fix is on",
};

export function stopText(key: string | null, dial?: string): string | null {
  switch (key as CheckKey | "start" | null) {
    case "repo":     return "No repository is connected";
    case "ai":       return "Crumb AI isn't on for this request";
    case "bug":      return "It isn't a bug report";
    case "words":    return "It doesn't say enough";
    case "topic":    return "A person should see this topic first";
    case "steer":    return "It tries to instruct the AI, so a person looks first";
    case "source":   return "Anyone can write there, so a person looks first";
    case "same":     return "The same problem already has a fix on its way";
    case "customer": return "This customer started enough fixes today";
    case "today":    return "The daily limit is reached";
    case "paused":   return "Auto-fix is paused";
    case "dial":     return dial === "watch" ? "Watching only: this would have been fixed" : "Auto-fix is off";
    case "start":    return "The fix couldn't start";
    default:         return null;
  }
}
