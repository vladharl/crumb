import type { ReactNode } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, asc, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { accounts, accountUsers, db, inboundCaptures, items, routingRules, workspaceUsers, type Workspace } from "@crumb/db";
import { BrandMark, BrandName, Ic, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { can, may } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { isDemo } from "@/lib/demo";
import { isCloud } from "@/lib/tier";
import { hasFeature, integrationsAllowed, slackAllowed } from "@/lib/entitlements";
import { emailConfigured } from "@/lib/email";
import { originFromHeaders } from "@/lib/origin";
import { formatArr } from "@/lib/priority";
import { matchesEverything } from "@/lib/routing";
import { SAMPLE_ACCOUNT_EXTERNAL_ID } from "@/lib/samples";
import { buildInboxAddress, inboundSecret } from "@/lib/inbound-address";
import { assistantName, firstAsks, OPTIONS, QUESTIONS, readSetup, replyPlace, stepFrom, type Assistant, type SetupQuestion, type SetupStepNo } from "@/lib/setup";
import { connectedAssistant } from "@/lib/assistants";
import type { OAuthProvider } from "@/lib/integrations/state";
import { zendeskSignInReady } from "@/lib/integrations/feedback/zendesk-oauth";
import type { ConnectionView } from "@/lib/integrations/feedback/connections";
import { listConnections } from "@/lib/integrations/feedback/connections";
import { offeredOptions } from "@/lib/integrations/feedback/offered";
import { slackConfigured } from "@/lib/slack/install";
import { linearConfigured } from "@/lib/integrations/linear";
import { jiraConfigured } from "@/lib/integrations/jira";
import { githubConfigured } from "@/lib/integrations/github";
import { discordConfigured } from "@/lib/integrations/discord";
import { readDiscord } from "@/lib/integrations/discord-config";
import { readGithubIngest } from "@/lib/integrations/github-ingest-config";
import { crmConfigured, getCrmAdapter } from "@/lib/integrations/crm";
import { SALESFORCE_PACKAGE_INSTALL_URL } from "@/lib/integrations/crm/salesforce-package";
import { readPortal } from "@/lib/portal/config";
import { UpgradeNotice } from "@/components/UpgradeNotice";
import { connectProblem } from "@/app/(app)/settings/integrations/banners";
import { ConnectSource } from "@/app/(app)/settings/integrations/FeedbackConnectors";
import { ConnectSlackButton } from "@/app/(app)/settings/integrations/SlackActions";
import { ConnectLinearButton } from "@/app/(app)/settings/integrations/LinearActions";
import { ConnectJiraButton, JiraSitePicker } from "@/app/(app)/settings/integrations/JiraActions";
import { ConnectGithubButton } from "@/app/(app)/settings/integrations/GithubActions";
import { GithubIngestCard } from "@/app/(app)/settings/integrations/GithubIngestCard";
import { GithubRepoPicker } from "@/app/(app)/settings/integrations/GithubRepoPicker";
import { ConnectDiscordButton, DiscordSettings } from "@/app/(app)/settings/integrations/DiscordActions";
import { ConnectHubspotButton, ConnectSalesforceButton, CrmArrFieldPicker } from "@/app/(app)/settings/integrations/CrmActions";
import { StripeConnectForm } from "@/app/(app)/settings/integrations/StripeCard";
import { TrackerDefaultPicker } from "@/app/(app)/settings/integrations/TrackerDefaultPicker";
import { AzureDevopsConnectForm, ServicenowConnectForm } from "@/app/(app)/settings/integrations/TrackerCards";
import { ToolImport } from "@/app/(app)/settings/account-mapping/ToolImport";
import { ImportPanel } from "@/app/(app)/accounts/import/ImportPanel";
import { AddAssistant, Asks } from "./Assistant";
import { Choices, ConnectBox, CopyLine, FinishButton, Follow, PublishIdeas, Question, RequestsFile } from "./Guide";
import s from "./start.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Get started" };

