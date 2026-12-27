import { isDemo } from "@/lib/demo";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { readSort } from "@/lib/portal/config";
import { TEAM_BOARD, listPosts, portalBoards, portalWorkspace, teamBoardAccount } from "@/lib/portal/server";
import { PublicShell, dayLabel, publicMetadata } from "../PublicShell";
import { IdeasControls, PostIdea, SignIn, SignedInAs, VoteButton } from "./IdeasClient";
import { PostStatus } from "./PostStatus";
import { publicContext } from "@/lib/public-base";
import { viewer } from "./session";
import { PORTAL_CSS } from "./styles";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";
import { cut } from "@/lib/cut";

export const dynamic = "force-dynamic";

const snippet = (s: string) => (s.length > 180 ? `${cut(s, 179).trimEnd()}…` : s);

export async function generateMetadata(props: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await props.params;
  const ws = await portalWorkspace(params.slug);
  return ws ? await publicMetadata(ws, "ideas", publicStrings(await requestLocale(ws.locale)).ideasMeta(ws.name)) : {};
}

export default async function IdeasPage(
  props: {
    params: Promise<{ slug: string }>;
    searchParams: Promise<{ board?: string; sort?: string; q?: string | string[]; signin?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const ws = await portalWorkspace(params.slug);
  if (!ws) notFound();
  const { base, onDomain } = await publicContext(ws.slug);
  const me = await viewer(ws);
  const locale = await requestLocale(ws.locale);
  const t = publicStrings(locale);
  const [themeBoards, team] = await Promise.all([portalBoards(ws), teamBoardAccount(ws, me?.id ?? null)]);
  // People at an account with a private board see it first.
  const boards = team ? [{ id: TEAM_BOARD, name: t.teamBoard }, ...themeBoards] : themeBoards;
  const board = boards.some(b => b.id === searchParams.board) ? searchParams.board! : null;
  const sort = readSort(searchParams.sort);
  const q = [searchParams.q ?? ""].flat()[0]!.slice(0, 100);
  const [posts, all] = await Promise.all([
    listPosts(ws, { viewerId: me?.id ?? null, board, sort, q }),
    // What "Already posted?" matches against while typing.
    listPosts(ws, { viewerId: null, sort: "top", limit: 300 }),
  ]);
  const boardName = new Map(boards.map(b => [b.id, b.name]));

  return (
    <PublicShell
      ws={ws}
      locale={locale}
      page="ideas"
      title={t.ideasTitle}
      lede={t.ideasLede}
      width={820}
    >
      <div className="col gap-3">
        {me && !me.blocked ? (
          <>
            <PostIdea locale={locale} slug={ws.slug} base={base} boards={boards} held={ws.portal.approval === "all"}
              posts={all.map(p => ({ shortId: p.shortId, title: p.title, body: p.body, votes: p.votes }))} />
            <SignedInAs locale={locale} slug={ws.slug} name={me.name} />
          </>
        ) : (
          <SignIn locale={locale} slug={ws.slug} next={`${base}/ideas`} expired={searchParams.signin === "expired"} github={!onDomain && !isDemo(ws) && !!process.env.GITHUB_APP_CLIENT_ID?.trim()} base={base} />
        )}
      </div>

      <IdeasControls locale={locale} boards={boards} />

      {posts.length === 0 ? (
        <p className="text-md note">{q || board ? t.noMatch : t.noIdeas}</p>
      ) : (
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {posts.map(p => (
            <li key={p.id} className="portal-row row-open">
              <VoteButton locale={locale} slug={ws.slug} itemId={p.id} votes={p.votes} voted={p.voted} signedIn={!!me} />
              <article className="col gap-2" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                <h2><Link href={`${base}/ideas/${p.shortId}`} className="row-go">{p.title}</Link></h2>
                {p.body.trim() && <p className="text-sm note" style={{ margin: 0 }}>{snippet(p.body.trim())}</p>}
                <div className="portal-meta">
                  <PostStatus locale={locale} status={p.status} />
                  {p.private && <span>{t.privateToTeam}</span>}
                  {p.boardId && boardName.has(p.boardId) && <span>{boardName.get(p.boardId)}</span>}
                  <span>{t.comments(p.comments)}</span>
                  <time dateTime={p.createdAt.toISOString()}>{dayLabel(p.createdAt, locale)}</time>
                </div>
              </article>
            </li>
          ))}
        </ol>
      )}
      <style dangerouslySetInnerHTML={{ __html: PORTAL_CSS }} />
    </PublicShell>
  );
}
