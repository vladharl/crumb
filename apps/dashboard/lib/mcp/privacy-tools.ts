import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { customRoles, db, deletionLog, phiIncidents, retentionRules, scimGroups, scimTokens, ssoConnections, ssoDomains, workspaces, workspaceUsers, type RetentionRule, type Workspace } from "@crumb/db";
import {
  addRetentionRule, deletePerson, exportPerson, findPerson, finishSpotCheckAction, markSpotItemAction, removeRetentionRule, saveAiSettings, savePhi, saveRedaction, startSpotCheckAction,
} from "@/app/(app)/settings/privacy/actions";
import { addDomain, removeConnection, removeDomain, revokeScimToken, setEnforced, setGroupRole, verifyDomain } from "@/ee/app/(app)/settings/sso/actions";
import { reportPhiAction, resolvePhiAction } from "@/app/(app)/thread/[shortId]/phi-actions";
import { spUrls } from "@/ee/lib/sso/connection";
import { normalizeDomain } from "@/ee/lib/sso/settings";
import { auditJson, listAudit, verifyChain } from "@/lib/audit";
import { AUDIT_ACTIONS, auditLabel } from "@/lib/audit-catalog";
import { auditAs } from "@/lib/audit-server";
import type { Session } from "@/lib/auth";
import { notOfferedInUse } from "@/lib/integrations/feedback/in-use";
import { offeredOptions } from "@/lib/integrations/feedback/offered";
import { BUILT_IN, can, may } from "@/lib/permissions";
import { isPhiReviewer, phiEntitled, phiOn } from "@/lib/privacy/phi-gate";
import { AI_SOURCES } from "@/lib/privacy/policy";
import { BASIC_REDACT_KINDS } from "@/lib/privacy/redact";
import { countDue, MAX_RETENTION_DAYS, MIN_RETENTION_DAYS } from "@/lib/privacy/retention";
import { listSpotChecks, loadSpotCheck, SPOT_SIZES } from "@/lib/privacy/spot-check";
import { backupWindowDays } from "@/lib/privacy/subject";
import { applyToProgram, PROGRAM_MESSAGES } from "@/lib/programs";
import { scimEntitled, ssoEntitled } from "@/lib/sso-gate";
import { appTool, bad, findItems, ok, text, type Args } from "./app-session";
import { named } from "./views";

// Privacy, health information, the security log, company sign-in and the free
// program. Certificates, client secrets and SCIM tokens stay on a page a person
// opens, and so does the original of anything that was hidden.

const PRIVACY = "/settings/privacy", SIGN_IN = "/settings/sso";
const given = (args: Args, k: string) => args[k] !== undefined && args[k] !== null;
const security = ({ user }: Session) => { if (!may(user, "security.manage")) bad("Only workspace admins can see or change this."); };

// The kinds of record a rule deletes, in the words the page uses.
const KINDS = { requests: "feedback", captured_messages: "captures", session_replays: "replays", page_logs: "logs" } as const;
const kindOut = (k: string) => Object.entries(KINDS).find(([, v]) => v === k)?.[0] ?? k;

/** The places records come from that this workspace may hear of. */
const sourcesFor = async (ws: string) => offeredOptions(AI_SOURCES.map(s => ({ value: s.key, id: s.key as string, name: s.label as string })), await notOfferedInUse(ws));
const sourceOut = (k: string) => (k === "*" ? "all" : AI_SOURCES.find(s => s.key === k)?.label ?? k);
const findSource = async (ws: string, v: unknown) => (/^all$/i.test(String(v).trim()) ? "*" : named(await sourcesFor(ws), v, "source").value);

