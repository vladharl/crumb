import "server-only";
import {
  addRole, answerRequest, askForAccess, changeRole, decideAccess, deleteRole, finishReview, giveExtra, giveRoleBack, inviteTeammate, keepAll, removeMember, resendInvite, saveRole, setEndDate, takeExtra,
} from "@/app/(app)/settings/team/actions";
import type { Session } from "@/lib/auth";
import { may, PERMISSIONS, permName, type Permission } from "@/lib/permissions";
import { loadMine, loadTeam } from "@/lib/team/load";
import { NOT_ALLOWED } from "@/lib/team/access";
import { lengthLabel, type MemberView, type TeamView } from "@/lib/team/types";
import { appTool, bad, ok, text, type Args } from "./app-session";
import { named } from "./views";

// Who is on the team, what each may do, and the access review. Every rule is
// lib/team/access.ts's own: nobody changes their own access, gives what they
// lack, or touches an owner without being one. An invite link signs in
// whoever holds it, so no tool returns it.

const PAGE = "/settings/team";
const TEAMMATE = { type: "string", description: "Their email, name or id from list_team." };
const ROLE = { type: "string", description: "A role's name from list_team." };
const PERMISSION = { type: "string", description: `One of: ${PERMISSIONS.map(p => p.label).join(", ")}.` };
const LENGTHS = { "1_day": "1", "1_week": "7", "1_month": "30", "3_months": "90", no_end: "" } as const;
const LENGTH = { type: "string", enum: Object.keys(LENGTHS) };
const lengthOf = (v: unknown) => LENGTHS[v as keyof typeof LENGTHS];

const given = (args: Args, k: string) => args[k] !== undefined && args[k] !== null;
const perms = PERMISSIONS.map(p => ({ id: p.key as string, name: p.label as string }));
const findPerm = (v: unknown) => named(perms, v, "permission").id as Permission;

async function team(s: Session): Promise<TeamView> {
  if (!may(s.user, "team.manage")) bad(NOT_ALLOWED);
  return loadTeam(s);
}
const roleRows = (t: TeamView) => t.roles.map(r => ({ ...r, id: r.key }));
const findRole = (t: TeamView, v: unknown) => named(roleRows(t), v, "role");
const roleName = (t: TeamView, key: string) => t.roles.find(r => r.key === key)?.name ?? key;
function findMember(t: TeamView, v: unknown): MemberView {
  const q = text(v)?.toLowerCase();
  return t.members.find(m => m.email.toLowerCase() === q) ?? named(t.members, v, "teammate");
}

const memberOut = (t: TeamView, m: MemberView) => ({
  id: m.id, name: m.name, email: m.email, you: m.id === t.me, role: roleName(t, m.roleKey), role_from_group: m.group, role_set_here_instead_of_group: m.wasGroup,
  state: m.off ? "off" : m.pending ? "invited" : "active", last_sign_in: m.seen, access_ends: m.endsAt, outside_company: m.outside, invited_by: m.invitedBy,
  extra_access: m.extra.map(e => ({ permission: permName(e.perm), given_by: e.by, until: e.until })), api_keys: m.keys, connected_apps: m.apps, open_requests: m.openRequests,
});
const reviewOut = (t: TeamView) => ({
  period: t.period, finished: t.finished,
  people: t.finished ? [] : t.members.filter(m => !m.off).map(m => ({ name: m.name, email: m.email, changed_since_last_review: m.changed, answer: t.decisions[m.id]?.d ?? null, by: t.decisions[m.id]?.by ?? null, note: t.decisions[m.id]?.note ?? null })),
});
/** One teammate as they are after a change. */
const after = async (s: Session, id: string) => { const t = await loadTeam(s); return memberOut(t, t.members.find(m => m.id === id)!); };

