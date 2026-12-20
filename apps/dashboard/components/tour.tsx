"use client";

import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";
import { Btn, Ic } from "@crumb/ui";
import { completeTour } from "@/app/(app)/actions";
import { useModal } from "@/components/Dialog";

/**
 * First-sign-in getting-started walkthrough. On a user's first visit (when the
 * server says guide_completed_at is null) this auto-opens a spotlight tour that
 * dims the screen and highlights each sidebar section in turn. Mirrors the
 * provider + fixed-overlay idiom of components/confirm.tsx.
 *
 * Targeting is sidebar-only: every step points at a nav item that is always
 * mounted in AppShell (located by a data-tour="<id>" attribute), so no route
 * navigation happens mid-tour. Under 768px the sidebar is off-canvas, so we fall
 * back to a centered carousel modal instead of spotlighting a hidden element.
 */

type TourStep = {
  /** Matches the nav item's data-tour attribute (the NavLink id). */
  target: string;
  /** Icon key for the mobile carousel fallback. */
  icon: keyof typeof Ic;
  title: string;
  body: string;
};

const STEPS: TourStep[] = [
  {
    target: "inbox",
    icon: "inbox",
    title: "Every request is an open loop",
    body: "Feedback lands here from your widget, email and connected tools, with the customer's account attached. Each request is a loop that stays open until the customer hears the outcome.",
  },
  {
    target: "accounts",
    icon: "building",
    title: "Weigh loops by revenue",
    body: "Everyone who's sent feedback, sorted by ARR, so you answer the loops that matter most first. The view to open before every QBR.",
  },
  {
    target: "initiatives",
    icon: "road",
    title: "Decide in the open",
    body: "Group loops into themes on a Now / Next / Later board, and mark it public so customers can watch their feedback move toward shipped.",
  },
  {
    target: "insights",
    icon: "chart",
    title: "Watch the loop shrink",
    body: "One number to beat: how long customers wait to hear back. Loop time, open loops, and the ARR sitting on an answer all live here.",
  },
  {
    target: "cmdk",
    icon: "search",
    title: "Jump anywhere",
    body: "Press ⌘K (Ctrl-K) to jump to any page or setting without leaving the keyboard.",
  },
  {
    target: "notifs",
    icon: "check",
    title: "When the ball comes back",
    body: "Replies to answer, @mentions and fixes that wait on you collect under Needs you, each with the one button that does it. Choose what also reaches you by email or Slack in Settings → Notifications.",
  },
  {
    target: "settings",
    icon: "settings",
    title: "Close your first loop",
    body: "Install the widget, connect Slack or your CRM, and invite teammates from here. When something ships, mark it Shipped: Crumb tells the customer, and that closes the loop. Follow the trail.",
  },
];

const MOBILE_QUERY = "(max-width: 767px)";
const CALLOUT_WIDTH = 320;

type TourCtx = { start: () => void };
const Ctx = createContext<TourCtx | null>(null);

export function useTour() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useTour must be used within <TourProvider>");
  return ctx;
}

type Rect = { top: number; left: number; width: number; height: number };

