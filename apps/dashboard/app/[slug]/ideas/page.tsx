import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { readSort } from "@/lib/portal/config";
import { TEAM_BOARD, TEAM_BOARD_NAME, listPosts, portalBoards, portalWorkspace, teamBoardAccount } from "@/lib/portal/server";
import { PublicShell, dayLabel, publicMetadata } from "../PublicShell";
import { IdeasControls, PostIdea, SignIn, SignedInAs, VoteButton } from "./IdeasClient";
import { PostStatus } from "./PostStatus";
import { viewer } from "./session";
import { PORTAL_CSS } from "./styles";

export const dynamic = "force-dynamic";

const snippet = (s: string) => (s.length > 180 ? `${s.slice(0, 179).trimEnd()}…` : s);

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const ws = await portalWorkspace(params.slug);
  return ws ? publicMetadata(ws, "ideas", `Ideas for ${ws.name}: post one, vote on the rest.`) : {};
}

export default async function IdeasPage({ params, searchParams }: {
  params: { slug: string };
  searchParams: { board?: string; sort?: string; q?: string; signin?: string };
}) {
  const ws = await portalWorkspace(params.slug);
  if (!ws) notFound();
  const me = await viewer(ws);
  const [themeBoards, team] = await Promise.all([portalBoards(ws), teamBoardAccount(ws, me?.id ?? null)]);
  // People at an account with a private board see it first.
  const boards = team ? [{ id: TEAM_BOARD, name: TEAM_BOARD_NAME }, ...themeBoards] : themeBoards;
  const board = boards.some(b => b.id === searchParams.board) ? searchParams.board! : null;
  const sort = readSort(searchParams.sort);
  const q = (searchParams.q ?? "").slice(0, 100);
  const [posts, all] = await Promise.all([
    listPosts(ws, { viewerId: me?.id ?? null, board, sort, q }),
    // What "Already posted?" matches against while typing.
    listPosts(ws, { viewerId: null, sort: "top", limit: 300 }),
  ]);
  const boardName = new Map(boards.map(b => [b.id, b.name]));

  return (
    <PublicShell
      ws={ws}
      page="ideas"
      title="Ideas"
      lede="Vote on what you want next, or post your own."
      width={820}
    >
      <div className="col gap-3">
        {me && !me.blocked ? (
          <>
            <PostIdea slug={ws.slug} boards={boards} held={ws.portal.approval === "all"}
              posts={all.map(p => ({ shortId: p.shortId, title: p.title, body: p.body, votes: p.votes }))} />
            <SignedInAs slug={ws.slug} name={me.name} />
          </>
        ) : (
          <SignIn slug={ws.slug} next={`/${ws.slug}/ideas`} expired={searchParams.signin === "expired"} github={!!process.env.GITHUB_APP_CLIENT_ID?.trim()} />
        )}
      </div>

      <IdeasControls boards={boards} />

      {posts.length === 0 ? (
        <p className="text-md note">{q || board ? "No ideas match." : "No ideas yet. Post the first one."}</p>
      ) : (
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {posts.map(p => (
            <li key={p.id} className="portal-row">
              <VoteButton slug={ws.slug} itemId={p.id} votes={p.votes} voted={p.voted} signedIn={!!me} />
              <article className="col gap-2" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                <h2><Link href={`/${ws.slug}/ideas/${p.shortId}`}>{p.title}</Link></h2>
                {p.body.trim() && <p className="text-sm note" style={{ margin: 0 }}>{snippet(p.body.trim())}</p>}
                <div className="portal-meta">
                  <PostStatus status={p.status} />
                  {p.private && <span>Private to your team</span>}
                  {p.boardId && boardName.has(p.boardId) && <span>{boardName.get(p.boardId)}</span>}
                  <span>{p.comments} {p.comments === 1 ? "comment" : "comments"}</span>
                  <time dateTime={p.createdAt.toISOString()}>{dayLabel(p.createdAt)}</time>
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