const PROVIDERS: readonly OAuthProvider[] = ["zendesk", "slack", "linear", "jira", "github", "hubspot", "salesforce", "discord"];
const FEEDBACK_KEYS = new Set(["zendesk", "intercom", "freshdesk", "gong"]);

const ASK: Record<SetupQuestion, { title: string; sub: string; placeholder: string }> = {
  feedback: { title: "Where do customers tell you things today?", sub: "Pick the busiest place. You can add the others later.", placeholder: "Choose a place" },
  revenue: { title: "Where do you keep what customers pay?", sub: "Crumb puts the requests with the most revenue behind them first.", placeholder: "Choose a place" },
  work: { title: "Where does your team track its work?", sub: "You turn a request into a ticket there with one click.", placeholder: "Choose a tool" },
};

const EXAMPLE = [
  { title: "Export the report to Excel", who: "Harbor Analytics", arr: 18_000_00 },
  { title: "Login page is blank in Safari", who: "Tidewell", arr: 96_000_00 },
  { title: "Invite more than one teammate at once", who: "Birchline", arr: 7_000_00 },
  { title: "Send the weekly report by email", who: "Northpeak", arr: 54_000_00 },
];

type Row = { shortId?: string; title: string; who: string; arr: number };

const notSample = or(isNull(accounts.externalCrmId), ne(accounts.externalCrmId, SAMPLE_ACCOUNT_EXTERNAL_ID));

// The workspace's own requests, samples left out.
async function ownRequests(ws: string, byRevenue: boolean) {
  const mine = and(eq(items.workspaceId, ws), notSample);
  const [rows, [n], [held], [paying], [imported]] = await Promise.all([
    db.select({ shortId: items.shortId, title: items.title, who: accounts.name, arr: accounts.arrCents, status: items.status })
      .from(items).innerJoin(accounts, eq(accounts.id, items.accountId))
      .where(and(mine, ne(items.status, "duplicate")))
      .orderBy(...(byRevenue ? [desc(sql`${items.status} = 'open'`), desc(accounts.arrCents)] : []), desc(items.createdAt), asc(items.id)).limit(4),
    db.select({ n: sql<number>`count(*)::int` }).from(items).innerJoin(accounts, eq(accounts.id, items.accountId)).where(mine),
    db.select({ n: sql<number>`count(*)::int` }).from(inboundCaptures).where(and(eq(inboundCaptures.workspaceId, ws), eq(inboundCaptures.status, "pending"))),
    db.select({ n: sql<number>`count(*)::int` }).from(accounts).where(and(eq(accounts.workspaceId, ws), notSample, sql`${accounts.arrCents} > 0`)),
    db.select({
      file: sql<boolean>`coalesce(bool_or(${items.source} = 'import'), false)`,
      board: sql<boolean>`coalesce(bool_or(${items.source} IN ('canny', 'productboard', 'aha', 'experience_cloud')), false)`,
    }).from(items).where(eq(items.workspaceId, ws)),
  ]);
  return { rows, count: n?.n ?? 0, held: held?.n ?? 0, paying: paying?.n ?? 0, file: !!imported?.file, board: !!imported?.board };
}

type Mine = Awaited<ReturnType<typeof ownRequests>>;

// Is the picked tool really there? Read from the connection, never from the answer.
function connectedTo(q: SetupQuestion, pick: string | undefined, ws: Workspace, conns: ConnectionView[], mine: Mine): boolean {
  switch (pick) {
    case undefined: return false;
    case "none": return q !== "feedback" || readPortal(ws.portal).enabled;
    case "file": return q === "feedback" ? mine.file : mine.paying > 0;
    case "board": return mine.board;
    case "email": return mine.count > 0 || mine.held > 0;
    case "slack": return !!ws.slackBotToken;
    case "discord": return !!readDiscord(ws.discord).guildId;
    case "github": return !!ws.githubAppInstallId;
    case "hubspot": return !!ws.hubspotAccessToken;
    case "salesforce": return !!ws.salesforceAccessToken;
    case "stripe": return !!ws.billingStripeKey;
    case "linear": return !!ws.linearAccessToken;
    // Connected without a site: the login reaches several and one is still to be picked.
    case "jira": return !!ws.jiraAccessToken && !!ws.jiraCloudId;
    case "azure_devops": return !!ws.trackers?.azureDevops && !ws.trackers.azureDevops.brokenAt;
    case "servicenow": return !!ws.trackers?.servicenow && !ws.trackers.servicenow.brokenAt;
    default: return conns.some(c => c.provider === pick);
  }
}

