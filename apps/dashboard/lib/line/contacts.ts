import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, conversations, items, replies, type Conversation } from "@crumb/db";
import { initialsOf, isPlaceholderEmail, phonePlaceholderEmail, visitorPlaceholderEmail } from "./contacts-parse";

// Who a Crumb Line conversation is with. A person can be known by email, by
// phone, or (on the web, before they say) by nothing: then they get a
// placeholder row so the request they file has a submitter. When they later
// give an email or a number that someone already has, the conversation and its
// request move to that person.

export type Contact = { id: string; accountId: string; accountName: string; name: string; email: string; phone: string | null };

const contactCols = {
  id: accountUsers.id, accountId: accountUsers.accountId, accountName: accounts.name,
  name: accountUsers.name, email: accountUsers.email, phone: accountUsers.phone,
};

export async function findBy(workspaceId: string, by: { email?: string; phone?: string }): Promise<Contact | null> {
  const where = by.phone
    ? and(eq(accountUsers.workspaceId, workspaceId), eq(accountUsers.phone, by.phone))
    : by.email
      ? and(eq(accountUsers.workspaceId, workspaceId), eq(accountUsers.email, by.email))
      : null;
  if (!where) return null;
  const [row] = await db.select(contactCols).from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId)).where(where).limit(1);
  return row ?? null;
}

export async function contactById(id: string): Promise<Contact | null> {
  const [row] = await db.select(contactCols).from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId)).where(eq(accountUsers.id, id)).limit(1);
  return row ?? null;
}

async function upsertAccount(workspaceId: string, name: string): Promise<{ id: string; name: string }> {
  const [found] = await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), sql`lower(${accounts.name}) = lower(${name})`))
    .orderBy(sql`${accounts.name} <> ${name}`, asc(accounts.createdAt)).limit(1);
  if (found) return found;
  const [made] = await db.insert(accounts).values({ workspaceId, name }).returning({ id: accounts.id, name: accounts.name });
  return made!;
}

// The person behind this conversation, made now if there is none. `fallbackAccount`
// is the workspace's Crumb Line account, used when the visitor named no business.
export async function ensureContact(conv: Conversation, fallbackAccount: string): Promise<Contact> {
  if (conv.accountUserId) {
    const c = await contactById(conv.accountUserId);
    if (c) return c;
  }
  const account = await upsertAccount(conv.workspaceId, conv.visitor.business?.trim() || fallbackAccount);
  const name = conv.visitor.name?.trim() || "Visitor";
  const email = visitorPlaceholderEmail(conv.id);
  const [made] = await db.insert(accountUsers).values({
    workspaceId: conv.workspaceId, accountId: account.id, email, name, initials: initialsOf(name),
  }).onConflictDoNothing().returning({ id: accountUsers.id });
  const id = made?.id ?? (await findBy(conv.workspaceId, { email }))!.id;
  await db.update(conversations).set({ accountUserId: id }).where(eq(conversations.id, conv.id));
  return (await contactById(id))!;
}

// The customer typed an email or a number. Returns the contact the
// conversation now belongs to.
export async function attachContact(conv: Conversation, given: { email?: string; phone?: string }, fallbackAccount: string): Promise<Contact> {
  const current = await ensureContact(conv, fallbackAccount);
  const existing = (given.phone && await findBy(conv.workspaceId, { phone: given.phone }))
    || (given.email && await findBy(conv.workspaceId, { email: given.email }))
    || null;

  if (existing && existing.id !== current.id) {
    // Someone we already know: the conversation and its request move to them.
    await db.update(conversations).set({ accountUserId: existing.id }).where(eq(conversations.id, conv.id));
    if (conv.itemId) {
      await db.update(items).set({ submitterId: existing.id, accountId: existing.accountId }).where(eq(items.id, conv.itemId));
      await db.update(replies).set({ accountUserId: existing.id }).where(and(eq(replies.itemId, conv.itemId), eq(replies.accountUserId, current.id)));
    }
    // Fill in what the known person lacked.
    const patch: { phone?: string; email?: string } = {};
    if (given.phone && !existing.phone) patch.phone = given.phone;
    if (given.email && isPlaceholderEmail(existing.email)) patch.email = given.email;
    if (Object.keys(patch).length) await db.update(accountUsers).set(patch).where(eq(accountUsers.id, existing.id));
    return (await contactById(existing.id))!;
  }

  // New details for the person we have.
  const patch: { phone?: string; email?: string } = {};
  if (given.phone && current.phone !== given.phone) patch.phone = given.phone;
  if (given.email && isPlaceholderEmail(current.email)) patch.email = given.email;
  else if (!given.email && given.phone && isPlaceholderEmail(current.email) && current.email.startsWith("visitor-")) {
    patch.email = phonePlaceholderEmail(given.phone);
  }
  if (Object.keys(patch).length) {
    await db.update(accountUsers).set(patch).where(eq(accountUsers.id, current.id));
  }
  return (await contactById(current.id))!;
}

// May this person be told by email? A real address, not a placeholder.
export function reachableByEmail(c: Pick<Contact, "email">): boolean {
  return !isPlaceholderEmail(c.email);
}
