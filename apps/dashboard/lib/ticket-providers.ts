// The trackers a request can be linked to. Client-safe.
import { errorMessage } from "./action-error";

export type TicketProvider = "linear" | "jira" | "github" | "azure_devops" | "servicenow";

export const PROVIDER_NAMES: Record<TicketProvider, string> = {
  linear: "Linear",
  jira: "Jira",
  github: "GitHub",
  azure_devops: "Azure DevOps",
  servicenow: "ServiceNow",
};

// What a ticket's target is called in each tracker.
export const TARGET_NAMES: Record<TicketProvider, string> = {
  linear: "Team",
  jira: "Project",
  github: "Repository",
  azure_devops: "Project",
  servicenow: "Table",
};

/** What went wrong with a ticket, in words. */
export function ticketError(code: string, provider: TicketProvider): string {
  const name = PROVIDER_NAMES[provider];
  switch (code) {
    case "missing_title":          return "Title is required.";
    case "linear_not_connected":
    case "jira_not_connected":
    case "github_not_connected":
    case "azure_devops_not_connected":
    case "servicenow_not_connected": return `${name} isn't connected on this workspace.`;
    case "no_team":                return "Pick a team first.";
    case "no_project":             return "Pick a project first.";
    case "no_repo":                return "Pick a repository first.";
    case "already_linked":         return "That ticket is already linked to this request.";
    case "provider_create_failed": return `${name} didn't create the ticket. Check the integration's permissions and try again.`;
    case "provider_list_failed":   return `Couldn't load targets from ${name}.`;
    case "targets_timeout":        return `${name} took too long to answer.`;
    case "plan_required":          return "Your plan doesn't include tracker tickets. An admin can upgrade in Settings under Billing.";
    case "not_configured":         return "AI drafting isn't configured on this deployment.";
    case "not_entitled":           return "Your plan doesn't include AI drafts.";
    case "draft_failed":           return "The AI didn't return a usable draft. Try again, or write the ticket yourself.";
    case "draft_timeout":          return "The AI took too long to answer. Try again, or write the ticket yourself.";
    // ai_cap_reached reads as everywhere else (errorMessage).
    case "linear_revoked":
    case "jira_revoked":
    case "github_revoked":         return "That integration was disconnected. Reconnect it in Settings → Connections.";
    case "forbidden":              return "Your role can't create tickets.";
    default:                       return errorMessage(code);
  }
}
