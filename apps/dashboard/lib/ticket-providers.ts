// The trackers a request can be linked to. Client-safe.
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