export const TEAM_READ_TOOLS = [
  appTool({
    name: "list_team",
    description: "The team: each person's role, extra access, last sign-in, keys and end date, what each role allows, who asked for access, and this quarter's access review. Without the permission to manage the team, it shows your own access and who can give you more.",
    input: { properties: { history: { type: "boolean", description: "Also the team's changes, newest first." }, past_review: { type: "string", description: "A finished review's period, like 2026-Q3, for its full record." } } },
    async run({ session, args, link }) {
      if (!may(session.user, "team.manage")) {
        const m = await loadMine(session);
        return {
          can_change: false, your_role: m.role, role_from_group: m.group, access_ends: m.endsAt, you_can: m.allow.map(p => ({ permission: permName(p), until: m.until[p] ?? null })),
          you_cannot: PERMISSIONS.filter(p => !m.allow.includes(p.key)).map(p => ({ permission: p.label, asked: m.asked.includes(p.key), who_can_give_it: m.givers.filter(g => g.allow.includes(p.key)).map(g => g.name) })),
        };
      }
      const t = await loadTeam(session);
      const past = given(args, "past_review") ? t.reviews.find(r => r.period === String(args.past_review).trim().toUpperCase()) ?? bad(`No finished review "${String(args.past_review)}". ${t.reviews.length ? `There are: ${t.reviews.map(r => r.period).join(", ")}.` : "There are none yet."}`) : null;
      return {
        can_change: true, people: t.members.map(m => memberOut(t, m)),
        roles: t.roles.map(r => ({ role: r.name, made_here: r.custom, allows: r.allow.map(permName), people: t.members.filter(m => m.roleKey === r.key).length })),
        access_requests: t.requests.map(r => ({ request_id: r.id, name: r.name, permission: permName(r.perm), for: lengthLabel(r.days), why: r.why, at: r.at })),
        access_review: reviewOut(t), finished_reviews: t.reviews.map(r => ({ period: r.period, finished: r.finishedAt, by: r.finishedBy })),
        ...(past ? { past_review: { period: past.period, finished: past.finishedAt, by: past.finishedBy, rows: past.rows } } : {}),
        ...(args.history === true ? { history: t.history.map(h => ({ at: h.at, what: `${h.by} ${h.text}` })) } : {}),
        page: link(PAGE),
      };
    },
  }),
];

