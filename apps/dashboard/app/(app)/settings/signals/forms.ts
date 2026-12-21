// The form for each signal source type. Pure: shared by the settings panel
// and its server actions, which check the same patterns.

export type SourceField = { key: string; label: string; placeholder?: string; required?: boolean; pattern?: string; hint?: string };
export type SourceKindForm = {
  kind: "appstore" | "testflight" | "googleplay";
  label: string;
  blurb: string;
  fields: SourceField[];
  secretLabel: string | null;
  secretPlaceholder?: string;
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
];