export function TourProvider({ autoStart, children }: { autoStart: boolean; children: ReactNode }) {
  const [active, setActive] = useState(false);
  const [step, setStep] = useState(0);
  const [isMobile, setIsMobile] = useState(false);

  // Auto-open only after mount so the first server/client render match (no
  // hydration mismatch — the overlay is absent on the server).
  useEffect(() => {
    if (autoStart) setActive(true);
  }, [autoStart]);

  // Track viewport so we can swap the spotlight for a carousel on small screens.
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const apply = () => setIsMobile(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // Mirror `step` into a ref so next() can read the current step without a stale
  // closure AND without calling finish() inside a setState updater (which warns
  // about updating another component mid-render).
  const stepRef = useRef(0);
  useEffect(() => { stepRef.current = step; }, [step]);

  // Open, the tour is modal (useModal in each overlay): the app behind goes
  // inert, the callout's Next button takes focus and Tab stays in the callout,
  // and on close focus returns to whatever had it when the overlay opened: the
  // mobile sheet's launcher, or the account menu's trigger (the menu moves
  // focus there first, since its own item unmounts).
  const start = useCallback(() => {
    setStep(0);
    setActive(true);
  }, []);

  const finish = useCallback(() => {
    setActive(false);
    // Fire-and-forget: closing the UI shouldn't wait on the network. A failed
    // write just means the tour reappears next sign-in, which is acceptable.
    void completeTour().catch(() => {});
  }, []);

  const next = useCallback(() => {
    if (stepRef.current >= STEPS.length - 1) finish();
    else setStep(s => s + 1);
  }, [finish]);

  const back = useCallback(() => setStep(s => Math.max(0, s - 1)), []);

  // Keyboard navigation while the tour is open. Enter is left to the focused
  // button, so Enter on Skip or Back does that instead of advancing. Escape in
  // the callout is the modal's (already handled); here it covers focus that
  // a click left on the page.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") { e.preventDefault(); finish(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); next(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); back(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, next, back, finish]);

  return (
    <Ctx.Provider value={{ start }}>
      {children}
      {active && (
        isMobile
          ? <CarouselOverlay step={step} onNext={next} onBack={back} onSkip={finish} />
          : <SpotlightOverlay step={step} onNext={next} onBack={back} onSkip={finish} />
      )}
    </Ctx.Provider>
  );
}

/** Spotlight: dim everything but the targeted nav item, callout beside it. */
function SpotlightOverlay({
  step, onNext, onBack, onSkip,
}: { step: number; onNext: () => void; onBack: () => void; onSkip: () => void }) {
  const current = STEPS[step];
  const [rect, setRect] = useState<Rect | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const calloutRef = useRef<HTMLDivElement>(null);
  const [calloutH, setCalloutH] = useState(180);
  // Modal once there's a target to show (the overlay renders nothing before).
  const onKeyDown = useModal(rect !== null, rootRef, calloutRef, onSkip);

  // Measure the target element; auto-advance if it isn't in the DOM (e.g. a
  // gated nav item), rather than rendering a hole at 0,0.
  useLayoutEffect(() => {
    let raf = 0;
    const measure = () => {
      // The sidebar and the phone tab bar both carry the targets; take the
      // one on screen.
      const el = [...document.querySelectorAll<HTMLElement>(`[data-tour="${current.target}"]`)]
        .find(e => e.getClientRects().length > 0);
      if (!el) { onNext(); return; }
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    measure();
    const onChange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    window.addEventListener("resize", onChange);
    window.addEventListener("scroll", onChange, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("scroll", onChange, true);
    };
  }, [current.target, onNext]);

  useLayoutEffect(() => {
    if (calloutRef.current) setCalloutH(calloutRef.current.getBoundingClientRect().height);
  }, [step, rect]);

  if (!rect) return null;

  const pad = 6;
  const hole = {
    top: rect.top - pad,
    left: rect.left - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };

  // Prefer the callout to the right of the item; flip below if it would overflow.
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const rightX = hole.left + hole.width + 12;
  const fitsRight = rightX + CALLOUT_WIDTH <= vw - 12;
  const left = fitsRight ? rightX : Math.max(12, Math.min(hole.left, vw - CALLOUT_WIDTH - 12));
  const top = fitsRight
    ? Math.max(12, Math.min(rect.top, vh - calloutH - 12))
    : Math.min(hole.top + hole.height + 12, vh - calloutH - 12);

  return (
    <div ref={rootRef}>
      {/* Transparent click-catcher under the cutout — blocks the app, no-op on click. */}
      <div style={{ position: "fixed", inset: 0, zIndex: 69 }} />
      {/* The hole: a box-shadow spread paints the scrim everywhere but here. */}
      <div
        style={{
          position: "fixed",
          top: hole.top, left: hole.left, width: hole.width, height: hole.height,
          borderRadius: "var(--r-md)",
          boxShadow: "0 0 0 9999px rgba(28, 24, 21, 0.55)",
          pointerEvents: "none",
          transition: "top 180ms cubic-bezier(0.25, 1, 0.5, 1), left 180ms cubic-bezier(0.25, 1, 0.5, 1), width 180ms cubic-bezier(0.25, 1, 0.5, 1), height 180ms cubic-bezier(0.25, 1, 0.5, 1)",
          zIndex: 70,
        }}
      />
      <Callout
        ref={calloutRef}
        style={{ position: "fixed", top, left, width: CALLOUT_WIDTH, zIndex: 71 }}
        step={step}
        onNext={onNext}
        onBack={onBack}
        onSkip={onSkip}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

/** Mobile fallback: centered carousel, no DOM targeting. */
function CarouselOverlay({
  step, onNext, onBack, onSkip,
}: { step: number; onNext: () => void; onBack: () => void; onSkip: () => void }) {
  const current = STEPS[step];
  const Icon = Ic[current.icon];
  const rootRef = useRef<HTMLDivElement>(null);
  const calloutRef = useRef<HTMLDivElement>(null);
  const onKeyDown = useModal(true, rootRef, calloutRef, onSkip);
  return (
    <div
      ref={rootRef}
      style={{
        position: "fixed", inset: 0, background: "var(--scrim)",
        display: "flex", alignItems: "center", justifyContent: "center",
        zIndex: 60, padding: 24,
      }}
    >
      <Callout
        ref={calloutRef}
        style={{ width: "min(360px, 100%)" }}
        step={step}
        onNext={onNext}
        onBack={onBack}
        onSkip={onSkip}
        onKeyDown={onKeyDown}
        icon={<Icon style={{ width: 22, height: 22 }} />}
      />
    </div>
  );
}

/** Shared callout card used by both the spotlight and the mobile carousel: the dialog itself. */
type CalloutProps = {
  step: number;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
  /** The modal's key handler (useModal): Escape, and Tab kept inside. */
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  style?: CSSProperties;
  icon?: ReactNode;
};

const Callout = forwardRef<HTMLDivElement, CalloutProps>(function Callout(
  { step, onNext, onBack, onSkip, onKeyDown, style, icon },
  ref,
) {
  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Getting started"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={e => e.stopPropagation()}
      style={{
        background: "var(--paper, var(--surface))",
        border: "1px solid var(--line, var(--hair))",
        borderRadius: "var(--r-md)",
        padding: 18,
        boxShadow: "var(--sh-soft)",
        ...style,
      }}
    >
      <div className="row between" style={{ alignItems: "flex-start", gap: 8, marginBottom: 8 }}>
        <div className="row gap-2" style={{ alignItems: "center" }}>
          {icon}
          <h3 className="serif" style={{ margin: 0, fontSize: 16 }}>{current.title}</h3>
        </div>
        <button
          onClick={onSkip}
          className="link-back"
          style={{ background: "none", border: "none", cursor: "pointer", fontSize: "var(--fs-xs, 12px)" }}
        >
          Skip
        </button>
      </div>
      <p className="text-sm muted" style={{ margin: "0 0 16px", lineHeight: 1.55 }}>{current.body}</p>
      <div className="row between" style={{ alignItems: "center" }}>
        <div className="row" style={{ gap: 5 }} aria-label={`Step ${step + 1} of ${STEPS.length}`}>
          {STEPS.map((_, i) => (
            <span
              key={i}
              style={{
                width: 6, height: 6, borderRadius: "50%",
                background: i === step ? "var(--ember)" : "var(--line, var(--hair))",
                transition: "background 150ms ease",
              }}
            />
          ))}
        </div>
        <div className="row gap-2">
          {step > 0 && <Btn sm onClick={onBack}>Back</Btn>}
          <Btn sm variant="primary" autoFocus onClick={onNext}>{isLast ? "Done" : "Next"}</Btn>
        </div>
      </div>
    </div>
  );
});

/**
 * Sidebar entry that relaunches the walkthrough. Styled like the adjacent
 * "Sign out →" link. Must render inside <TourProvider>.
 */
export function TourLauncher() {
  const { start } = useTour();
  return (
    <button
      onClick={start}
      className="link-back"
      style={{ background: "none", border: "none", padding: "4px 0", margin: "-4px 0", cursor: "pointer", textAlign: "left" }}
    >
      Getting started →
    </button>
  );
}
