// Plain-language text for the error codes server actions (and the mutation
// cores behind them) return as { ok: false, error }, so a failed write tells
// people what happened instead of failing silently or showing a raw code.
// Client-safe: no server imports.

const FALLBACK = "Something went wrong. Please try again.";

export function errorMessage(code: string | undefined | null): string {
  // Some actions already return a sentence written for people (compose,
  // help, a few settings forms). Codes never contain spaces, so show those as-is.
  if (code && /\s/.test(code)) return code;
  switch (code) {
    case "network":               return "Crumb didn't answer, so check your connection and try again.";
    case "new_version":           return "Crumb has a new version. Copy anything you typed, then reload the page.";
    case "forbidden":             return "You don't have permission to do that.";
    case "bad_value":             return "That value doesn't fit this field.";
    case "admin_only":            return "Only workspace admins can do that.";
    case "not_found":             return "We couldn't find that. It may have been deleted.";
    case "no_item":
    case "no_items":              return "Nothing was selected.";
    case "too_many_items":        return "Select up to 50 at a time.";
    case "bad_status":            return "That status isn't allowed.";
    case "bad_type":              return "That type isn't allowed.";
    case "bad_assignee":
    case "not_a_member":          return "That assignee isn't in this workspace.";
    case "bad_initiative":        return "That roadmap item isn't in this workspace.";
    case "no_initiatives":        return "Create a roadmap item first.";
    case "no_suggestion":         return "There's no suggestion to accept.";
    case "reason_required":       return "Add a short reason first.";
    case "bad_owner":             return "Pick a teammate in this workspace as the owner.";
    case "parent_loop":           return "That parent sits under this account already. Pick another.";
    case "bad_level":             return "Pick parent group, billing account or location.";
    case "empty":                 return "Write a message first.";
    case "title_required":
    case "missing_title":         return "Add a title first.";
    case "name_required":         return "Give it a name first.";
    case "nothing_shipped":       return "Nothing moved to Shipped since the last entry.";
    case "name_too_long":         return "That name is too long.";
    case "description_too_long":  return "That description is too long.";
    case "already_decided":       return "This was already handled.";
    case "already_closed":        return "This request is already closed.";
    case "same_item":             return "A request can't be merged into itself.";
    case "target_is_duplicate":   return "That request is already merged into another one. Merge into that one instead.";
    case "not_merged":            return "This request isn't merged into anything.";
    case "ticket_ref_invalid":    return "Paste a Linear, Jira or GitHub issue URL. A bare key like ENG-42 works when only one of Linear and Jira is connected.";
    case "ticket_not_found":      return "The tracker couldn't find that ticket, or Crumb can't see it.";
    case "jira_other_site":       return "That ticket is on another Jira site than the one connected.";
    case "already_linked":        return "That ticket is already linked to this request.";
    case "no_fix_repo":           return "Pick a default GitHub repository first.";
    case "no_fix_workflow":       return "The repository doesn't have the Crumb fix workflow yet.";
    case "fix_workflow_changed":  return "The fix workflow in the repository isn't the one Crumb ships now. Copy it again and keep your own parts.";
    case "fix_workflow_secrets":  return "Take secrets and extra permissions out of your parts of the fix workflow.";
    case "fix_workflow_unpinned": return "Give each action in your parts of the fix workflow its full commit id.";
    case "unprotected_main":      return "The default branch needs a ruleset that requires a pull request, an approval and a status check.";
    case "needs_approval":        return "The default branch on GitHub asks for an approval, so nothing can ship without one.";
    case "ship_not_filled_in":    return "Fill in CHECK, DEPLOY and HEALTH in the repository's crumb-fix.yml first.";
    case "fix_running":           return "A fix for this request is already running.";
    case "fix_own":               return "You started this fix, so someone else has to approve it.";
    case "fix_github":            return "GitHub didn't answer. Try again in a moment.";
    case "provider_fetch_failed": return "The tracker didn't answer. Try again in a moment.";
    case "rate_limited":          return "Too many attempts at once. Wait a moment and try again.";
    // Cloud only (the cap is a plan's). "Check", not "raise": Growth, the top
    // plan, has nothing bigger to move to in Billing.
    case "ai_cap_reached":        return "You've reached this month's AI usage limit. It resets on the 1st. An admin can check your plan's limit under Settings → Billing.";
    case "ai_off_source":         return "An admin turned AI off for the source this came from.";
    case "not_entitled":          return "This isn't available on your workspace.";
    case "plan_required":         return "Your current plan doesn't include this.";
    case "not_configured":        return "This isn't set up on this deployment.";
    case "draft_failed":          return "Couldn't write a draft. Try again, or write it yourself.";
    case "translate_failed":      return "Couldn't translate that. Try again.";
    case "bad_input":             return "Something in the form isn't valid. Check it and try again.";
    case "channel_not_set_up":    return "That tool isn't set up yet. An admin can add it in Tell customers, Message many customers, Set up.";
    case "nobody_to_tell":        return "Nobody is linked to that request yet.";
    case "bad_rate":              return "Pick a rate from 1 to 6,000 a minute.";
    case "bad_braze_url":         return "Use your Braze REST endpoint, like https://rest.iad-01.braze.com.";
    case "bad_subdomain":         return "Use your Marketing Cloud subdomain, the part before .auth.marketingcloudapis.com.";
    case "bad_event":             return "Name the event.";
    case "key_required":          return "Paste the key.";
    case "bad_locale":            return "Pick one of the listed languages.";
    default:                      return FALLBACK;
  }
}