const Good = ({ children }: { children: ReactNode }) => (
  <p className={s.good} role="status"><Ic.check style={{ width: 14, height: 14, flex: "none" }} />{children}</p>
);

export default async function StartPage(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const search = await props.searchParams;
  const { workspace: ws, user } = await getActiveSession();
  if (isDemo(ws) || !may(user, "settings.manage") || !may(user, "connections.manage")) redirect("/home");

  const cloud = isCloud();
  const showArr = can(await getPerms(), "arr.view");
  const origin = originFromHeaders(await headers()) ?? "";

  // Two ways in, and either is enough: from an assistant, or in Crumb itself with
  // the four questions below. ?path=tools opens the first question still open.
  if (search.path === "assistant" || (!search.step && search.path !== "tools")) {
    const assistant = await connectedAssistant(user.id);
    const adding = search.path === "assistant";
    return (
      <Frame later={adding && !assistant} see={<Chat showArr={showArr} />}>
        {!adding ? <Ways assistant={assistant} />
          : assistant ? <Connected assistant={assistant} />
          : <><AddAssistant address={`${origin}/api/mcp`} cloud={cloud} /><div className={s.nav} style={{ marginTop: 0 }}><Link href="/start" className={`btn lg ghost ${s.flush}`}>Back</Link></div></>}
      </Frame>
    );
  }

  const conns = await listConnections(ws.id);
  const inUse = conns.map(c => c.provider);
  const answers = readSetup(ws.setup);
  // A tool that isn't offered any more is no answer, unless it is connected.
  if (answers.feedback && !offeredOptions([{ value: answers.feedback }], inUse).length) delete answers.feedback;
  const wantsRevenue = showArr && answers.revenue !== "none";
  const mine = await ownRequests(ws.id, wantsRevenue);
  const done = Object.fromEntries(QUESTIONS.map(q => [q, connectedTo(q, answers[q], ws, conns, mine)])) as Record<SetupQuestion, boolean>;
  const step = stepFrom(search.step, done);
  // The step stays in the address, so a tool that gets connected shows what came
  // in before the next question.
  if (search.step !== String(step)) redirect(`/start?step=${step}`);
  const question = QUESTIONS[step - 1] ?? null;

  const back = PROVIDERS.find(p => search[p]);
  const problem = back ? connectProblem(back, search[back], cloud) : null;

  return (
    <Frame later={step < 5} see={<See step={step} answers={answers} done={done} mine={mine} showArr={showArr} emailOthers={ws.emailOtherSources} slug={ws.slug} origin={origin} />}>
          {step < 5 && <Progress step={step} />}
          {question ? (
            <>
              <div><h1>{ASK[question].title}</h1><p className={s.sub}>{ASK[question].sub}</p></div>
              <div className={s.body}>
                <Question
                  key={question} question={question} value={answers[question] ?? null} label={ASK[question].title} placeholder={ASK[question].placeholder}
                  // Forwarded email needs a mail domain on this server.
                  options={offeredOptions(OPTIONS[question], inUse).filter(o => o.value !== "email" || (process.env.CRUMB_INBOUND_DOMAIN?.trim() && inboundSecret()))}
                />
                {problem && <p className={s.problem} role="alert">{problem}</p>}
                {answers[question] && <Connect q={question} pick={answers[question]!} step={step as 1 | 2 | 3} ws={ws} userId={user.id} on={done[question]} cloud={cloud} origin={origin} conns={conns} showArr={showArr} />}
              </div>
              <Nav step={step} next={done[question] ? "Continue" : "Skip for now"} primary={done[question]} />
            </>
          ) : step === 4 ? <Settings ws={ws} userId={user.id} place={replyPlace(answers.feedback)} perms={{ rules: may(user, "rules.manage"), reply: may(user, "requests.edit") }} />
            : <Finish mine={mine} wayIn={done.feedback} money={wantsRevenue && mine.paying > 0} />}
    </Frame>
  );
}