const reread = async (s: Session): Promise<Workspace> => Object.assign(s.workspace, (await db.select().from(workspaces).where(eq(workspaces.id, s.workspace.id)).limit(1))[0]);
const loadRules = (ws: string) => db.select().from(retentionRules).where(eq(retentionRules.workspaceId, ws)).orderBy(retentionRules.kind, retentionRules.source);
const ruleOut = (r: Pick<RetentionRule, "kind" | "source" | "days">) => ({ delete: kindOut(r.kind), from: sourceOut(r.source), after_days: r.days });
const settingsOut = (w: Workspace) => ({
  ai: !w.aiDisabled, ai_off_for: (w.aiOffSources ?? []).map(sourceOut), backup_ai: !w.aiFallbackDisabled, remove_from_text: w.redactKinds.filter(k => k !== "phi"),
  health_information: { in_plan: phiEntitled(w), on: phiOn(w), scan_files: w.phiScanFiles, keep_originals: w.phiVault, keep_originals_days: w.phiVaultDays },
});

const domainsOf = (ws: string) => db.select().from(ssoDomains).where(eq(ssoDomains.workspaceId, ws)).orderBy(ssoDomains.createdAt);
const domainOut = (d: typeof ssoDomains.$inferSelect) => ({ domain: d.domain, verified: !!d.verifiedAt, ...(d.verifiedAt ? {} : { add_txt_record: { name: d.domain, value: `crumb-verify=${d.token}` } }) });
const tokensOf = (ws: string) => db.select({ id: scimTokens.id, name: scimTokens.prefix, lastUsedAt: scimTokens.lastUsedAt, createdAt: scimTokens.createdAt }).from(scimTokens).where(and(eq(scimTokens.workspaceId, ws), isNull(scimTokens.revokedAt))).orderBy(desc(scimTokens.createdAt));
const groupsOf = (ws: string) => db.select({ id: scimGroups.id, name: scimGroups.displayName, members: scimGroups.memberIds, roleKey: scimGroups.roleKey }).from(scimGroups).where(eq(scimGroups.workspaceId, ws)).orderBy(scimGroups.displayName);
/** The roles a group can give: every one but Owner. */
const groupRoles = async (ws: string) => [
  ...BUILT_IN.filter(r => r.value !== "owner").map(r => ({ id: r.value as string, name: r.label as string })),
  ...(await db.select({ id: customRoles.id, name: customRoles.name }).from(customRoles).where(and(eq(customRoles.workspaceId, ws), isNull(customRoles.builtIn)))).map(r => ({ id: `custom:${r.id}`, name: r.name })),
];

const LOG_PAGE = 100, EXPORT_PAGE = 500;

