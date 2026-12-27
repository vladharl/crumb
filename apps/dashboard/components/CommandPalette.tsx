"use client";

import type { Permission } from "@/lib/permissions";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { Ic } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { matchesTerms, splitTerms } from "@/lib/fuzzy";

export type CommandItem = {
  label: string;
  href: string;
  hint?: string;
  keywords?: string;
  /** Only people with this permission see it. Unset: everyone. */
  perm?: Permission;
};

export type CommandGroup = { label: string; items: CommandItem[] };

/** Search results from GET /api/v1/palette, which also sends what the caller may do. */
export type PaletteResults = {
  feedback: CommandItem[]; people: CommandItem[]; accounts: CommandItem[]; initiatives: CommandItem[];
  tags: CommandItem[]; changelog: CommandItem[]; captures: CommandItem[];
};
export type PaletteResponse = PaletteResults & { allow: Permission[] };

/** Results plus the (trimmed) query they answer. */
export type Fetched = PaletteResults & { q: string; failed?: boolean };

const SEARCHED: Array<[keyof PaletteResults, string]> = [
  ["feedback", "Feedback"],
  ["people", "People"],
  ["accounts", "Customers"],
  ["initiatives", "Roadmap items"],
  ["tags", "Tags"],
  ["changelog", "Changelog"],
  ["captures", "Not a request yet"],
];
const NONE: PaletteResults = { feedback: [], people: [], accounts: [], initiatives: [], tags: [], changelog: [], captures: [] };
const DEBOUNCE_MS = 150;

// The active option gets an accent edge, so the keyboard position reads at a
// glance (the hover tint alone is faint).
const ACTIVE: CSSProperties = { boxShadow: "inset 2px 0 0 var(--accent)" };
// Read by screen readers, not shown.
const SR_ONLY: CSSProperties = {
  position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap",
};

/**
 * What the palette lists for query `q`: the entries of the static groups that
 * this person may use and that match every term, then the server's results.
 * Results fetched for an earlier query stay only while they still contain
 * every term, so Enter can't open a row the current query doesn't match.
 * Empty groups drop out.
 */
export function paletteSections(
  groups: CommandGroup[],
  allow: readonly Permission[],
  q: string,
  fetched: Fetched | null,
): CommandGroup[] {
  const terms = splitTerms(q);
  const local = groups.map(g => ({
    label: g.label,
    items: g.items.filter(it =>
      (!it.perm || allow.includes(it.perm)) &&
      matchesTerms(terms, `${it.label} ${it.keywords ?? ""}`.toLowerCase())),
  }));
  const fresh = fetched?.q === q.trim();
  const found = fetched && terms.length > 0
    ? SEARCHED.map(([key, label]) => ({
        label,
        items: fresh ? fetched[key] : fetched[key].filter(it => {
          const hay = `${it.label} ${it.hint ?? ""}`.toLowerCase();
          return terms.every(t => hay.includes(t));
        }),
      }))
    : [];
  return [...local, ...found].filter(g => g.items.length > 0);
}

const Ctx = createContext<{ open: () => void } | null>(null);

export function useCommandPalette() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCommandPalette must be used within <CommandProvider>");
  return c;
}

/**
 * ⌘K command palette, opened by ⌘/Ctrl-K or the top-bar button, except while
 * another dialog is open. It
 * filters the static groups (actions, destinations) as you type and searches
 * the workspace on the server (feedback, people, accounts, initiatives, tags,
 * changelog, captures): debounced, and each new
 * query aborts the request before it, so the newest one wins. A combobox over
 * a grouped listbox: focus stays in the input, arrows move the active option
 * (aria-activedescendant), Enter runs it, Escape closes and puts focus back.
 * What the person may do comes back with every search. Until the first answer,
 * every action that needs a permission is hidden.
 */