function Frame({ later, see, children }: { later: boolean; see: ReactNode; children: ReactNode }) {
  return (
    <div className={s.app}>
      <header className={s.top}>
        <Link href="/home" className={s.brand} aria-label="Crumb home"><BrandMark width={28} height={28} /><BrandName height={15} /></Link>
        {later && <Link href="/home" className="btn ghost" style={{ textDecoration: "none" }}>Finish later</Link>}
      </header>
      <main className={s.main}>
        <section className={s.ask}>{children}</section>
        <section className={s.see} aria-label="What this does">{see}</section>
      </main>
    </div>
  );
}

function Ways({ assistant }: { assistant: Assistant | null }) {
  const name = assistant ? assistantName(assistant) : "your AI assistant";
  return (
    <>
      <h1>Get started with Crumb</h1>
      <div className={s.body}>
        <section className={s.way}>
          <h2>Use it from {name}</h2>
          <p>{assistant ? `Read, answer and plan customer requests by asking ${name}.` : "Add Crumb to ChatGPT, Claude, Cursor or another assistant and ask for what you need."}</p>
          {assistant && <Good>Connected</Good>}
          <Link href="/start?path=assistant" className="btn lg primary">{assistant ? "See what to ask" : "Add to your assistant"}</Link>
        </section>
        {assistant ? (
          <section className={s.tools}>
            <div><h2>Connect your tools <Pill>Optional</Pill></h2><p>Intercom, HubSpot, Linear and more.</p></div>
            <Link href="/start?path=tools" className="btn lg">Connect</Link>
          </section>
        ) : (
          <section className={s.way}>
            <h2>Use it in Crumb</h2>
            <p>Import past requests or connect Intercom, HubSpot, Linear and more.</p>
            <Link href="/start?path=tools" className="btn lg">Set up in Crumb</Link>
          </section>
        )}
      </div>
      <div className={s.nav} style={{ marginTop: 0 }}><Link href="/home" className={`btn lg ghost ${s.flush}`}>{assistant ? "Go to Home" : "Skip for now"}</Link></div>
    </>
  );
}

function Connected({ assistant }: { assistant: Assistant }) {
  const name = assistantName(assistant);
  return (
    <>
      <div><Good>{name[0]!.toUpperCase() + name.slice(1)} is connected</Good><h1 style={{ marginTop: 12 }}>Now ask {name}</h1></div>
      <div className={s.body}>
        <Asks asks={firstAsks(assistant)} />
        <section className={s.tools}>
          <div><h2>Put the widget in your app</h2><p>Customers send you requests from there.</p></div>
          <Link href="/settings/install" className="btn lg">Get the code</Link>
        </section>
      </div>
      <div className={s.nav} style={{ marginTop: 0 }}>
        <FinishButton href="/home">Go to Home</FinishButton>
        <Link href="/start?path=tools" className="btn lg ghost">Connect your tools</Link>
      </div>
    </>
  );
}

// An example of asking an assistant. Revenue is left out for a role that can't see it.
const Chat = ({ showArr }: { showArr: boolean }) => (
  <div className={s.chat} role="img" aria-label="Example: a chat with an assistant about what customers want">
    <p>What do our customers want most?</p>
    <div>Three companies asked for XLOOKUP in Tables.{showArr && " Together they pay you $540k a year."}</div>
    <p>Put it next on the roadmap and tell them.</p>
    <div>Here is the message. Should I send it?</div>
    <blockquote>Good news. XLOOKUP in Tables is next on our roadmap. We&apos;ll write again when it&apos;s live.</blockquote>
  </div>
);

