// FAQ content for the in-app Help panel. Authored here as plain data so it ships
// with the app (no CMS, no markdown pipeline). Each item is a question + a short
// answer, with optional keywords (to widen search) and a single deep link into
// the app or docs. Edit freely — the panel renders whatever's here. Answers say
// what the product does today (statuses, who gets emailed and when), so check
// the code before promising more.

export const DOCS_URL = "https://crumb.localhostlabs.net/docs";

// Billing is Crumb Cloud only: self-host has no billing page to link to.
const CLOUD = process.env.NEXT_PUBLIC_CRUMB_EDITION === "cloud";

export type HelpItem = {
  q: string;
  a: string;
  /** Extra search terms not already in the question/answer. */
  keywords?: string;
  /** Optional single "go there" link rendered under the answer. */
  link?: { href: string; label: string };
};

export type HelpGroup = { group: string; items: HelpItem[] };

export const HELP_GROUPS: HelpGroup[] = [
  {
    group: "Getting started",
    items: [
      {
        q: "What do the inbox numbers mean?",
        a: "To answer is every open request where the customer waits for an answer and you own the request, or nobody does. It is the number beside Inbox in the menu and on Home. The list shows yours first, then the ones nobody has taken. Requests a colleague owns are under A colleague's to answer, and the owner menu shows who has what. Answered requests are still open, but your team wrote last. A request closes when you mark it Shipped, Won't ship or Duplicate, or when the customer closes it from the widget.",
        keywords: "loop concept thesis follow-through close closed",
      },
      {
        q: "How do I finish setting up?",
        a: "Get started has two ways, and you can do both. Use Crumb from ChatGPT, Claude, Cursor or another AI assistant, and work by asking it. Or use it in Crumb: it asks where your feedback, revenue and tickets are today and sets who gets new requests. You can skip any question. Home then lists what is left: the widget, your team and your roadmap. An admin finds the same list in Settings → Overview.",
        keywords: "onboarding checklist setup start claude chatgpt cursor assistant mcp",
        link: { href: "/start", label: "Open Get started" },
      },
      {
        q: "How do I jump around quickly?",
        a: "Press ⌘K (Ctrl-K on Windows/Linux) anywhere to open the command palette and jump to any section or settings page.",
        keywords: "command palette shortcut keyboard navigate cmdk",
      },
      {
        q: "How do I invite my team?",
        a: "Settings → Team & roles. Invite teammates by email and choose a role for each.",
        keywords: "members roles permissions invite",
        link: { href: "/settings/team", label: "Manage team & roles" },
      },
    ],
  },
  {
    group: "Inbox",
    items: [
      {
        q: "How do statuses work?",
        a: "Requests move from Open and In review to Planned and In progress, and end as Shipped, Won't ship or Duplicate. Set aside keeps a request open for later. Resolved means the customer closed it themselves from the widget.",
        keywords: "status state open review planned progress shipped declined set aside deferred duplicate resolved closed",
      },
      {
        q: "Who hears about a status change?",
        a: "The customer who sent the request, if it came in through the widget. For requests from other tools or a file, an admin can turn on emails under Settings → Overview. The widget shows them every change, and they're emailed when it moves to Planned, In progress, Shipped, Won't ship or Set aside, unless they've turned those emails off or email isn't set up yet. Customers whose requests were merged into it get the same emails. People following a roadmap item on your public roadmap are emailed when it moves to another column.",
        keywords: "notify notification email customer told follow follower merged duplicate",
      },
      {
        q: "Can I reply to feedback?",
        a: "Yes. Reply on the request, or with Reply on any Inbox row. Customers who wrote in through the widget see your reply there and get it by email, unless they've turned reply emails off. Use Internal note for anything only your team should see.",
        keywords: "reply respond message thread conversation email internal note",
      },
      {
        q: "Can Slack size a request for me?",
        a: "On Crumb Cloud, yes. @mention Crumb on a message in a Slack channel it's been added to, and it answers you privately with the request restated, the account's ARR, similar open requests and the revenue behind them, and a rough T-shirt size read from your connected repo. It only reads (nothing gets filed), answers only your teammates, and says so when it can't size a request.",
        keywords: "slack mention sizing scope arr revenue estimate t-shirt bot app_mention",
        link: { href: "/settings/integrations#slack", label: "Connect Slack" },
      },
      {
        q: "What's the difference between the Inbox and Roadmap items?",
        a: "The Inbox is every request as it comes in. Roadmap items group related requests into something you're deciding on or building, so the roadmap reflects real demand.",
        keywords: "roadmap items initiatives group cluster theme",
      },
    ],
  },
  {
    group: "Accounts",
    items: [
      {
        q: "What are Accounts?",
        a: "Accounts roll feedback up by company, so you can weigh requests by who's asking and by what they pay you. ARR comes from your CRM, or you can set it by hand on any account.",
        keywords: "accounts company customer revenue weight prioritize",
      },
      {
        q: "How does revenue get attached to feedback?",
        a: "Connect HubSpot or Salesforce in Settings → Connections and choose the field that holds what each customer pays you. Crumb syncs your companies into Customers with their ARR, and the Inbox can rank requests by the revenue behind them. You can also set ARR by hand on any account.",
        keywords: "crm salesforce hubspot mrr arr revenue sync",
        link: { href: "/settings/integrations", label: "Connect a CRM" },
      },
      {
        q: "How do customers get grouped into accounts?",
        a: "Accounts fill in on their own: the widget tells Crumb which company each customer belongs to. Settings → Customer matching is where you add, rename or delete accounts, move people between them, and import or export a CSV.",
        keywords: "account mapping csv import export move company",
        link: { href: "/settings/account-mapping", label: "Open account mapping" },
      },
    ],
  },
  {
    group: "Widget & install",
    items: [
      {
        q: "How do I install the widget?",
        a: "Settings → Install widget gives you a snippet to drop into your product. It coexists with tools like Intercom or Zendesk.",
        keywords: "embed snippet script install widget code",
        link: { href: "/settings/install", label: "Get the install snippet" },
      },
      {
        q: "Can customers search existing feedback?",
        a: "Customers can search their own feedback and your public roadmap from the widget. If what they want is already on the roadmap, they can follow it there instead of sending a new request.",
        keywords: "search duplicate roadmap public widget customer follow",
      },
      {
        q: "How do I change how the widget looks?",
        a: "Settings → Widget → Look and feel controls the widget's colors, edge position, and launcher visibility, with a live preview against your site.",
        keywords: "branding theme color position launcher appearance",
        link: { href: "/settings/branding", label: "Customize branding" },
      },
    ],
  },
  {
    group: "Billing",
    items: [
      CLOUD
        ? {
            q: "Where do I manage billing?",
            a: "Settings → Billing shows your plan, what it includes and this month's usage. Admins can pick a plan and update payment details there. To move from one paid plan to another, contact support.",
            keywords: "billing plan subscription invoice stripe payment upgrade",
            link: { href: "/settings/billing", label: "Go to billing" },
          }
        : {
            q: "Where do I manage billing?",
            a: "Self-hosted Crumb is free under the AGPL, so there's no plan or bill to manage.",
            keywords: "billing plan subscription invoice payment self-host license",
          },
    ],
  },
];