export const TEAM_WRITE_TOOLS = [
  appTool({
    name: "ask_for_access",
    writes: true,
    description: "Ask the people who run the team for a permission you don't have. list_team shows what you lack and who can say yes.",
    input: { properties: { permission: PERMISSION, for: LENGTH, why: { type: "string", description: "What you need it for. They read it." } }, required: ["permission", "for", "why"] },
    async run({ args }) {
      const p = findPerm(args.permission);
      ok(await askForAccess(p, lengthOf(args.for), String(args.why)));
      return { ok: true, asked_for: permName(p) };
    },
  }),
  appTool({
    name: "invite_teammate",
    writes: true,
    settings: true,
    description: "Invite someone to the team by email, or send a waiting invite again (resend). They get in with the role you give. The answer says whether the email went out. If it didn't, a person copies the link on the team page. Confirm the address and the role with the person first.",
    input: { properties: { email: { type: "string" }, name: { type: "string", description: "Required for a new invite." }, role: { ...ROLE, description: "Required for a new invite. A role's name from list_team." }, access_ends: { type: "string", description: "Their last day, like 2027-03-31. Leave it out for no end." }, resend: { type: "boolean" } }, required: ["email"] },
    async run({ session, args, link }) {
      const t = await team(session);
      let r;
      if (args.resend === true) {
        if (["name", "role", "access_ends"].some(k => given(args, k))) bad("resend takes only email. change_teammate changes the rest.");
        r = ok(await resendInvite(findMember(t, args.email).id));
      } else {
        const role = findRole(t, args.role ?? bad("role is required"));
        r = ok(await inviteTeammate({ email: String(args.email), name: String(args.name ?? ""), role: role.key, ends: text(args.access_ends) ?? "" }));
      }
      return { ok: true, emailed: r.emailed, teammate: await after(session, r.id), ...(r.emailed ? {} : { open: link(PAGE), note: "No email went out. A person opens this page, chooses to resend the invite, and copies the link." }) };
    },
  }),
  appTool({
    name: "change_teammate",
    writes: true,
    settings: true,
    description: "Change a teammate's role, or the day their access ends. follow_group lets the identity provider's group set the role again. Only an owner can change an owner, and nobody can change their own access.",
    input: { properties: { teammate: TEAMMATE, role: ROLE, end_extra_access: { type: "boolean", description: "With role: also take back their extra access." }, access_ends: { type: "string", description: "Their last day, like 2027-03-31, or \"never\"." }, follow_group: { type: "boolean" } }, required: ["teammate"] },
    async run({ session, args }) {
      const t = await team(session), m = findMember(t, args.teammate), role = given(args, "role") ? findRole(t, args.role) : null;
      if (role && args.follow_group === true) bad("Pass role or follow_group.");
      if (args.end_extra_access === true && !role) bad("end_extra_access goes with role. set_extra_access takes back one permission.");
      if (!role && args.follow_group !== true && !given(args, "access_ends")) bad("Say what to change.");
      // An end date stands in the way of an owner, so "never" goes first.
      if (given(args, "access_ends")) ok(await setEndDate(m.id, /^never$/i.test(String(args.access_ends).trim()) ? "" : String(args.access_ends).trim()));
      if (args.follow_group === true) ok(await giveRoleBack(m.id));
      if (role) ok(await changeRole(m.id, role.key, args.end_extra_access === true));
      return { ok: true, teammate: await after(session, m.id) };
    },
  }),
  appTool({
    name: "remove_teammate",
    writes: true,
    settings: true,
    description: "Remove someone from the team for good. Their API keys and connected apps stop at once. The first call changes nothing and says what goes and how many open requests they own. Show that to the person, then call again with remove: true.",
    input: { properties: { teammate: TEAMMATE, requests_to: { type: "string", description: "Who gets their open requests: email, name or id. Without it they have no owner." }, remove: { type: "boolean" } }, required: ["teammate"] },
    async run({ session, args }) {
      const t = await team(session), m = findMember(t, args.teammate), heir = given(args, "requests_to") ? findMember(t, args.requests_to) : null;
      if (args.remove !== true) return { ok: false, removed: false, teammate: m.name, email: m.email, role: roleName(t, m.roleKey), open_requests: m.openRequests, open_requests_go_to: heir?.name ?? null, keys_that_stop: m.keys, apps_that_stop: m.apps, note: "Nothing was changed. Show this to the person, then call again with remove: true." };
      ok(await removeMember(m.id, heir?.id ?? ""));
      return { ok: true, removed: m.name, email: m.email, open_requests_went_to: heir?.name ?? null };
    },
  }),
  appTool({
    name: "set_extra_access",
    writes: true,
    settings: true,
    description: "Give one teammate a permission their role doesn't have, for a while or with no end, or take it back. You can only give what you have.",
    input: { properties: { teammate: TEAMMATE, permission: PERMISSION, give: { type: "boolean", description: "false takes it back." }, for: { ...LENGTH, description: "Required to give." } }, required: ["teammate", "permission", "give"] },
    async run({ session, args }) {
      const t = await team(session), m = findMember(t, args.teammate), p = findPerm(args.permission);
      if (args.give === true) ok(await giveExtra(m.id, p, given(args, "for") ? lengthOf(args.for) : bad("for is required to give access.")));
      else {
        if (!m.extra.some(e => e.perm === p)) bad(`${m.name} has no extra access to "${permName(p)}". Their role decides it.`);
        ok(await takeExtra(m.id, p));
      }
      return { ok: true, teammate: await after(session, m.id) };
    },
  }),
  appTool({
    name: "answer_access_request",
    writes: true,
    settings: true,
    description: "Approve or decline a teammate's request for access. list_team has them, with what each is for. The decision is the person's.",
    input: { properties: { request_id: { type: "string" }, approve: { type: "boolean" } }, required: ["request_id", "approve"] },
    async run({ session, args }) {
      const t = await team(session), r = t.requests.find(x => x.id === String(args.request_id).trim()) ?? bad("No open request with that id. list_team has them.");
      ok(await answerRequest(r.id, args.approve === true));
      return { ok: true, name: r.name, permission: permName(r.perm), approved: args.approve === true, for: lengthLabel(r.days) };
    },
  }),
  appTool({
    name: "save_role",
    writes: true,
    settings: true,
    description: "Change what a role allows, for everyone who has it, or make a new role with name. allow replaces the whole list, and add and remove change it one permission at a time.",
    input: {
      properties: {
        role: { ...ROLE, description: "The role to change, by name." }, name: { type: "string", description: "For a new role." },
        ...Object.fromEntries(["allow", "add", "remove"].map(k => [k, { type: "array", items: { type: "string" }, maxItems: PERMISSIONS.length, ...(k === "allow" ? { description: `Any of: ${PERMISSIONS.map(p => p.label).join(", ")}.` } : {}) }])),
      },
    },
    async run({ session, args }) {
      const t = await team(session);
      if (given(args, "role") === given(args, "name")) bad("Pass role to change one, or name to make one.");
      const list = (k: string) => ((args[k] as string[] | undefined) ?? []).map(findPerm);
      const was = given(args, "role") ? findRole(t, args.role) : null;
      if (!["allow", "add", "remove"].some(k => given(args, k))) bad("Pass allow, add or remove.");
      const off = list("remove"), next = [...new Set([...(given(args, "allow") ? list("allow") : was?.allow ?? []), ...list("add")])].filter(p => !off.includes(p));
      const key = was ? (ok(await saveRole(was.key, next)), was.key) : ok(await addRole(String(args.name), next)).key;
      const now = await loadTeam(session), r = now.roles.find(x => x.key === key)!;
      return { ok: true, role: r.name, allows: r.allow.map(permName), people: now.members.filter(m => m.roleKey === key).map(m => m.name) };
    },
  }),
  appTool({
    name: "delete_role",
    writes: true,
    settings: true,
    description: "Delete a role made here that nobody has. Give its people another role first. The built-in roles stay.",
    input: { properties: { role: ROLE }, required: ["role"] },
    async run({ session, args }) {
      const r = findRole(await team(session), args.role);
      if (!r.custom) bad(`${r.name} is a built-in role. It can be changed, not deleted.`);
      ok(await deleteRole(r.key));
      return { ok: true, deleted: r.name };
    },
  }),
  appTool({
    name: "review_access",
    writes: true,
    settings: true,
    description: "Answer this quarter's access review: keep several people at once, or keep, change, remove or undo one. change sets the new role now. remove happens when the review is finished. Someone else decides about your own access. The answers are the person's, so ask them about each one.",
    input: { properties: { keep: { type: "array", items: { type: "string" }, maxItems: 500, description: "Teammates to keep, by email, name or id." }, teammate: TEAMMATE, answer: { type: "string", enum: ["keep", "change", "remove", "undo"] }, role: { ...ROLE, description: "The new role, with change." }, note: { type: "string", description: "Saved in the record." } } },
    async run({ session, args }) {
      const t = await team(session);
      if (given(args, "keep") === given(args, "teammate")) bad("Pass keep, or teammate with answer.");
      if (given(args, "keep")) ok(await keepAll((args.keep as string[]).map(v => findMember(t, v).id)));
      else {
        const m = findMember(t, args.teammate), a = args.answer ?? bad("answer is required");
        if ((a === "change") !== given(args, "role")) bad("change needs role, and only change takes it.");
        ok(await decideAccess(m.id, a === "undo" ? null : a === "change" ? `role:${findRole(t, args.role).key}` : String(a), text(args.note) ?? ""));
      }
      const r = reviewOut(await loadTeam(session));
      return { ok: true, period: r.period, still_open: r.people.filter(p => !p.answer).map(p => p.name), to_remove: r.people.filter(p => p.answer === "remove").map(p => p.name) };
    },
  }),
  appTool({
    name: "finish_access_review",
    writes: true,
    settings: true,
    description: "Finish this quarter's access review and save its record, which nobody can change after. People marked remove lose their access for good now: the first call names them and changes nothing, and remove: true goes on.",
    input: { properties: { remove: { type: "boolean" } } },
    async run({ session, args }) {
      const t = await team(session), out = reviewOut(t).people.filter(p => p.answer === "remove").map(p => p.name);
      if (out.length && args.remove !== true) return { ok: false, finished: false, will_be_removed: out, note: "Nothing was changed. Show this to the person, then call again with remove: true." };
      ok(await finishReview());
      return { ok: true, period: t.period, removed: out };
    },
  }),
];
