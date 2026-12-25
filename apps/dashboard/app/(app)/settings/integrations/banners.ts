import type { OAuthProvider } from "@/lib/integrations/state";

// What a callback's ?{provider}={code} means, in words. `operator` is the next
// step for whoever runs the server, added on self-host only: Cloud admins
// can't change Crumb's own app credentials.
export type BannerCopy = { kind: "ok" | "err"; text: string; operator?: string };

// Every callback's session check (lib/integrations/callback.ts), and the
// failures each OAuth provider shares.
const SESSION_BANNER: Record<string, BannerCopy> = {
  error_wrong_workspace: { kind: "err", text: "You're signed in to a different workspace than the one that started this connection. Switch workspaces and connect again." },
  error_forbidden:       { kind: "err", text: "Only workspace admins can finish connecting an integration." },
  error_bad_state:       { kind: "err", text: "This connection couldn't be verified, or it took too long. Start it again from this page." },
  error_workspace_gone:  { kind: "err", text: "This workspace couldn't be found while finishing the connection." },
};

export const SLACK_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:                  { kind: "ok",  text: "Slack connected. Teammates can now choose Slack for their alerts in their notification settings." },
  error_missing_params:       { kind: "err", text: "Slack didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed:      { kind: "err", text: "Slack didn't accept the connection. Please try again.", operator: "If it keeps failing, check the Slack app's client secret and scopes." },
  error_team_already_connected: { kind: "err", text: "That Slack workspace is already connected to another Crumb workspace. Disconnect it there first." },
};

export const LINEAR_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:             { kind: "ok",  text: "Linear connected. To send a request there, open it and click Create ticket." },
  error_missing_params:  { kind: "err", text: "Linear didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed: { kind: "err", text: "Linear didn't accept the connection. Please try again.", operator: "If it keeps failing, check the Linear app's client secret and redirect URL." },
};

export const JIRA_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:               { kind: "ok",  text: "Jira connected. To send a request there, open it and click Create ticket." },
  connected_no_sync:       { kind: "ok",  text: "Jira connected, but status sync couldn't be set up. Reconnect to try again. Creating tickets works." },
  pick_site:               { kind: "ok",  text: "Jira connected. Your Atlassian login reaches more than one Jira site, so choose the one this workspace uses below." },
  error_missing_params:    { kind: "err", text: "Jira didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed:   { kind: "err", text: "Atlassian didn't accept the connection. Please try again.", operator: "If it keeps failing, check the Atlassian app's client secret and callback URL." },
  error_resources_failed:  { kind: "err", text: "Couldn't find your Jira site after connecting. Check that your Atlassian login can reach at least one Jira site." },
  error_no_resources:      { kind: "err", text: "Your Atlassian login can't reach any Jira site. Connect with an account that can." },
};

export const GITHUB_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:           { kind: "ok",  text: "GitHub connected. You can now create issues from any request." },
  error_missing_params:{ kind: "err", text: "GitHub didn't send back everything Crumb needs. Please try again." },
  error_meta_failed:   { kind: "err", text: "Crumb couldn't read that GitHub installation. Please try again.", operator: "If it keeps failing, check the GitHub App's private key." },
  connected_pick:      { kind: "ok",  text: "GitHub connected. Choose the repositories this workspace uses." },
  error_install_taken: { kind: "err", text: "Another Crumb workspace connected this GitHub account. Please try again.", operator: "Sharing an account between workspaces needs the GitHub App's client ID and secret, with user authorization during installation turned on." },
  error_no_admin_repos: { kind: "err", text: "Another Crumb workspace uses this GitHub account. To use it here too, you need admin access on GitHub to at least one of its repositories." },
  error_not_owner:     { kind: "err", text: "GitHub couldn't confirm you can access that installation. Start again from this page, and if the app was installed before, reinstall it.", operator: "This check needs the GitHub App's client ID and secret, with user authorization during installation turned on." },
  // GitHub's setup_action=request: a member asked an organization owner to install the app.
  error_request:       { kind: "ok",  text: "GitHub sent your install request to an organization owner. Once they approve it, connect again from this page." },
};

export const DISCORD_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:            { kind: "ok",  text: "Discord connected. Choose the forums and channels Crumb reads below." },
  error_missing_params: { kind: "err", text: "Discord didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed:{ kind: "err", text: "Crumb couldn't finish connecting to Discord. Please try again.", operator: "If it keeps failing, check DISCORD_CLIENT_SECRET and that the redirect URL is listed on the Discord app's OAuth2 page." },
  error_install_taken:  { kind: "err", text: "That Discord server is already connected to another Crumb workspace." },
};

export const ZENDESK_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:             { kind: "ok",  text: "Zendesk connected. The first sync is running." },
  error_missing_params:  { kind: "err", text: "Zendesk didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed: { kind: "err", text: "Zendesk didn't accept the connection. Please try again.", operator: "If it keeps failing, check ZENDESK_CLIENT_SECRET and the client's redirect URL." },
  error_not_offered:     { kind: "err", text: "Zendesk can't be connected right now." },
  error_not_admin:       { kind: "err", text: "Zendesk only lets admins export tickets. Ask a Zendesk admin to sign in here." },
};

export const CRM_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:             { kind: "ok",  text: "CRM connected. Accounts are syncing to Customers. ARR syncs from the field chosen below, and manually set ARR is never overwritten." },
  error_missing_params:  { kind: "err", text: "The CRM didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed: { kind: "err", text: "The CRM didn't accept the connection. Please try again.", operator: "If it keeps failing, check the CRM app's client secret and redirect URL." },
};

// The banner for a callback result, or null. A code with no copy (whatever a
// provider put in its own `error`) never reaches the page as-is.
export function bannerFor(map: Record<string, BannerCopy>, code: string | undefined, name: string, cloud: boolean): BannerCopy | null {
  if (!code) return null;
  const b: BannerCopy = map[code] ?? {
    kind: "err",
    text: code === "error_access_denied"
      ? `Connecting ${name} was cancelled, so nothing changed.`
      : `${name} didn't finish connecting. Please try again.`,
  };
  return { kind: b.kind, text: !cloud && b.operator ? `${b.text} ${b.operator}` : b.text };
}

const BY_PROVIDER: Record<OAuthProvider, { map: Record<string, BannerCopy>; name: string }> = {
  slack: { map: SLACK_BANNER, name: "Slack" },
  linear: { map: LINEAR_BANNER, name: "Linear" },
  jira: { map: JIRA_BANNER, name: "Jira" },
  github: { map: GITHUB_BANNER, name: "GitHub" },
  discord: { map: DISCORD_BANNER, name: "Discord" },
  zendesk: { map: ZENDESK_BANNER, name: "Zendesk" },
  hubspot: { map: CRM_BANNER, name: "HubSpot" },
  salesforce: { map: CRM_BANNER, name: "Salesforce" },
};

// Why a connection started from the get started guide failed, or null when it
// worked: the guide shows that itself.
export function connectProblem(provider: OAuthProvider, code: string | undefined, cloud: boolean): string | null {
  const { map, name } = BY_PROVIDER[provider];
  const b = bannerFor(map, code, name, cloud);
  return b?.kind === "err" ? b.text : null;
}
