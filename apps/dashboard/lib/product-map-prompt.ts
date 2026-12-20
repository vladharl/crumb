// The rules for drawing a product map from a codebase. One source for both
// paths: the prompt a user hands to their own coding agent (copied from the
// map's import dialog), and the system prompt Crumb AI uses for a repo scan.

const RULES = `Rules:
- Map what customers can see and use: screens, pages, routes, settings, public API endpoints, integrations, emails, mobile or desktop apps.
- Leave out build, CI, tests, migrations, internal tooling and shared libraries, unless customers use them directly.
- Group the areas into 3 to 8 themes. Give each theme 2 to 8 areas.
- Name things the way a customer would, in 1 to 3 words: "Invoices", not "InvoiceServiceV2"; "Team settings", not "settings/members".
- Each area belongs to one theme. No duplicates, no "Misc" or "Other".`;

/** For the user's own coding agent (Claude Code, Cursor, Copilot…). Output: a Mermaid mindmap. */
export function agentPrompt(productName: string): string {
  const name = productName.trim() || "the product";
  return `Read this codebase and draw a map of ${name} as customers see it, so we can sort their feedback by product area.

${RULES}
- Themes, then areas. Only when an area is large and has clearly separate parts, add up to 6 sub-areas under it (a third level). Never go deeper.

How to work:
1. Look at the routes or pages, the navigation, the settings screens, the public API and the README.
2. List the customer-facing areas you find, then group them into themes.

Reply with only a Mermaid mindmap in a code block, with ${name} as the root, then themes, then areas (and sub-areas, if any). For example:

\`\`\`mermaid
mindmap
  root((${name}))
    Billing
      Invoices
      Plans and pricing
    Reporting
      Dashboards
      Exports
\`\`\``;
}

/** For Crumb AI's repo scan. Output: one JSON object, with the paths that show each area. */
export function scanSystemPrompt(): string {
  return `You map a software product from its repository, so its team can sort customer feedback by product area.

${RULES}
- Two levels only: themes, then areas.
- For each area, give up to 3 repository paths from the listing that show it exists.
- Use only paths that appear in the listing. If the listing shows too little, return fewer areas rather than guessing.

Reply with one JSON object and nothing else:
{"themes":[{"name":"Billing","areas":[{"name":"Invoices","evidence":["app/invoices/"]}]}]}`;
}
