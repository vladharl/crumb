// A short tag that keeps this run's customer text apart from earlier runs'.
// Not a bare Date.now(): redaction on intake (lib/privacy/redact.ts) replaces
// 13 to 19 digits that pass the Luhn check with "[card number removed]", and
// one millisecond timestamp in ten passes.
export const uniqueTag = (): string => Date.now().toString(36);
