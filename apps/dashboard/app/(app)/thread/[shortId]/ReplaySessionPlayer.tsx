"use client";

import { useEffect, useRef, useState } from "react";
import { Btn } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { ReplayNetwork, netEventsOf, statusColor, type NetEvent } from "./ReplayNetwork";

type ChunkMeta = {
  sequence: number;
  sizeBytes: number;
  eventCount: number;
  startedAt: string;
  endedAt: string;
};

type Props = {
  replayId: string;
  chunks: ChunkMeta[];
  durationMs: number;
  viewportW: number | null;
  viewportH: number | null;
  details?: ReplayDetails | null;
  onClose: () => void;
};

const SPEEDS = [1, 2, 4] as const;
type Speed = typeof SPEEDS[number];

// rrweb's `eventWithTime` minimal shape — we only need `timestamp` to
// compute the absolute base for scrubbing, and treat the rest opaquely.
type RrEvent = { timestamp: number } & Record<string, unknown>;

// Session context shown in the player header (and a compact line on the card).
export type ReplayDetails = {
  deviceType: string | null;
  browserName: string | null;
  browserVersion: string | null;
  osName: string | null;
  osVersion: string | null;
  screenW: number | null;
  screenH: number | null;
  callerIp: string | null;
  geoCountry: string | null;
  geoCity: string | null;
};

function detailsSummary(d: ReplayDetails | null | undefined, vw: number | null, vh: number | null): string {
  const parts: string[] = [];
  if (d?.browserName) parts.push(d.browserVersion ? `${d.browserName} ${d.browserVersion.split(".")[0]}` : d.browserName);
  if (d?.osName) parts.push(d.osVersion ? `${d.osName} ${d.osVersion}` : d.osName);
  if (d?.deviceType) parts.push(d.deviceType.charAt(0).toUpperCase() + d.deviceType.slice(1));
  const loc = [d?.geoCity, d?.geoCountry].filter(Boolean).join(", ") || d?.callerIp || "";
  if (loc) parts.push(loc);
  if (vw && vh) parts.push(`${vw}×${vh}`);
  return parts.join("  ·  ");
}

// Idle detection: a wall-clock gap with NO events at all means the user did
// nothing (rrweb emits continuously while anything moves/mutates). We keep a
// short lead-in after the last activity, then skip the rest of the gap.
const IDLE_GAP_MS = 3000;
const KEEP_LEAD_MS = 800;
type IdleRange = { start: number; end: number };

// Spans of the timeline (ms from session start) with no activity worth watching.
function computeIdleRanges(events: RrEvent[], base: number): IdleRange[] {
  const ranges: IdleRange[] = [];
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1]!.timestamp - base;
    const cur = events[i]!.timestamp - base;
    if (cur - prev > IDLE_GAP_MS) {
      const start = prev + KEEP_LEAD_MS;
      const end = cur - 200;
      if (end - start > 300) ranges.push({ start, end });
    }
  }
  return ranges;
}