function Progress({ step }: { step: SetupStepNo }) {
  return (
    <ol className={s.steps} aria-label="Steps">
      {[1, 2, 3, 4].map(n => (
        <li key={n}>
          {n < step
            ? <Link href={`/start?step=${n}`} data-at="past" aria-label={`Step ${n} of 4`}><i /></Link>
            : <span data-at={n === step ? "now" : "next"} aria-current={n === step ? "step" : undefined} role="img" aria-label={`Step ${n} of 4`}><i /></span>}
        </li>
      ))}
    </ol>
  );
}

// Would Crumb email this workspace's customers when a request ships?
const crumbEmails = (feedback: string | undefined, others: boolean) =>
  emailConfigured() && (replyPlace(feedback) ? others : !feedback || feedback === "none");

function Nav({ step, next, primary }: { step: SetupStepNo; next: string; primary: boolean }) {
  return (
    <div className={s.nav}>
      <Link href={`/start?step=${step + 1}`} className={`btn lg ${primary ? "primary" : `ghost ${s.flush}`}`}>{next}</Link>
      <Link href={step > 1 ? `/start?step=${step - 1}` : "/start"} className="btn lg ghost">Back</Link>
    </div>
  );
}

function Connect({ q, pick, step, ws, userId, on, cloud, origin, conns, showArr }: {
  q: SetupQuestion; pick: string; step: 1 | 2 | 3; ws: Workspace; userId: string; on: boolean; cloud: boolean; origin: string;
  conns: ConnectionView[]; showArr: boolean;
}) {
  const name = OPTIONS[q].find(o => o.value === pick)!.label;
  const box = (children: ReactNode) => <ConnectBox step={step}>{children}</ConnectBox>;
  const connected = <Good>{name} is connected</Good>;
  // A sign-in this server has no app for. On self-host the Connections page has the steps.
  const oauth = (ready: boolean, button: ReactNode, before?: ReactNode) => box(ready
    ? <>{before}{button}</>
    : <p className="text-sm">{name} isn&apos;t set up on this server yet.{!cloud && <> <Link href="/settings/integrations">Connections</Link> has the steps.</>}</p>);

  if (pick === "none") {
    if (q !== "feedback") return null;
    return box(on
      ? <><Good>Your ideas page is on</Good><CopyLine text={`${origin}/${ws.slug}/ideas`} label="Copy the ideas page link" /></>
      : <><p className="text-sm">Give customers one page to post ideas and vote. You approve each post before others see it.</p><PublishIdeas /></>);
  }
  if (pick === "file") {
    return box(q === "feedback" ? <>{on && <Good>Your file is in</Good>}<RequestsFile /></>
      : !showArr ? <p className="text-sm">Your role can&apos;t see revenue, so ask an admin to add it.</p>
      : <>{on && <Good>Revenue is in</Good>}<ImportPanel columns={["name", "arr"]} canEdit addNew /></>);
  }
  if (pick === "board") return <>{on && <Good>Your past requests are in</Good>}<ToolImport /></>;

  // Everything below needs the plan. Slack is on every plan.
  if (pick !== "slack" && pick !== "email" && !integrationsAllowed(ws)) return <UpgradeNotice feature="integrations" isAdmin />;

  if (FEEDBACK_KEYS.has(pick)) {
    if (on) {
      const failed = conns.find(c => c.provider === pick)?.status === "error";
      return box(<>
        {failed ? <p className={s.problem} role="alert">{name} is connected, but the last sync failed. <Link href={`/settings/integrations#${pick}`}>See why</Link></p> : connected}
        {q === "revenue" && <p className="text-sm">Crumb uses each company&apos;s monthly spend in Intercom.</p>}
      </>);
    }
    const signIn = pick === "zendesk" && zendeskSignInReady();
    return box(<>{!signIn && <How pick={pick} />}<ConnectSource key={pick} provider={pick as "zendesk"} aiEnabled={hasFeature(ws, "ai")} signIn={signIn} /></>);
  }
  switch (pick) {
    case "email": return box(<>
      <p className="text-sm">Forward customer emails to this address. Each one shows up here.</p>
      <CopyLine text={buildInboxAddress(ws.slug, process.env.CRUMB_INBOUND_DOMAIN!.trim())} label="Copy the forwarding address" />
    </>);
    case "slack": return on
      ? box(<>{connected}<ol><li>Add an emoji named <span className="mono">crumb</span> to Slack.</li><li>Invite Crumb to the channel where customers write.</li><li>React to a message with it, and the message becomes a request.</li></ol></>)
      : slackAllowed(ws) ? oauth(slackConfigured(), <ConnectSlackButton />) : <UpgradeNotice feature="slack" isAdmin />;
    case "discord": return on ? box(<>{connected}<DiscordSettings initial={readDiscord(ws.discord)} /></>) : oauth(discordConfigured(), <ConnectDiscordButton />);
    case "github":
      if (!on) return oauth(githubConfigured(), <ConnectGithubButton />);
      return q === "feedback"
        ? <GithubIngestCard initial={readGithubIngest(ws.githubIngest)} account={ws.githubAppInstallAccount} />
        : box(<>{connected}<GithubRepoPicker key={ws.githubInstalledAt?.getTime()} scope={ws.githubRepos && { picked: ws.githubRepos.picked, allowed: ws.githubRepos.allowed }} canGrow={!!ws.githubRepos?.by?.[userId]} defaultRepo={ws.githubDefaultRepo} /></>);
    case "hubspot": case "salesforce": {
      if (!on) return oauth(crmConfigured(pick), pick === "hubspot" ? <ConnectHubspotButton /> : <ConnectSalesforceButton />,
        pick === "salesforce" && <p className="text-sm">A Salesforce admin <a href={SALESFORCE_PACKAGE_INSTALL_URL} target="_blank" rel="noopener noreferrer">installs Crumb in Salesforce</a> first. Then connect it here.</p>);
      const field = getCrmAdapter(pick).arrField(ws);
      return box(<>{connected}<p className="text-sm">{field ? <>Yearly revenue comes from <span className="mono">{field}</span>.</> : "Choose the field that holds what each customer pays you a year."}</p><CrmArrFieldPicker provider={pick} current={field} /></>);
    }
    case "stripe": return box(on ? <>{connected}<p className="text-sm">Crumb adds up each customer&apos;s active subscriptions.</p></> : <StripeConnectForm />);
    case "linear": return on ? box(<>{connected}<TrackerDefaultPicker provider="linear" current={ws.linearTeamId} /></>) : oauth(linearConfigured(), <ConnectLinearButton />);
    case "jira":
      if (ws.jiraAccessToken && !on) return box(<><p className="text-sm">Your Atlassian login reaches more than one site. Choose the one to use.</p><JiraSitePicker /></>);
      return on ? box(<>{connected}<TrackerDefaultPicker provider="jira" current={ws.jiraDefaultProjectKey} /></>) : oauth(jiraConfigured(), <ConnectJiraButton />);
    case "azure_devops": return box(on ? <>{connected}<TrackerDefaultPicker provider="azure_devops" current={ws.trackers!.azureDevops!.project} /></> : <AzureDevopsConnectForm />);
    case "servicenow": return box(on ? <>{connected}<TrackerDefaultPicker provider="servicenow" current={ws.trackers!.servicenow!.table} /></> : <ServicenowConnectForm />);
    default: return null;
  }
}