export const PRIVACY_READ_TOOLS = [
  appTool({
    name: "get_privacy",
    description: "Privacy settings: where AI may read, what is removed from customers' text, health information protection, the rules that delete old records, and what was deleted lately. For those who may open health information, also the reports and spot checks.",
    async run({ session, link }) {
      const w = session.workspace, reviewer = phiOn(w) && isPhiReviewer(session.user);
      const [rules, log, sources, reports, team] = await Promise.all([
        loadRules(w.id),
        db.select({ reason: deletionLog.reason, counts: deletionLog.counts, at: deletionLog.at, by: workspaceUsers.name }).from(deletionLog).leftJoin(workspaceUsers, eq(workspaceUsers.id, deletionLog.byWorkspaceUserId)).where(eq(deletionLog.workspaceId, w.id)).orderBy(desc(deletionLog.at)).limit(20),
        sourcesFor(w.id),
        reviewer ? db.select().from(phiIncidents).where(eq(phiIncidents.workspaceId, w.id)).orderBy(desc(phiIncidents.createdAt)).limit(50) : [],
        reviewer ? db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, w.id)) : [],
      ]);
      const names = new Map(team.map(m => [m.id, m.name]));
      return {
        can_change: may(session.user, "security.manage"), ...settingsOut(w), sources: sources.map(s => s.name), can_be_removed_from_text: BASIC_REDACT_KINDS,
        retention: rules.map(ruleOut), deleted_lately: log.map(l => ({ at: l.at, why: l.reason, counts: l.counts, by: l.by })), backups_keep_days: backupWindowDays(),
        ...(reviewer ? {
          health_reports: reports.map(r => ({ request: r.itemShortId, status: r.status, at: r.createdAt, by: names.get(r.reportedById ?? "") ?? null })),
          spot_checks: (await listSpotChecks(w.id, names)).map(({ id, ...c }) => ({ spot_check_id: id, ...c })),
        } : {}),
        page: link(PRIVACY),
      };
    },
  }),
  appTool({
    name: "get_sign_in",
    description: "Company sign-in: the SAML or OpenID Connect connection and whether it is required, your email domains with the DNS record each still needs, SCIM tokens by their first letters, the groups with the role each gives, and Crumb's addresses for the identity provider. Never a certificate or a secret. Admins only.",
    async run({ session, link }) {
      security(session);
      const w = session.workspace, urls = spUrls(w.slug), sso = ssoEntitled(w), scim = scimEntitled(w);
      if (!sso && !scim) return { in_plan: false, note: "Company sign-in is part of Crumb Enterprise.", page: link(SIGN_IN) };
      const [[c], domains, tokens, groups, roles] = await Promise.all([db.select().from(ssoConnections).where(eq(ssoConnections.workspaceId, w.id)), domainsOf(w.id), tokensOf(w.id), groupsOf(w.id), groupRoles(w.id)]);
      return {
        in_plan: true,
        connection: c ? { kind: c.protocol, identity_provider: c.samlEntityId ?? c.oidcIssuer, required: c.enforced, new_people_get: roles.find(r => r.id === c.jitRole)?.name ?? c.jitRole } : null,
        domains: domains.map(domainOut), scim_tokens: tokens.map(t => ({ token_id: t.id, starts_with: t.name, last_used: t.lastUsedAt, made: t.createdAt })),
        groups: groups.map(g => ({ group: g.name, people: g.members.length, gives_role: roles.find(r => r.id === g.roleKey)?.name ?? null })),
        for_the_identity_provider: { entity_id: urls.entityId, saml_acs: urls.acs, oidc_redirect: urls.oidcRedirect, scim_base: urls.scimBase }, set_up_or_make_a_token: link(SIGN_IN),
      };
    },
  }),
  // These two show more than the rest of the read tools, so a key needs the
  // settings scope for them, as the REST API asks for more than read.
  appTool({
    name: "read_security_log",
    settings: true,
    description: `The security log: sign-ins, roles, keys, exports and settings, with who, when and from where. ${LOG_PAGE} entries a page, newest first. export: true reads the whole log oldest first, ${EXPORT_PAGE} a page with every hash, and notes the export in the log. check: true tests that no entry was changed. Admins only.`,
    input: { properties: { action: { type: "string", description: "Only this kind, like member.removed." }, before: { type: "integer", description: "next_before from the last page." }, check: { type: "boolean" }, export: { type: "boolean" }, after: { type: "integer", description: "With export: next_after from the last page." } } },
    async run({ session, args }) {
      security(session);
      const ws = session.workspace.id;
      if (args.export === true) {
        if (!can(session.user.perms!, "data.export")) bad("Your role can't export data.");
        if (given(args, "action") || given(args, "before")) bad("export takes only after.");
        const from = Number(args.after ?? 0);
        if (!from) await auditAs(ws, session.user, { action: "audit.exported", meta: { format: "mcp" } });
        const rows = await listAudit(ws, { afterSeq: from, limit: EXPORT_PAGE });
        return { entries: rows.map(auditJson), next_after: rows.length === EXPORT_PAGE ? rows.at(-1)!.seq : null };
      }
      const action = text(args.action);
      if (action && !(action in AUDIT_ACTIONS)) bad(`No kind "${action}". There are: ${Object.keys(AUDIT_ACTIONS).join(", ")}.`);
      const rows = await listAudit(ws, { beforeSeq: given(args, "before") ? Number(args.before) : undefined, limit: LOG_PAGE + 1, action }), page = rows.slice(0, LOG_PAGE);
      return {
        entries: page.map(e => ({ seq: e.seq, at: e.at, action: e.action, what: auditLabel(e.action), who: e.actorLabel, target: e.targetLabel, details: e.meta, ip: e.ip })),
        next_before: rows.length > LOG_PAGE ? page.at(-1)!.seq : null, ...(args.check === true ? { check: await verifyChain(ws) } : {}),
      };
    },
  }),
  appTool({
    name: "find_person_data",
    settings: true,
    description: "What Crumb holds about one person, by email, for a data request: how much of each kind. everything: true returns the data itself, and the security log notes it. Files and recordings are listed by name. Admins only.",
    input: { properties: { email: { type: "string" }, everything: { type: "boolean" } }, required: ["email"] },
    async run({ args }) {
      const email = String(args.email);
      if (args.everything === true) return JSON.parse(ok(await exportPerson(email)).value!) as unknown;
      return ok(await findPerson(email)).value;
    },
  }),
];

