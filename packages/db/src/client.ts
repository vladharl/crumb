import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { cleaning } from "./clean-text";
import * as schema from "./schema";

declare global {
  // eslint-disable-next-line no-var
  var __crumbPg: ReturnType<typeof postgres> | undefined;
}

// NAME, or when it's empty, the contents of the file NAME_FILE names (the
// Docker / Kubernetes secrets convention), as docker-entrypoint.sh resolves it
// for the server. Operator commands run with `docker compose exec` skip the
// entrypoint, so they need it resolved here.
export function envOrFile(name: string): string | undefined {
  const file = process.env[`${name}_FILE`];
  return !process.env[name] && file ? readFileSync(file, "utf8").trim() : process.env[name];
}

const url = envOrFile("DATABASE_URL") ?? "postgres://crumb:crumb@localhost:5432/crumb";

// On Cloud a query that runs for a minute is cancelled: the page that asked
// has long gone, and it holds one of the eight connections every workspace
// shares. Left out on self-host, where a pooler such as PgBouncer can refuse
// the setting.
const connection = process.env.CRUMB_TIER === "cloud" ? { statement_timeout: 60_000 } : {};

// One postgres client per Node process; cached across HMR reloads in dev.
const kept = globalThis.__crumbPg;
const client = kept ?? postgres(url, { max: 8, prepare: false, connection });
if (process.env.NODE_ENV !== "production") globalThis.__crumbPg = client;

export const db = drizzle(client, { schema });
// After drizzle(), which puts its own serializers in.
if (!kept) client.options.serializers = cleaning(client.options.serializers);
export type DB = typeof db;