// Where the key is, for the sources that need one.
function How({ pick }: { pick: string }) {
  switch (pick) {
    case "zendesk": return <p className="text-sm">Zendesk stopped giving out new API tokens on October 27, 2026. If your team has one that still works, paste it here. If not, start with a spreadsheet of past requests.</p>;
    case "intercom": return <ol><li>In Intercom&apos;s Developer Hub, create an app for your workspace.</li><li>Copy its access token.</li></ol>;
    case "freshdesk": return <ol><li>In Freshdesk, click your picture, then Profile settings.</li><li>Copy the API key.</li></ol>;
    case "gong": return <ol><li>In Gong, a technical admin opens the API settings.</li><li>Create a key and copy both parts.</li></ol>;
    default: return null;
  }
}

async function Settings({ ws, userId, place, perms }: { ws: Workspace; userId: string; place: string | null; perms: { rules: boolean; reply: boolean } }) {
  const [people, rules] = await Promise.all([
    db.select({ value: workspaceUsers.id, label: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws.id)).orderBy(desc(sql`${workspaceUsers.id} = ${userId}`), asc(workspaceUsers.name)),
    db.select().from(routingRules).where(eq(routingRules.workspaceId, ws.id)).orderBy(asc(routingRules.position)),
  ]);
  const all = rules.find(r => r.enabled && matchesEverything(r.match) && r.assigneeId && !r.queueId);
  return (
    <>
      <div><h1>How should Crumb work for you?</h1><p className={s.sub}>You can change these later in Automation and Settings.</p></div>
      <div className={s.body}>
        <Choices people={people} meId={userId} assignee={all?.assigneeId ?? null} hours={ws.firstReplyTargetHours ?? 24}
          place={emailConfigured() ? place : null} emailOthers={ws.emailOtherSources} can={perms} />
      </div>
      <div className={s.nav}>
        <FinishButton href="/start?step=5">Finish</FinishButton>
        <Link href="/start?step=3" className="btn lg ghost">Back</Link>
      </div>
    </>
  );
}

