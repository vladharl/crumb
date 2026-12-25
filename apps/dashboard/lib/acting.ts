import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Session } from "@/lib/auth";

// Whose session code runs in when the request carries no cookie. An MCP tool
// calls the same server actions and loaders as the app's pages, as the person
// who made the key: lib/auth hands them this session, so their permission
// checks, events and emails are the page's own.

const store = new AsyncLocalStorage<Session>();

export const actingSession = (): Session | null => store.getStore() ?? null;

/** Runs `fn` with every session read answering `session`. */
export const actAs = <T>(session: Session, fn: () => Promise<T>): Promise<T> => store.run(session, fn);
