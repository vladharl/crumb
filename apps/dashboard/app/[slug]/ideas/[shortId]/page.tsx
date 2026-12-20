import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPost, portalBoards, portalWorkspace, postComments } from "@/lib/portal/server";
import { PublicShell, dayLabel, publicMetadata } from "../../PublicShell";
import { CommentForm, SignIn, SignedInAs, VoteButton } from "../IdeasClient";
import { PostStatus } from "../PostStatus";
import { viewer } from "../session";
import { PORTAL_CSS } from "../styles";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: { slug: string; shortId: string } }): Promise<Metadata> {
  const ws = await portalWorkspace(params.slug);
  const post = ws ? await getPost(ws, params.shortId, null) : null;
  return ws && post ? { ...publicMetadata(ws, "ideas", post.body.slice(0, 160) || post.title), title: { absolute: `${post.title} · ${ws.name} ideas` } } : {};
}

export default async function IdeaPage({ params, searchParams }: {
  params: { slug: string; shortId: string };
  searchParams: { signin?: string };
}) {
  const ws = await portalWorkspace(params.slug);
  if (!ws) notFound();
  const me = await viewer(ws);
  const post = await getPost(ws, params.shortId, me?.id ?? null);
  if (!post) notFound();
  const [comments, boards] = await Promise.all([postComments(post), portalBoards(ws)]);
  const board = boards.find(b => b.id === post.boardId);

  return (
    <PublicShell ws={ws} page="ideas" title={post.title} width={720}>
      <Link href={`/${ws.slug}/ideas`} className="text-sm muted" style={{ marginTop: -16 }}>← All ideas</Link>
      <div className="portal-row" style={{ borderTop: 0, paddingTop: 0 }}>
        <VoteButton slug={ws.slug} itemId={post.id} votes={post.votes} voted={post.voted} signedIn={!!me} />
        <div className="col gap-3" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          <div className="portal-meta">
            <PostStatus status={post.status} />
            {post.private && <span>Private to your team</span>}
            {board && <span>{board.name}</span>}
            <span>{post.author}</span>
            <time dateTime={post.createdAt.toISOString()}>{dayLabel(post.createdAt)}</time>
          </div>
          {post.body.trim() && <p className="text-md note" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{post.body.trim()}</p>}
        </div>
      </div>

      <section aria-labelledby="comments-head" className="col gap-2">
        <h2 id="comments-head" style={{ fontSize: "var(--fs-lg)" }}>{comments.length ? `${comments.length} ${comments.length === 1 ? "comment" : "comments"}` : "Comments"}</h2>
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {comments.map(c => (
            <li key={c.id} className="portal-comment col gap-1" style={{ overflowWrap: "anywhere" }}>
              <div className="portal-meta">
                <strong style={{ color: "var(--text)" }}>{c.author}</strong>
                {c.team && <span className="portal-team">{ws.name.toUpperCase()}</span>}
                <time dateTime={c.createdAt.toISOString()}>{dayLabel(c.createdAt)}</time>
              </div>
              <p className="text-sm" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{c.body}</p>
            </li>
          ))}
        </ol>
        {post.locked ? (
          <p className="text-sm muted">Comments are closed.</p>
        ) : me && !me.blocked ? (
          <>
            <CommentForm slug={ws.slug} itemId={post.id} shortId={post.shortId} />
            <SignedInAs slug={ws.slug} name={me.name} />
          </>
        ) : (
          <SignIn slug={ws.slug} next={`/${ws.slug}/ideas/${post.shortId}`} expired={searchParams.signin === "expired"} github={!!process.env.GITHUB_APP_CLIENT_ID?.trim()} />
        )}
      </section>
      <style dangerouslySetInnerHTML={{ __html: PORTAL_CSS }} />
    </PublicShell>
  );
}