function Finish({ mine, wayIn, money }: { mine: Mine; wayIn: boolean; money: boolean }) {
  const top = mine.rows.find(r => r.status === "open");
  if (!top) {
    return (
      <>
        <div><h1>{mine.held > 0 ? "Your first messages are in." : wayIn ? "You're set up." : "Nothing comes in yet."}</h1>
          <p className={s.sub}>{mine.held > 0 ? `${mine.held} ${mine.held === 1 ? "waits" : "wait"} in the Inbox for you to sort.` : wayIn ? "Requests show up in the Inbox as they come in." : "Look around first if you like. Home keeps a link back to these steps."}</p></div>
        <div className={s.nav} style={{ marginTop: 0 }}><Link className="btn lg primary" href={mine.held > 0 ? "/inbox" : "/home"}>{mine.held > 0 ? "Open the Inbox" : "Open Crumb"}</Link></div>
      </>
    );
  }
  return (
    <>
      <div><h1>Start with this one.</h1><p className={s.sub}>{money && top.arr > 0 ? "It has the most revenue behind it, and it's still open." : "It's your newest open request."}</p></div>
      <div className={s.body}><Rows rows={[top]} money={money} /></div>
      <div className={s.nav} style={{ marginTop: 0 }}><Link className="btn lg primary" href={`/thread/${top.shortId}`}>Open the request</Link></div>
    </>
  );
}

function Rows({ rows, money, ghost }: { rows: Row[]; money?: boolean; ghost?: boolean }) {
  return (
    <div className={`${s.list} ${ghost ? s.ghost : ""}`} aria-hidden={ghost || undefined}>
      {rows.map(r => (
        <div key={r.shortId ?? r.title} className={s.row}>
          <div style={{ minWidth: 0 }}><b>{r.title}</b><small>{r.who}</small></div>
          {money && <span className={s.amount}>{formatArr(r.arr, " a year", "Not set")}</span>}
        </div>
      ))}
    </div>
  );
}

const Example = () => <p className={s.note}>An example, not your data.</p>;