// rrweb's Replayer draws a `.replayer-mouse` cursor + click ripple, but only
// if its stylesheet is present — which we don't bundle. Inject the handful of
// rules (cursor arrow, click pulse, movement tail) once so the pointer and
// clicks are actually visible during playback.
const REPLAY_STYLE_ID = "crumb-rrweb-replay-style";
function injectReplayStyles() {
  if (typeof document === "undefined" || document.getElementById(REPLAY_STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = REPLAY_STYLE_ID;
  el.textContent = `
.replayer-wrapper { position: relative; }
.replayer-mouse {
  position: absolute; width: 20px; height: 20px; transition: left .05s linear, top .05s linear;
  background-repeat: no-repeat; background-size: contain; background-position: center;
  background-image: url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><path d="M3 2 L3 16 L7 12 L10 18 L12.5 17 L9.5 11 L15 11 Z" fill="black" stroke="white" stroke-width="1"/></svg>');
  z-index: 2147483646; pointer-events: none;
}
.replayer-mouse::after {
  content: ""; display: inline-block; width: 20px; height: 20px; border-radius: 50%;
  background: rgb(73,80,246); transform: translate(-50%,-50%); opacity: 0;
}
.replayer-mouse.active::after { animation: crumb-mouse-pulse .35s ease-out; }
@keyframes crumb-mouse-pulse {
  0% { opacity: .45; transform: translate(-50%,-50%) scale(.35); }
  100% { opacity: 0; transform: translate(-50%,-50%) scale(1.6); }
}
.replayer-mouse-tail { position: absolute; pointer-events: none; z-index: 2147483645; }
`;
  document.head.appendChild(el);
}

export function ReplaySessionPlayer({ replayId, chunks, durationMs, viewportW, viewportH, details, onClose }: Props) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stageAreaRef = useRef<HTMLDivElement | null>(null);
  const resizeObsRef = useRef<ResizeObserver | null>(null);
  const replayerRef = useRef<unknown>(null);
  const baseTimestampRef = useRef<number>(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<Speed>(1);
  const [currentMs, setCurrentMs] = useState(0);
  const [skipIdle, setSkipIdle] = useState(true);
  const [idleRanges, setIdleRanges] = useState<IdleRange[]>([]);
  const [netEvents, setNetEvents] = useState<NetEvent[]>([]);

  // Refs so the 250ms tick reads live values without re-subscribing.
  const idleRangesRef = useRef<IdleRange[]>([]);
  const skipIdleRef = useRef(true);
  const playingRef = useRef(true);
  useEffect(() => { skipIdleRef.current = skipIdle; }, [skipIdle]);
  useEffect(() => { playingRef.current = playing; }, [playing]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        // Pull all chunks in parallel. rrweb's Replayer needs the full
        // event array up front; streaming-as-you-play is an rrweb-side
        // feature we'd have to wire ourselves and isn't worth it for
        // sessions capped at 10 MB / 5000 events.
        const responses = await Promise.all(
          chunks.map(c => fetch(`/api/v1/replay-sessions/${replayId}/chunks/${c.sequence}`)),
        );
        for (const r of responses) {
          if (!r.ok) throw new Error(`chunk ${r.url} failed (${r.status})`);
        }
        const arrays = await Promise.all(responses.map(r => r.json() as Promise<RrEvent[]>));
        const allEvents: RrEvent[] = arrays.flat();
        if (allEvents.length === 0) throw new Error("no events");

        // Lazy-import rrweb on open so the main thread isn't taxed by it
        // until the vendor actually clicks "Watch replay".
        const rrweb = await import("rrweb");

        if (cancelled || !mountRef.current) return;

        // Clear previous mount on speed change / re-init.
        mountRef.current.innerHTML = "";
        injectReplayStyles();

        baseTimestampRef.current = allEvents[0]?.timestamp ?? 0;

        // Captured network calls (rrweb custom events, tag "network").
        const nets = netEventsOf(allEvents, baseTimestampRef.current);
        setNetEvents(nets);

        // Precompute idle spans for auto-skip + scrubber shading. A request
        // counts as activity from when it was sent, so none is skipped over.
        const base = baseTimestampRef.current;
        const active = [...allEvents, ...nets.map(n => ({ timestamp: base + n.t }))].sort((a, b) => a.timestamp - b.timestamp);
        const ranges = computeIdleRanges(active, base);
        idleRangesRef.current = ranges;
        setIdleRanges(ranges);

        // rrweb's Replayer constructor wants `eventWithTime[]`; we keep
        // the wire shape opaque (`RrEvent`) so we don't have to copy
        // every type its plugin system references. The runtime cares
        // about `timestamp` + `type` + `data` which the server-provided
        // events already carry.
        const replayer = new rrweb.Replayer(allEvents as unknown as import("rrweb").eventWithTime[], {
          root: mountRef.current,
          // We render the recorded page at its captured viewport so
          // layouts read identically. The mount container itself scrolls
          // if the viewport exceeds the modal width.
          UNSAFE_replayCanvas: false,
          // Show the recorded cursor + a movement tail so the vendor can
          // follow exactly where the customer pointed and clicked.
          mouseTail: true,
          // The low-level Replayer ignores skipInactive; we implement idle
          // skipping ourselves in the tick below.
          skipInactive: false,
          showWarning: false,
        });
        replayerRef.current = replayer;
        replayer.play(0);
        setLoading(false);

        // Fit the recorded viewport into the available stage. rrweb renders the
        // page at its native captured size (e.g. 1728×963), so without scaling
        // the right/bottom edges overflow and clip. Scale the wrapper down to
        // fit both dimensions and size the stage to the scaled box so it centers.
        const applyScale = () => {
          const area = stageAreaRef.current;
          const stage = mountRef.current;
          const wrapper = stage?.querySelector(".replayer-wrapper") as HTMLElement | null;
          if (!area || !stage || !wrapper) return;
          const vw = viewportW || wrapper.offsetWidth || 0;
          const vh = viewportH || wrapper.offsetHeight || 0;
          const aw = area.clientWidth, ah = area.clientHeight;
          if (!vw || !vh || !aw || !ah) return;
          const s = Math.min(aw / vw, ah / vh, 1);
          wrapper.style.position = "absolute";
          wrapper.style.top = "0";
          wrapper.style.left = "0";
          wrapper.style.transformOrigin = "0 0";
          wrapper.style.transform = `scale(${s})`;
          stage.style.width = `${Math.round(vw * s)}px`;
          stage.style.height = `${Math.round(vh * s)}px`;
        };
        applyScale();
        const ro = new ResizeObserver(() => applyScale());
        ro.observe(stageAreaRef.current!);
        resizeObsRef.current = ro;

        // The Replayer doesn't fire a continuous `progress` event we can
        // hook — its lifecycle is driven by an internal timer. We poll the
        // current play offset every 250ms while playing; updates pause
        // when the user pauses. This is also where we fast-forward idle gaps.
        tickRef.current = setInterval(() => {
          const r = replayerRef.current as { getCurrentTime: () => number; play: (t?: number) => void } | null;
          if (!r) return;
          let t = r.getCurrentTime();
          if (skipIdleRef.current && playingRef.current) {
            const gap = idleRangesRef.current.find(rg => t >= rg.start && t < rg.end - 50);
            if (gap) { r.play(gap.end); t = gap.end; }
          }
          setCurrentMs(t);
        }, 250);
      } catch (err) {
        if (cancelled) return;
        setLoadErr(err instanceof Error ? err.message : "Could not load replay");
        setLoading(false);
      }
    }

    void load();

    return () => {
      cancelled = true;
      if (tickRef.current) clearInterval(tickRef.current);
      resizeObsRef.current?.disconnect();
      resizeObsRef.current = null;
      const r = replayerRef.current as { pause?: () => void; destroy?: () => void } | null;
      try { r?.pause?.(); } catch { /* ignore */ }
      try { r?.destroy?.(); } catch { /* ignore */ }
      replayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replayId]);

  function togglePlay() {
    const r = replayerRef.current as { play: (t?: number) => void; pause: () => void } | null;
    if (!r) return;
    if (playing) { r.pause(); setPlaying(false); }
    else { r.play(currentMs); setPlaying(true); }
  }

  function setPlaybackSpeed(s: Speed) {
    const r = replayerRef.current as { setConfig: (c: { speed: number }) => void } | null;
    if (!r) return;
    r.setConfig({ speed: s });
    setSpeed(s);
  }

  function seekTo(ms: number) {
    const r = replayerRef.current as { play: (t?: number) => void; pause: (t?: number) => void } | null;
    if (!r) return;
    const clamped = Math.max(0, Math.min(ms, durationMs));
    if (playing) r.play(clamped); else r.pause(clamped);
    setCurrentMs(clamped);
  }

  // Modal (Dialog): Escape, the scrim or Close ends it, and focus goes back
  // to Watch replay.
  return (
    <Dialog
      labelledBy="replay-title"
      onClose={onClose}
      scrimClassName=""
      scrimStyle={{
        position: "fixed", inset: 0, background: "var(--scrim)",
        zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center",
      }}
      style={{
        background: "var(--bg)", borderRadius: "var(--r-md)",
        width: netEvents.length ? "min(1320px, 94vw)" : "min(1100px, 92vw)", maxHeight: "92dvh",
        display: "flex", flexDirection: "column", overflow: "hidden",
        border: "var(--border)",
      }}
    >
      <div className="row gap-2 center" style={{ padding: "10px 14px", borderBottom: "var(--border)" }}>
        <h3 id="replay-title" style={{ margin: 0, fontFamily: "var(--font-serif)", fontSize: "var(--fs-md)" }}>Session replay</h3>
        <span className="text-xs muted">{detailsSummary(details, viewportW, viewportH)}</span>
        <div style={{ flex: 1 }} />
        <Btn variant="ghost" sm onClick={onClose} aria-label="Close">×</Btn>
      </div>

      <div className="replay-body">
        <div
          ref={stageAreaRef}
          className="replay-stage"
          style={{ overflow: "hidden", background: "var(--surface)", display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <div ref={mountRef} style={{ position: "relative", overflow: "hidden" }} />
        </div>
        {netEvents.length > 0 && <ReplayNetwork events={netEvents} currentMs={currentMs} speed={speed} onSeek={seekTo} />}
      </div>

      {loading && (
        <div className="row center" style={{ padding: 14, color: "var(--mute)" }}>
          Loading replay…
        </div>
      )}
      {loadErr && (
        <div className="row center" style={{ padding: 14, color: "var(--err-text)" }}>
          {loadErr}
        </div>
      )}

      <div className="col gap-2" style={{ padding: "10px 14px", borderTop: "var(--border)" }}>
        {/* Best-effort caveat — captured fonts/CSS from third-party CDNs
            without CORS can't be inlined by rrweb, so replays sometimes
            render with fallback styles. Cheaper to disclose than to fix. */}
        <span className="text-2xs muted">
          Some fonts or styles can differ.
        </span>
        <div className="row gap-2 center replay-controls">
          <Btn variant="ghost" sm onClick={togglePlay} disabled={loading || !!loadErr}>
            {playing ? "Pause" : "Play"}
          </Btn>
          {/* Scrubber with a thin strip above it shading the idle spans that
              get auto-skipped when "Skip idle" is on. */}
          <div className="replay-scrub" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ position: "relative", height: 3 }}>
              {durationMs > 0 && idleRanges.map((rg, i) => (
                <div
                  key={i}
                  title="Inactive, auto-skipped"
                  style={{
                    position: "absolute", top: 0, height: 3, borderRadius: 2,
                    left: `${(rg.start / durationMs) * 100}%`,
                    width: `${Math.max(0.4, ((rg.end - rg.start) / durationMs) * 100)}%`,
                    background: "var(--amber)", opacity: 0.6,
                  }}
                />
              ))}
              {durationMs > 0 && netEvents.map((n, i) => (
                <div key={`n${i}`} className="replay-tick" style={{ left: `${Math.min(100, (n.t / durationMs) * 100)}%`, background: statusColor(n.status) }} />
              ))}
            </div>
            <input
              type="range"
              min={0}
              max={durationMs}
              step={100}
              value={currentMs}
              onChange={e => seekTo(Number(e.target.value))}
              style={{ width: "100%" }}
              disabled={loading || !!loadErr}
              aria-label="Replay scrubber"
            />
          </div>
          <span className="text-xs muted mono" style={{ minWidth: 80, textAlign: "right" }}>
            {fmtClock(currentMs)} / {fmtClock(durationMs)}
          </span>
          <Btn
            variant={skipIdle ? "primary" : "ghost"}
            sm
            onClick={() => setSkipIdle(v => !v)}
            disabled={loading || !!loadErr}
            title="Fast-forward gaps with no activity"
          >
            Skip idle
          </Btn>
          <div className="row gap-1">
            {SPEEDS.map(s => (
              <Btn
                key={s}
                variant={speed === s ? "primary" : "ghost"}
                sm
                onClick={() => setPlaybackSpeed(s)}
                disabled={loading || !!loadErr}
              >
                {s}×
              </Btn>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function fmtClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}
