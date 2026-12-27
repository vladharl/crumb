import Link from "next/link";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { LinkedRows } from "@/components/LinkedRows";
import { parseSignalScope, signalQuery, PLATFORM_LABEL } from "@/lib/signals/scope";
import { listSignals, releaseDetail, releaseList, signalOptions, type ReleaseStats } from "@/lib/signals/query";
import { SignalsToolbar } from "../SignalsToolbar";
import { SignalList } from "../SignalList";
import { ReleasePick } from "./ReleasePick";
import { releaseTopics } from "@/lib/signals/topic-query";
import s from "../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "App releases and reviews" };

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

function Delta({ cur, prev, unit, worseUp }: { cur: number | null; prev: number | null; unit: string; worseUp: boolean }) {
  if (cur == null || prev == null) return null;
  const d = cur - prev;
  if (Math.abs(d) < (unit === "" ? 0.05 : 1)) return <span className="text-xs muted">no change</span>;
  const worse = worseUp ? d > 0 : d < 0;
  return <span className={worse ? s.worse : s.better}>{d > 0 ? "+" : "−"}{unit === "" ? Math.abs(d).toFixed(2) : Math.abs(Math.round(d))}{unit}</span>;
}

function Column({ r, other }: { r: ReleaseStats; other: ReleaseStats | null }) {
  const low = pct(r.low, r.rated), oLow = other ? pct(other.low, other.rated) : null;
  return (
    <div className={s.cmpCol}>
      <span className="eyebrow">{r.version}</span>
      <div className={s.stat}><span>Feedback</span><span>{r.n.toLocaleString("en-US")}</span></div>
      <div className={s.stat}><span>Average rating</span><span>{r.avg == null ? "—" : r.avg.toFixed(2)} {other && <Delta cur={r.avg} prev={other.avg} unit="" worseUp={false} />}</span></div>
      <div className={s.stat}><span>1 or 2 stars</span><span>{r.rated ? `${low}%` : "—"} {other && r.rated > 0 && other.rated > 0 && <Delta cur={low} prev={oLow} unit=" pts" worseUp />}</span></div>
      <div className={s.stat}><span>Beta feedback</span><span>{r.beta.toLocaleString("en-US")}</span></div>
      <div>
        <div className="text-xs muted" style={{ marginBottom: 4 }}>Top devices</div>
        <ul className={s.topList}>{r.devices.length ? r.devices.map(d => <li key={d.v}><span>{d.v}</span><span className="muted">{d.n}</span></li>) : <li className="muted">None recorded. App Store reviews carry no device.</li>}</ul>
      </div>
      <div>
        <div className="text-xs muted" style={{ marginBottom: 4 }}>Top OS versions</div>
        <ul className={s.topList}>{r.os.length ? r.os.map(d => <li key={d.v}><span>{d.v}</span><span className="muted">{d.n}</span></li>) : <li className="muted">None recorded</li>}</ul>
      </div>
    </div>
  );
}

