import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const ran: SQL[] = [];
vi.mock("@crumb/db", () => ({
  db: { execute: async (q: SQL) => { ran.push(q); return [{ before_n: "2", after_n: "5" }]; } },
}));

import { demoTalk } from "@/lib/line/demo";
import { adoptionAround, eventsBefore } from "@/lib/usage/signals";

describe("the demo's chat page", () => {
  const now = new Date("2026-12-21T12:00:00Z");

  it("greets, then answers one message and closes", () => {
    const hello = demoTalk("Googol", undefined, "en-US", now);
    expect(hello.status).toBe("assistant");
    expect(hello.messages.map((m) => m.from)).toEqual(["assistant"]);

    const answered = demoTalk("Googol", "  Drafts vanish  ", "en-US", now);
    expect(answered.status).toBe("closed");
    expect(answered.messages.map((m) => m.from)).toEqual(["assistant", "you", "assistant"]);
    expect(answered.messages[1]!.body).toBe("Drafts vanish");
    expect(answered.messages[2]!.body).toContain("wasn't saved");
  });

  it("treats blank text as no message, and answers in the visitor's language", () => {
    expect(demoTalk("Googol", "   ", "en", now).messages).toHaveLength(1);
    expect(demoTalk("Googol", "Hola", "es-MX", now).messages[2]!.body).toContain("no se guardó");
    expect(demoTalk("Googol", "Moin", "de-DE", now).messages[2]!.body).toContain("wasn't saved");
  });
});

describe("usage SQL", () => {
  const params = () => new PgDialect().sqlToQuery(ran.at(-1)!).params;
  beforeEach(() => { ran.length = 0; });
  afterEach(() => { ran.length = 0; });

  // postgres.js throws on a Date or an array in raw SQL.
  const plain = (v: unknown) => ["string", "number"].includes(typeof v);

  it("sends no Date or array parameter for adoption", async () => {
    const r = await adoptionAround({ workspaceId: "w", eventNames: ["mail_sent", "doc_opened"], pivot: new Date("2026-12-01") });
    expect(r).toEqual({ before: 2, after: 5 });
    expect(params().every(plain)).toBe(true);
    expect(params()).toEqual(expect.arrayContaining(["mail_sent", "doc_opened"]));
  });

  it("sends no Date parameter for the events before a request", async () => {
    await eventsBefore({ accountUserId: "u", before: new Date("2026-12-01") } as Parameters<typeof eventsBefore>[0]).catch(() => null);
    expect(params().every(plain)).toBe(true);
  });
});
