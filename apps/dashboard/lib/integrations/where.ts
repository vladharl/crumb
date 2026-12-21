// Which Settings page holds a provider's card. Tools that bring feedback in
// live in Sources; the rest (trackers, CRMs, alerts) in Integrations.
const SOURCE_PROVIDERS = new Set(["slack", "discord", "intercom", "zendesk", "freshdesk", "freshchat", "gong", "pendo", "qualtrics"]);

export function settingsPathFor(provider: string): "/settings/sources" | "/settings/integrations" {
  return SOURCE_PROVIDERS.has(provider) ? "/settings/sources" : "/settings/integrations";
}
