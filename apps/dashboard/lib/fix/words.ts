// Why a fix went to a person, for the request's card and Needs you. Client-safe.
import type { PeopleWhy } from "./rules";

export function whyText(why: string | null): string {
  switch (why as PeopleWhy | "tests" | "ship" | "undone" | "stuck" | "turned_down" | null) {
    case "too_big":   return "The fix is bigger than 20 changed lines or 2 files";
    case "sensitive": return "It touches code that a person should change";
    case "unsure":    return "The AI wasn't sure enough to change the code";
    case "no_code":   return "No code matches this request";
    case "no_test":   return "The AI couldn't write a test that proves the fix";
    case "tests":     return "The change didn't pass the tests or the security scan";
    case "ship":      return "The deploy failed, so the change was taken back";
    case "undone":    return "The app had errors after the deploy, so the change was taken back";
    case "stuck":     return "It didn't ship as planned. Someone should look now";
    case "turned_down": return "A teammate turned it down";
    default:          return "The fix couldn't be finished";
  }
}