export function CommandProvider({ groups, children }: { groups: CommandGroup[]; children: ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [allow, setAllow] = useState<Permission[]>([]);
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const id = useId();

  const openPalette = useCallback(() => {
    setQ("");
    setActive(0);
    setOpen(true);
  }, []);

  // Dialog puts focus back on whatever had it when the palette opened.
  const close = useCallback(() => setOpen(false), []);

  // ⌘/Ctrl-K toggles, even from a text field: a modifier chord can't be typed
  // by accident. With Shift or Alt it's some other shortcut, so it's left alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "k" && e.key !== "K") || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.repeat || e.defaultPrevented) return;
      e.preventDefault();
      if (open) close();
      // Never a second modal over an open one: picking a result would leave the
      // page, and what was typed in the dialog under it would be lost.
      else if (!document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) openPalette();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close, openPalette]);

  // Search. An empty query still asks once per open, to learn what this person may do.
  const qt = q.trim();
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/v1/palette?q=${encodeURIComponent(qt)}`, { cache: "no-store", signal: ctrl.signal })
        .then(r => (r.ok ? (r.json() as Promise<PaletteResponse>) : Promise.reject(new Error(`palette ${r.status}`))))
        .then(d => {
          if (ctrl.signal.aborted) return;
          setAllow(d.allow);
          setFetched({ ...NONE, ...d, q: qt });
        })
        .catch(() => { if (!ctrl.signal.aborted) setFetched({ ...NONE, q: qt, failed: true }); });
    }, qt ? DEBOUNCE_MS : 0);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [open, qt]);

  const sections = paletteSections(groups, allow, q, fetched);
  const options = sections.flatMap(s => s.items);
  const current = Math.min(active, options.length - 1); // -1 when nothing is listed
  const optionId = (i: number) => `${id}-opt-${i}`;
  const searching = qt !== "" && fetched?.q !== qt;
  const failed = qt !== "" && fetched?.q === qt && !!fetched.failed;
  const notice = failed
    ? "Couldn't search right now. Try again in a moment."
    : options.length > 0 ? null
    : searching ? "Searching…"
    : `No results for “${qt}”`;
  const announcement = !qt || searching
    ? ""
    : notice ?? `${options.length} ${options.length === 1 ? "result" : "results"}`;

  // Keep the active option in view as the arrows move it.
  useEffect(() => {
    if (open && current >= 0) document.getElementById(`${id}-opt-${current}`)?.scrollIntoView({ block: "nearest" });
  }, [open, current, id]);

  function run(it: CommandItem | undefined) {
    if (!it) return;
    close();
    router.push(it.href);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return; // the IME owns Enter and the arrows
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // close only the palette, not a dialog under it
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(Math.max(0, Math.min(options.length - 1, current + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(Math.max(0, current - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(options[current]);
    } else if (e.key === "Tab") {
      e.preventDefault(); // the input is the dialog's only stop
    }
  }

  let n = -1;
  return (
    <Ctx.Provider value={{ open: openPalette }}>
      {children}
      {open && (
        <Dialog label="Command palette" onClose={close} scrimClassName="cmdk-scrim" className="cmdk">
          <div className="cmdk-input-row">
            <Ic.search aria-hidden="true" style={{ width: 15, height: 15, color: "var(--mute-2)", flexShrink: 0 }} />
            <input
              autoFocus
              className="cmdk-input"
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-list`}
              aria-activedescendant={current >= 0 ? optionId(current) : undefined}
              aria-autocomplete="list"
              aria-label="Search feedback, customers and roadmap items, or jump to a page"
              placeholder="Search"
              autoComplete="off"
              spellCheck={false}
              value={q}
              onChange={e => { setQ(e.target.value); setActive(0); }}
              onKeyDown={onKeyDown}
            />
            <span className="cmdk-esc" aria-hidden="true">esc</span>
          </div>
          <div className="cmdk-list" id={`${id}-list`} role="listbox" aria-label="Results">
            {sections.map((s, gi) => (
              <div key={s.label} role="presentation">
                <div id={`${id}-g${gi}`} role="presentation" className="eyebrow" style={{ padding: "8px 10px 4px" }}>
                  {s.label}
                </div>
                <div role="group" aria-labelledby={`${id}-g${gi}`}>
                  {s.items.map(it => {
                    const i = ++n;
                    return (
                      <div
                        key={it.href}
                        id={optionId(i)}
                        role="option"
                        aria-selected={i === current}
                        className={`cmdk-opt ${i === current ? "active" : ""}`}
                        style={i === current ? ACTIVE : undefined}
                        onMouseMove={() => { if (i !== current) setActive(i); }}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => run(it)}
                      >
                        <span className="cmdk-opt-label">{it.label}</span>
                        {it.hint && <span className="cmdk-opt-hint">{it.hint}</span>}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {notice && <div className="cmdk-empty" role="presentation">{notice}</div>}
          </div>
          <div role="status" style={SR_ONLY}>{announcement}</div>
        </Dialog>
      )}
    </Ctx.Provider>
  );
}

/** Top-bar trigger for the palette. */
export function CommandButton() {
  const { open } = useCommandPalette();
  return (
    <button
      type="button"
      className="cmdk-btn"
      data-tour="cmdk"
      onClick={open}
      aria-label="Search (Command-K)"
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
    >
      <Ic.search aria-hidden="true" style={{ width: 13, height: 13, opacity: 0.7 }} />
      <span className="cmdk-btn-label" aria-hidden="true">Search</span>
      <span className="cmdk-btn-kbd">⌘K</span>
    </button>
  );
}