export default async function Releases(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace } = await getActiveSession();
  const base = parseSignalScope(searchParams ?? {});
  // Release compare reads both channels unless told otherwise: a beta build's
  // notes belong next to the release it became.
  const scope = { ...base, channel: searchParams?.channel ? base.channel : ("all" as const) };
  const options = await signalOptions(workspace.id, { ...scope, version: null });
  const platform = scope.platform ?? options.platforms.find(p => p !== "web") ?? options.platforms[0] ?? null;
  const releases = platform ? await releaseList(workspace.id, scope, platform) : [];
  const idx = Math.max(0, releases.findIndex(r => r.version === scope.version));
  const cur = releases[idx] ? await releaseDetail(workspace.id, { ...scope, platform }, releases[idx]) : null;
  const prevRel = releases[idx + 1] ? await releaseDetail(workspace.id, { ...scope, platform }, releases[idx + 1]) : null;
  const rows = cur ? await listSignals(workspace.id, { ...scope, platform, version: cur.version }, 20) : [];
  const shifts = cur && platform ? await releaseTopics(workspace.id, scope, platform, cur.version, prevRel?.version ?? null) : [];
  const query = signalQuery({ ...scope, platform, version: null }).slice(1);

  return (
    <div className={s.page}>
      <PageHead crumb="Reports" title="App releases and reviews" />
      <SignalsToolbar path="/signals/releases" query={query} options={{ ...options, versions: [] }} resultCount={releases.length} />
      {!platform || releases.length === 0 ? (
        <Card><div className={s.empty}>No app versions in this range yet. Versions come from App Store, TestFlight and Google Play, or from <span className="mono">crumb.setContext({"{ app_version }"})</span> in the widget.</div></Card>
      ) : (
        <>
          <Card>
            <CardHead title={`${PLATFORM_LABEL[platform] ?? platform}: ${cur?.version}${prevRel ? ` against ${prevRel.version}` : ""}`}
              after={<ReleasePick query={query} value={cur?.version ?? ""} versions={releases.map(r => r.version)} />} />
            <div className={s.cmp}>
              {cur && <Column r={cur} other={prevRel} />}
              {prevRel ? <Column r={prevRel} other={null} /> : <div className={s.cmpCol}><span className="text-sm muted">No earlier version to compare with.</span></div>}
            </div>
          </Card>
          {shifts.length > 0 && (
            <Card>
              <CardHead title="Topics" after={<span className="text-xs muted">Share of each version&apos;s feedback</span>} />
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead><tr><th scope="col">Topic</th><th scope="col">{cur!.version}</th><th scope="col">{prevRel?.version ?? "Before"}</th><th scope="col">Change</th></tr></thead>
                  <LinkedRows>
                    {shifts.map(t => {
                      const d = Math.round((t.curShare - t.prevShare) * 100);
                      return (
                        <tr key={t.id}>
                          <th scope="row"><Link href={`/signals/topics/${t.id}${signalQuery({ ...scope, platform, version: cur!.version })}`} data-row-link>{t.name}</Link></th>
                          <td>{Math.round(t.curShare * 100)}% <span className="muted">({t.cur})</span></td>
                          <td>{prevRel ? <>{Math.round(t.prevShare * 100)}% <span className="muted">({t.prev})</span></> : "—"}</td>
                          <td>{prevRel ? (d === 0 ? <span className="text-xs muted">no change</span> : <span>{d > 0 ? "+" : "−"}{Math.abs(d)} pts</span>) : "—"}</td>
                        </tr>
                      );
                    })}
                  </LinkedRows>
                </table>
              </div>
            </Card>
          )}
          <Card>
            <CardHead title="Every version" />
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th scope="col">Version</th><th scope="col">First seen</th><th scope="col">Feedback</th><th scope="col">Average rating</th><th scope="col">1 or 2 stars</th><th scope="col">Beta</th></tr></thead>
                <LinkedRows>
                  {releases.map(r => (
                    <tr key={r.version} aria-current={r.version === cur?.version ? "true" : undefined}>
                      <th scope="row"><Link href={`/signals/releases${signalQuery({ ...scope, platform, version: r.version })}`} scroll={false} data-row-link>{r.version}</Link></th>
                      <td>{r.first.slice(0, 10)}</td><td>{r.n.toLocaleString("en-US")}</td>
                      <td>{r.avg == null ? "—" : r.avg.toFixed(2)}</td><td>{r.rated ? `${pct(r.low, r.rated)}%` : "—"}</td><td>{r.beta}</td>
                    </tr>
                  ))}
                </LinkedRows>
              </table>
            </div>
          </Card>
          {rows.length > 0 && (
            <Card>
              <CardHead title={`Latest on ${cur?.version}`} after={<Link className="text-sm link-quiet" href={`/signals${signalQuery({ ...scope, platform, version: cur!.version })}`}>See all</Link>} />
              <SignalList rows={rows} />
            </Card>
          )}
        </>
      )}
    </div>
  );
}