export const PRIVACY_WRITE_TOOLS = [
  appTool({
    name: "update_privacy",
    writes: true,
    settings: true,
    description: "Change where Crumb's AI may read and what is removed from customers' text before it is stored. What was stored before stays as it is. What you leave out stays. Admins only.",
    input: { properties: { ai: { type: "boolean", description: "false turns every AI feature off." }, ai_off_for: { type: "array", items: { type: "string" }, maxItems: AI_SOURCES.length, description: "Sources from get_privacy that AI never reads. Replaces the list." }, backup_ai: { type: "boolean", description: "Use the backup AI server when the main one is busy." }, remove_from_text: { type: "array", items: { type: "string", enum: BASIC_REDACT_KINDS }, maxItems: BASIC_REDACT_KINDS.length, description: `Any of: ${BASIC_REDACT_KINDS.join(", ")}. Replaces the list.` } } },
    async run({ session, args }) {
      security(session);
      if (!Object.keys(args).some(k => given(args, k))) bad("Say what to change.");
      const w = session.workspace, kinds = args.remove_from_text as string[] | undefined, wrong = kinds?.find(k => !(BASIC_REDACT_KINDS as readonly string[]).includes(k));
      if (wrong !== undefined) bad(`remove_from_text takes: ${BASIC_REDACT_KINDS.join(", ")}.`);
      if (["ai", "ai_off_for", "backup_ai"].some(k => given(args, k))) {
        const all = given(args, "ai_off_for") ? await sourcesFor(w.id) : [];
        ok(await saveAiSettings({
          aiDisabled: given(args, "ai") ? args.ai !== true : w.aiDisabled, aiFallbackDisabled: given(args, "backup_ai") ? args.backup_ai !== true : w.aiFallbackDisabled,
          aiOffSources: given(args, "ai_off_for") ? (args.ai_off_for as string[]).map(v => named(all, v, "source").value) : w.aiOffSources ?? [],
        }));
      }
      if (kinds) ok(await saveRedaction(kinds));
      return { ok: true, ...settingsOut(await reread(session)) };
    },
  }),
  appTool({
    name: "save_retention_rule",
    writes: true,
    settings: true,
    description: `Delete old records by themselves, for good: requests with no activity for that long, captured messages, session replays or page logs. When the rule would delete records right away, the first call says how many and changes nothing. Show that to the person, then pass delete_now: true. From ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS} days. Admins only.`,
    input: { properties: { delete: { type: "string", enum: Object.keys(KINDS) }, from: { type: "string", description: "A source from get_privacy, or \"all\" (the default). A source's own rule wins over all." }, after_days: { type: "integer" }, delete_now: { type: "boolean" } }, required: ["delete", "after_days"] },
    async run({ session, args }) {
      security(session);
      const ws = session.workspace.id, kind = KINDS[args.delete as keyof typeof KINDS], days = Number(args.after_days);
      if (days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) bad(`Keep between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days.`);
      if ((kind === "replays" || kind === "logs") && given(args, "from") && !/^all$/i.test(String(args.from).trim())) bad(`A rule for ${args.delete} covers all sources.`);
      const source = given(args, "from") ? await findSource(ws, args.from) : "*", n = await countDue({ workspaceId: ws, kind, source, days });
      if (n && args.delete_now !== true) return { ok: false, saved: false, would_delete_now: n, rule: ruleOut({ kind, source, days }), note: "Nothing was changed. Deleted records can't be brought back. Show this to the person, then call again with delete_now: true." };
      ok(await addRetentionRule({ kind, source, days }));
      return { ok: true, deletes_within_hours: n, retention: (await loadRules(ws)).map(ruleOut) };
    },
  }),
  appTool({
    name: "remove_retention_rule",
    writes: true,
    settings: true,
    description: "Stop deleting old records by a rule. When the rule for all sources is shorter, it takes over and deletes more: the first call says how much and changes nothing, and delete_now: true goes on. Admins only.",
    input: { properties: { delete: { type: "string", enum: Object.keys(KINDS) }, from: { type: "string", description: "The rule's source, or \"all\" (the default)." }, delete_now: { type: "boolean" } }, required: ["delete"] },
    async run({ session, args }) {
      security(session);
      const ws = session.workspace.id, kind = KINDS[args.delete as keyof typeof KINDS], source = given(args, "from") ? await findSource(ws, args.from) : "*", rules = await loadRules(ws);
      const rule = rules.find(r => r.kind === kind && r.source === source) ?? bad(`No such rule. ${rules.length ? `There are: ${rules.map(r => `${kindOut(r.kind)} from ${sourceOut(r.source)}`).join(", ")}.` : "There are none."}`);
      const next = rule.source === "*" ? undefined : rules.find(r => r.kind === kind && r.source === "*" && r.days < rule.days), n = next ? await countDue({ ...rule, days: next.days }) : 0;
      if (n && args.delete_now !== true) return { ok: false, removed: false, would_delete_now: n, because_of: ruleOut(next!), note: "Nothing was changed. Without this rule, the one for all sources applies. Show this to the person, then call again with delete_now: true." };
      ok(await removeRetentionRule(rule.id));
      return { ok: true, removed: ruleOut(rule), retention: (await loadRules(ws)).map(ruleOut) };
    },
  }),
  appTool({
    name: "erase_person",
    writes: true,
    settings: true,
    description: "Erase one person's data for good, for a data request: their requests, messages, files, recordings and events. Their company stays. The first call says how much there is and changes nothing. Show that to the person who asked you, then call again with erase: true. Admins only.",
    input: { properties: { email: { type: "string" }, erase: { type: "boolean" } }, required: ["email"] },
    async run({ args }) {
      const email = String(args.email), found = ok(await findPerson(email)).value!;
      if (!found.found) return { ok: false, erased: false, note: `Crumb holds nothing about ${found.email}.` };
      if (args.erase !== true) return { ok: false, erased: false, would_erase: found, backups_keep_days: backupWindowDays(), note: "Nothing was changed. This can't be undone. Show this to the person, then call again with erase: true." };
      const r = ok(await deletePerson(email)).value!;
      return { ok: true, erased: found.email, counts: r.counts, backups_keep_days: r.backupWindowDays };
    },
  }),
  appTool({
    name: "set_health_protection",
    writes: true,
    settings: true,
    description: "Hide health information in requests and files, and keep the sealed originals for a while or not at all. What you leave out stays. Part of Crumb Enterprise. Admins only.",
    input: { properties: { on: { type: "boolean" }, scan_files: { type: "boolean" }, keep_originals: { type: "boolean" }, keep_originals_days: { type: "integer", enum: [7, 30, 90, 365] as unknown as string[] } } },
    async run({ session, args }) {
      security(session);
      if (!Object.keys(args).some(k => given(args, k))) bad("Say what to change.");
      const w = session.workspace, pick = (k: string, was: boolean) => (given(args, k) ? args[k] === true : was);
      ok(await savePhi({ on: pick("on", w.redactKinds.includes("phi")), scanFiles: pick("scan_files", w.phiScanFiles), vault: pick("keep_originals", w.phiVault), vaultDays: Number(args.keep_originals_days ?? w.phiVaultDays) }));
      return { ok: true, health_information: settingsOut(await reread(session)).health_information };
    },
  }),
  appTool({
    name: "report_health_information",
    writes: true,
    description: "Report a request that still shows health information. Its text is hidden from everyone at once, until a reviewer has looked at it. Don't repeat the health information in the note.",
    input: { properties: { short_id: { type: "string" }, note: { type: "string", description: "Where it is, like \"second reply\"." } }, required: ["short_id"] },
    async run({ session, args }) {
      const [it] = await findItems(session.workspace.id, [String(args.short_id)]);
      ok(await reportPhiAction(it!.shortId, text(args.note) ?? ""));
      return { ok: true, short_id: it!.shortId, hidden: true };
    },
  }),
  appTool({
    name: "resolve_health_report",
    writes: true,
    description: "Close a report of health information. false_alarm brings the text back as it was, for everyone. real returns the page where a reviewer reads the original and names what to take out, because those words must not pass through an assistant. Reviewers only.",
    input: { properties: { short_id: { type: "string" }, outcome: { type: "string", enum: ["false_alarm", "real"] }, note: { type: "string" } }, required: ["short_id", "outcome"] },
    async run({ session, args, link }) {
      if (!isPhiReviewer(session.user)) bad("Only PHI reviewers can resolve reports.");
      const [it] = await findItems(session.workspace.id, [String(args.short_id)]);
      const [open] = await db.select({ id: phiIncidents.id }).from(phiIncidents).where(and(eq(phiIncidents.workspaceId, session.workspace.id), eq(phiIncidents.itemId, it!.id), eq(phiIncidents.status, "open"))).limit(1);
      if (!open) return bad(`${it!.shortId} has no open report.`);
      if (args.outcome === "real") return { ok: false, resolved: false, open: link(`/thread/${it!.shortId}`), note: "A reviewer finishes this on the request's page." };
      ok(await resolvePhiAction(it!.shortId, open.id, "release", [], text(args.note) ?? ""));
      return { ok: true, short_id: it!.shortId, hidden: false };
    },
  }),
  appTool({
    name: "run_spot_check",
    writes: true,
    description: "Check a random sample of requests for health information that was missed. start draws the sample and gives the first request, mark says what you found and gives the next one, next shows where a check stands, and finish closes it early. missed also hides that request from everyone. Reviewers only.",
    input: { properties: { action: { type: "string", enum: ["start", "next", "mark", "finish"] }, size: { type: "integer", enum: SPOT_SIZES as unknown as string[] }, spot_check_id: { type: "string" }, short_id: { type: "string", description: "With mark: the request you read." }, result: { type: "string", enum: ["clean", "missed"] }, note: { type: "string", description: "Where it is. Don't repeat the health information." } }, required: ["action"] },
    async run({ session, args }) {
      const ws = session.workspace.id;
      let id = text(args.spot_check_id);
      if (args.action === "start") id = ok(await startSpotCheckAction(Number(args.size ?? bad("size is required to start: 100, 500 or 1000.")))).value!;
      else {
        if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return bad("spot_check_id is required. get_privacy lists them.");
        if (args.action === "finish") ok(await finishSpotCheckAction(id));
        if (args.action === "mark") {
          if (!given(args, "short_id") || !given(args, "result")) bad("mark needs short_id and result.");
          const [it] = await findItems(ws, [String(args.short_id)]);
          ok(await markSpotItemAction(id, it!.id, args.result as "clean" | "missed", text(args.note) ?? ""));
        }
      }
      const { state } = ok(await loadSpotCheck(ws, session.user, id)), n = state.next;
      return { ok: true, spot_check_id: state.id, size: state.size, checked: state.checked, missed: state.missed, finished: state.finished, next: n ? { short_id: n.shortId, title: n.title, body: n.body, replies: n.replies } : null };
    },
  }),
  appTool({
    name: "update_sign_in",
    writes: true,
    settings: true,
    description: "Require company sign-in for the team or stop requiring it, or remove the connection, after which the team signs in by email links again and a person has to set it up from the start. A person makes or changes a connection on the page from get_sign_in. Admins only.",
    input: { properties: { required: { type: "boolean" }, remove: { type: "boolean" } } },
    async run({ session, args }) {
      security(session);
      if (given(args, "required") === (args.remove === true)) bad("Pass required or remove.");
      const [c] = await db.select({ id: ssoConnections.id }).from(ssoConnections).where(eq(ssoConnections.workspaceId, session.workspace.id));
      if (!c) bad("There is no connection yet. get_sign_in has the page where a person sets it up.");
      if (args.remove === true) { ok(await removeConnection()); return { ok: true, removed: true }; }
      ok(await setEnforced(args.required === true));
      return { ok: true, required: args.required === true };
    },
  }),
  appTool({
    name: "set_sign_in_domain",
    writes: true,
    settings: true,
    description: "Add one of the company's email domains for company sign-in, check its DNS record, or remove it. add answers with the record to make. Removing the last checked domain stops requiring company sign-in. Admins only.",
    input: { properties: { domain: { type: "string", description: "Like acme.com." }, action: { type: "string", enum: ["add", "check", "remove"] } }, required: ["domain", "action"] },
    async run({ session, args }) {
      security(session);
      const ws = session.workspace.id, name = normalizeDomain(String(args.domain)) ?? bad("Enter your company's email domain, like acme.com.");
      if (args.action === "add") ok(await addDomain(name));
      const d = named((await domainsOf(ws)).map(x => ({ ...x, name: x.domain })), name, "domain");
      if (args.action === "check") ok(await verifyDomain(d.id));
      if (args.action === "remove") { ok(await removeDomain(d.id)); return { ok: true, removed: d.domain }; }
      return { ok: true, ...domainOut((await domainsOf(ws)).find(x => x.id === d.id)!) };
    },
  }),
  appTool({
    name: "set_group_role",
    writes: true,
    settings: true,
    description: "Choose the role everyone in an identity provider's group gets, or \"none\" to leave their roles alone. It applies at once, but not to owners or people whose role was set in Crumb. Admins only.",
    input: { properties: { group: { type: "string", description: "The group's name from get_sign_in." }, role: { type: "string", description: "A role's name from list_team, or \"none\"." } }, required: ["group", "role"] },
    async run({ session, args }) {
      security(session);
      const ws = session.workspace.id, g = named(await groupsOf(ws), args.group, "group"), role = /^none$/i.test(String(args.role).trim()) ? null : named(await groupRoles(ws), args.role, "role");
      const n = ok(await setGroupRole(g.id, role?.id ?? "")).value;
      return { ok: true, group: g.name, gives_role: role?.name ?? null, people_changed: n };
    },
  }),
  appTool({
    name: "revoke_scim_token",
    writes: true,
    settings: true,
    description: "Revoke a SCIM token for good. The identity provider that uses it stops syncing until a person makes a new one. Admins only.",
    input: { properties: { token: { type: "string", description: "token_id or starts_with from get_sign_in." } }, required: ["token"] },
    async run({ session, args }) {
      security(session);
      const t = named(await tokensOf(session.workspace.id), args.token, "token");
      ok(await revokeScimToken(t.id));
      return { ok: true, revoked: `${t.name}…` };
    },
  }),
  appTool({
    name: "apply_for_program",
    writes: true,
    settings: true,
    description: "Apply for 12 months of the Team plan for free: an open-source project with a public GitHub repository and an OSI-approved license, or a startup on your sign-in email's domain. For a startup, the person must tell you that it is under 3 years old and has raised under $5M before you pass startup_confirmed. The answer comes at once.",
    input: { properties: { as: { type: "string", enum: ["open_source", "startup"] }, repository: { type: "string", description: "For open_source: https://github.com/owner/repo." }, website: { type: "string", description: "For startup." }, startup_confirmed: { type: "boolean" } }, required: ["as"] },
    async run({ session, args }) {
      const code = await applyToProgram(session, { kind: args.as === "startup" ? "startup" : "oss", repo: String(args.repository ?? ""), website: String(args.website ?? ""), attest: args.startup_confirmed === true });
      if (code !== "ok") return bad(PROGRAM_MESSAGES[code]);
      return { ok: true, plan: "team", free_until: (await reread(session)).trialEndsAt };
    },
  }),
];
