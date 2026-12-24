import { isDemo } from "@/lib/demo";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPost, portalBoards, portalWorkspace, postComments } from "@/lib/portal/server";
import { PublicShell, dayLabel, publicMetadata } from "../../PublicShell";
import { CommentForm, SignIn, SignedInAs, VoteButton } from "../IdeasClient";
import { PostStatus } from "../PostStatus";
import { publicContext } from "@/lib/public-base";
import { viewer } from "../session";
import { PORTAL_CSS } from "../styles";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: { params: Promise<{ slug: string; shortId: string }> }): Promise<Metadata> {
  const params = await props.params;
  const ws = await portalWorkspace(params.slug);
  const post = ws ? await getPost(ws, params.shortId, null) : null;
  return ws && post ? { ...(await publicMetadata(ws, "ideas", post.body.slice(0, 160) || post.title)), title: { absolute: publicStrings(await requestLocale(ws.locale)).ideaTitleMeta(post.title, ws.name) } } : {};
}

export default async function IdeaPage(
  props: {
    params: Promise<{ slug: string; shortId: string }>;
    searchParams: Promise<{ signin?: string }>;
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
  const post = await getPost(ws, params.shortId, me?.id ?? null);
  if (!post) notFound();
  const [comments, boards] = await Promise.all([postComments(post), portalBoards(ws)]);
  const board = boards.find(b => b.id === post.boardId);

  return (
    <PublicShell ws={ws} locale={locale} page="ideas" title={post.title} width={720}>
      <Link href={`${base}/ideas`} className="text-sm muted" style={{ marginTop: -16 }}>{t.allIdeas}</Link>
      <div className="portal-row" style={{ borderTop: 0, paddingTop: 0 }}>
        <VoteButton locale={locale} slug={ws.slug} itemId={post.id} votes={post.votes} voted={post.voted} signedIn={!!me} />
        <div className="col gap-3" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          <div className="portal-meta">
            <PostStatus locale={locale} status={post.status} />
            {post.private && <span>{t.privateToTeam}</span>}
            {board && <span>{board.name}</span>}
            <span>{post.author}</span>
            <time dateTime={post.createdAt.toISOString()}>{dayLabel(post.createdAt, locale)}</time>
          </div>
          {post.body.trim() && <p className="text-md note" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{post.body.trim()}</p>}
        </div>
      </div>

      <section aria-labelledby="comments-head" className="col gap-2">
        <h2 id="comments-head" style={{ fontSize: "var(--fs-lg)" }}>{comments.length ? t.comments(comments.length) : t.commentsHead}</h2>
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {comments.map(c => (
            <li key={c.id} className="portal-comment col gap-1" style={{ overflowWrap: "anywhere" }}>
              <div className="portal-meta">
                <strong style={{ color: "var(--text)" }}>{c.author}</strong>
                {c.team && <span className="portal-team">{ws.name.toUpperCase()}</span>}
                <time dateTime={c.createdAt.toISOString()}>{dayLabel(c.createdAt, locale)}</time>
              </div>
              <p className="text-sm" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{c.body}</p>
            </li>
          ))}
        </ol>
        {post.locked ? (
          <p className="text-sm muted">{t.commentsClosed}</p>
        ) : me && !me.blocked ? (
          <>
            <CommentForm locale={locale} slug={ws.slug} itemId={post.id} shortId={post.shortId} />
            <SignedInAs locale={locale} slug={ws.slug} name={me.name} />
          </>
        ) : (
          <SignIn locale={locale} slug={ws.slug} next={`${base}/ideas/${post.shortId}`} expired={searchParams.signin === "expired"} github={!onDomain && !isDemo(ws) && !!process.env.GITHUB_APP_CLIENT_ID?.trim()} base={base} />
        )}
      </section>
      <style dangerouslySetInnerHTML={{ __html: PORTAL_CSS }} />
    </PublicShell>
  );
}
