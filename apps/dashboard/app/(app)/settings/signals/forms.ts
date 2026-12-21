// The form for each signal source type. Pure: shared by the settings panel
// and its server actions, which check the same patterns.

export type SourceField = { key: string; label: string; placeholder?: string; required?: boolean; pattern?: string; hint?: string };
export type SourceKindForm = {
  kind: "appstore" | "testflight" | "googleplay" | "reddit" | "x" | "discourse";
  label: string;
  blurb: string;
  fields: SourceField[];
  secretLabel: string | null;
  secretPlaceholder?: string;
  // A key the source works without (a public Discourse forum).
  secretOptional?: boolean;
  help: string;
};

const APPLE_FIELDS: SourceField[] = [
  { key: "appId", label: "Apple ID of the app", placeholder: "1234567890", required: true, pattern: "^\\d{6,15}$", hint: "The Apple ID is the number in App Store Connect > App Information." },
  { key: "issuerId", label: "Issuer ID", placeholder: "57246542-96fe-1a63-e053-0824d011072a", required: true, pattern: "^[0-9a-fA-F-]{36}$", hint: "The issuer ID is the UUID on the Integrations > App Store Connect API page." },
  { key: "keyId", label: "Key ID", placeholder: "2X9R4HXF34", required: true, pattern: "^[A-Z0-9]{8,12}$", hint: "The key ID is 10 letters and digits." },
];

export const SOURCE_FORMS: SourceKindForm[] = [
  {
    kind: "appstore", label: "App Store reviews", blurb: "Ratings and written reviews, with the app version",
    fields: APPLE_FIELDS, secretLabel: "Private key (.p8)", secretPlaceholder: "Paste the text of AuthKey_XXXXXXXXXX.p8",
    help: "In App Store Connect, Users and Access > Integrations > App Store Connect API, make a team key with the Customer Support, App Manager or Admin role. Paste the .p8 file's text.",
  },
  {
    kind: "testflight", label: "TestFlight feedback", blurb: "Tester notes and crash comments, kept as beta",
    fields: APPLE_FIELDS, secretLabel: "Private key (.p8)", secretPlaceholder: "Paste the text of AuthKey_XXXXXXXXXX.p8",
    help: "Use a key with the Developer, App Manager or Admin role: TestFlight feedback needs one of those.",
  },
  {
    kind: "googleplay", label: "Google Play reviews", blurb: "Reviews with a comment, with version and device",
    fields: [{ key: "packageName", label: "Package name", placeholder: "com.acme.app", required: true, pattern: "^[a-zA-Z][\\w]*(\\.[a-zA-Z][\\w]*)+$", hint: "The package name looks like com.acme.app." }],
    secretLabel: "Service account key (JSON)", secretPlaceholder: "{ \"type\": \"service_account\", ... }",
    help: "Google's API returns only reviews from the last 7 days, so connect it and Crumb keeps them from now on. For older reviews, upload the monthly reviews reports from Play Console > Download reports below. The service account needs \"Reply to reviews\" in Play Console > Users and permissions.",
  },
  {
    kind: "reddit", label: "Reddit posts", blurb: "Posts that mention your keywords, in chosen communities or site-wide",
    fields: [
      { key: "query", label: "Keywords", placeholder: "acme app, acmeapp", required: true, hint: "Separate keywords with commas. A post matches any of them." },
      { key: "subreddits", label: "Communities", placeholder: "acme, androidapps", pattern: "^[A-Za-z0-9_ ,/r]*$", hint: "Community names, separated by commas. Leave empty to search all of Reddit." },
    ],
    secretLabel: "Reddit app client id and secret", secretPlaceholder: "client_id:client_secret",
    help: "Reddit only lets apps it has approved use its API, and commercial use needs a contract with Reddit. Use your own approved app: paste its client id and secret as id:secret. Crumb reads new posts every 30 minutes.",
  },
  {
    kind: "x", label: "X posts", blurb: "Posts from the last 7 days that mention your keywords",
    fields: [{ key: "query", label: "Keywords", placeholder: "acme app, @acmeapp", required: true, hint: "Separate keywords with commas. A post matches any of them." }],
    secretLabel: "Bearer token", secretPlaceholder: "AAAAAAAAAAAAAAAAAAAAA…",
    help: "X charges your developer account for each post read (pay per use). Crumb reads at most 200 posts on the first run, then only new posts every 30 minutes. Reposts are left out.",
  },
  {
    kind: "discourse", label: "Discourse forum", blurb: "New posts on a community forum",
    fields: [
      { key: "baseUrl", label: "Forum address", placeholder: "https://community.acme.com", required: true, pattern: "^https://[^\\s@]+$", hint: "The forum's address starts with https://." },
      { key: "query", label: "Keywords", placeholder: "Leave empty to keep every post", hint: "Separate keywords with commas. Leave empty to keep every new post." },
    ],
    secretLabel: "API key (private forums)", secretPlaceholder: "username:api-key", secretOptional: true,
    help: "A public forum needs no key. For a private one, an admin makes a read-only API key in Admin > API: paste it as username:key. The first run reads the latest page of posts, then only new ones.",
  },
];