// The right side: the workspace's own requests as soon as there are any.
function See({ step, answers, done, mine, showArr, emailOthers, slug, origin }: {
  step: SetupStepNo; answers: ReturnType<typeof readSetup>; done: Record<SetupQuestion, boolean>; mine: Mine; showArr: boolean;
  emailOthers: boolean; slug: string; origin: string;
}) {
  const own = mine.count > 0;
  const n = (k: number) => `${k.toLocaleString("en-US")} ${k === 1 ? "request" : "requests"}`;
  if (step === 1) {
    if (own) return <><h2>{n(mine.count)} so far</h2><Rows rows={mine.rows} />{mine.held > 0 && <p className={s.note}>{mine.held} more {mine.held === 1 ? "waits" : "wait"} in the Inbox for you to sort.</p>}</>;
    if (mine.held > 0) return <><h2>{mine.held} {mine.held === 1 ? "message is" : "messages are"} in your Inbox to sort</h2><Rows rows={EXAMPLE} ghost /></>;
    if (done.feedback && FEEDBACK_KEYS.has(answers.feedback ?? "")) return <><Follow on /><h2>Reading what came in</h2><Rows rows={EXAMPLE} ghost /><p className={s.note}>You can continue. This goes on without you.</p></>;
    if (done.feedback && answers.feedback === "none") return <><h2>Your ideas page</h2><div className={s.paper}><p className="mono text-sm" style={{ overflowWrap: "anywhere" }}>{origin}/{slug}/ideas</p><p>Customers post an idea or vote for one.</p></div></>;
    return <><h2>Your requests show up here</h2><Rows rows={EXAMPLE} ghost /></>;
  }
  if (step === 2) {
    const money = showArr && done.revenue && answers.revenue !== "none";
    if (own && money && mine.paying > 0) return <><h2>Most revenue first</h2><Rows rows={mine.rows} money /></>;
    if (own && money) return <><Follow on /><h2>Waiting for revenue to come in</h2><Rows rows={mine.rows} money /></>;
    if (own) return <><h2>In the order they came in</h2><Rows rows={mine.rows} /></>;
    return <><h2>Most revenue first</h2><Rows rows={[...EXAMPLE].sort((a, b) => b.arr - a.arr)} money /><Example /></>;
  }
  if (step === 3) {
    const tool = done.work && answers.work !== "none" ? OPTIONS.work.find(o => o.value === answers.work)!.label : null;
    return (
      <><h2>What a ticket says</h2>
        <div className={s.paper}>{tool && <p className={s.note}>{tool}</p>}<h3>Login page is blank in Safari</h3><p>&ldquo;I get a white page after I type my password.&rdquo;</p>
          <ul><li>Asked by 3 customers</li>{showArr && <li>$96k a year from Tidewell</li>}</ul></div><Example /></>
    );
  }
  if (step === 4) {
    return (
      <><h2>When it ships</h2>
        <div className={s.paper}><p className={s.note}>To Tidewell</p><h3>Login page is blank in Safari: shipped</h3><p>You told us the page was blank after you typed your password. It works again now.</p></div>
        <p className={s.note}>{crumbEmails(answers.feedback, emailOthers) ? "Crumb sends an email when you mark a request shipped." : "Once its ticket is done, Crumb reminds you to tell the customer."} An example, not your data.</p></>
    );
  }
  return (
    <><h2>Next, when you have time</h2>
      <div className={s.list}>
        {[
          { href: "/settings/install", title: "Put the widget in your app", who: "It needs a developer. The page has every step." },
          { href: "/settings/team?invite=1", title: "Invite your team", who: "So more than one person can answer" },
          { href: "/initiatives", title: "Share your roadmap", who: "Customers see what is planned" },
        ].map(r => <Link key={r.href} href={r.href} className={s.row}><div><b>{r.title}</b><small>{r.who}</small></div><Ic.chevR style={{ width: 12, height: 12, flex: "none" }} /></Link>)}
      </div></>
  );
}
