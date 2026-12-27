import type { CSSProperties, ReactNode } from "react";
import { Card, CardHead, SkeletonBlock, SkeletonCircle, SkeletonLine, SkeletonPill } from "@crumb/ui";

// The shapes page skeletons are made of (RouteSkeleton.tsx). Each one takes the
// size of the real thing, so little moves when the page lands. Words that never
// change (card titles) show as themselves, only data shimmers.

const HAIR = "1px solid var(--hair)";
const times = (n: number) => Array.from({ length: n }, (_, i) => i);
// Uneven widths read as text. Fixed per position, so server and client agree.
const WIDTHS = ["46%", "62%", "38%", "54%", "42%", "58%"];
const wide = (i: number) => WIDTHS[i % WIDTHS.length]!;

/** A page whose sections sit 14px apart (Reports), not the shell's 22px. */
export function Tight({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>{children}</div>;
}

/** Controls above a list: buttons and dropdowns, `right` ones at the far edge. */
export function Bar({ left = [], right = [], h = 30 }: { left?: number[]; right?: number[]; h?: number }) {
  const block = (w: number, i: number) => <SkeletonBlock key={i} width={w} height={h} style={{ borderRadius: 8, maxWidth: "100%" }} />;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {left.map(block)}
      {right.length > 0 && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginLeft: "auto" }}>{right.map(block)}</div>}
    </div>
  );
}

/** Number tiles in a row. */
export function Tiles({ n, h = 100 }: { n: number; h?: number }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12 }}>
      {times(n).map(i => (
        <div key={i} className="col" style={{ gap: 10, padding: "16px 16px", minHeight: h, boxSizing: "border-box", background: "var(--surface)", border: HAIR, borderRadius: "var(--r-lg)" }}>
          <SkeletonLine width="60%" height={10} />
          <SkeletonLine width={64} height={24} />
          <SkeletonLine width="80%" height={10} />
        </div>
      ))}
    </div>
  );
}

type RowsProps = {
  n: number;
  /** One row's height. */
  h?: number;
  /** Text lines in a row. */
  lines?: 1 | 2 | 3;
  /** What starts a row: a short column (id, date), a face, or a checkbox-like dot. */
  lead?: number | "face";
  /** What ends a row: widths, or "pill". */
  end?: Array<number | "pill">;
};

/** List rows, without the card around them. */
export function Rows({ n, h = 60, lines = 2, lead, end = [] }: RowsProps) {
  return (
    <div>
      {times(n).map(i => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 12, height: h, boxSizing: "border-box", padding: "0 16px", borderTop: i ? HAIR : undefined }}>
          {lead === "face" ? <SkeletonCircle size={30} /> : lead ? <SkeletonLine width={lead} height={10} /> : null}
          <div className="col grow" style={{ gap: 8, minWidth: 0 }}>
            <SkeletonLine width={wide(i)} />
            {lines > 1 && <SkeletonLine width={wide(i + 3)} height={10} />}
            {lines > 2 && <SkeletonLine width="24%" height={10} />}
          </div>
          {end.map((e, j) => e === "pill" ? <SkeletonPill key={j} width={72} /> : <SkeletonLine key={j} width={e} />)}
        </div>
      ))}
    </div>
  );
}

/** A card of list rows. `title` is a fixed title, or true for one that depends on the data. */
export function ListCard({ title, after, ...rows }: RowsProps & { title?: ReactNode | true; after?: number }) {
  return (
    <Card>
      {title && <CardHead title={title === true ? <SkeletonLine width={130} height={14} /> : title} after={after ? <SkeletonPill width={after} /> : undefined} />}
      <Rows {...rows} />
    </Card>
  );
}

/** A table: a head line, then rows of cells. The first column is the wide one. */
export function TableCard({ title, after, cols, n, h = 36, indent }: { title?: ReactNode | true; after?: number; cols: number; n: number; h?: number; indent?: (i: number) => boolean }) {
  const grid: CSSProperties = { display: "grid", gridTemplateColumns: `minmax(0, 2.4fr) repeat(${cols - 1}, minmax(0, 1fr))`, gap: 16, alignItems: "center", padding: "0 16px", boxSizing: "border-box" };
  return (
    <Card>
      {title && <CardHead title={title === true ? <SkeletonLine width={130} height={14} /> : title} after={after ? <SkeletonPill width={after} /> : undefined} />}
      <div style={{ ...grid, height: 38 }}>{times(cols).map(c => <SkeletonLine key={c} width={c ? 44 : 60} height={10} />)}</div>
      {times(n).map(i => (
        <div key={i} style={{ ...grid, height: h, borderTop: HAIR, paddingLeft: indent?.(i) ? 36 : 16 }}>
          {times(cols).map(c => <SkeletonLine key={c} width={c ? 36 : wide(i)} />)}
        </div>
      ))}
    </Card>
  );
}

/** Rows that are cards of their own, one under the other. */
export function Cards({ n, h, gap = 10, max }: { n: number; h: number; gap?: number; max?: number }) {
  return (
    <div className="col" style={{ gap, maxWidth: max }}>
      {times(n).map(i => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: h, boxSizing: "border-box", padding: "12px 16px", background: "var(--surface)", border: HAIR, borderRadius: "var(--r-lg)" }}>
          <div className="col grow" style={{ gap: 8, minWidth: 0 }}>
            <SkeletonLine width={wide(i)} />
            <SkeletonLine width={wide(i + 3)} height={10} />
          </div>
          <SkeletonBlock width={56} height={28} style={{ borderRadius: 8 }} />
        </div>
      ))}
    </div>
  );
}

/** Two columns that become one on a narrow screen, like the Reports grid. */
export function Half({ children }: { children: ReactNode }) {
  return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 400px), 1fr))", gap: 14, alignItems: "start" }}>{children}</div>;
}

/** What a settings card holds: help text, a labelled input, a switch line, a code block, a button. */
export type FormPart = "text" | "field" | "area" | "switch" | "code" | "button" | "row";

export function FormCard({ title, after, parts }: { title?: ReactNode; after?: number; parts: FormPart[] }) {
  return (
    <Card>
      {title && <CardHead title={title} after={after ? <SkeletonPill width={after} /> : undefined} />}
      <div className="card-body col" style={{ gap: 16 }}>
        {parts.map((p, i) => {
          switch (p) {
            case "text": return <SkeletonLine key={i} width={wide(i + 1)} />;
            case "button": return <SkeletonBlock key={i} width={110} height={32} style={{ borderRadius: 8 }} />;
            case "code": return <SkeletonBlock key={i} height={96} style={{ borderRadius: 8 }} />;
            case "row": return <SkeletonBlock key={i} height={44} style={{ borderRadius: 8 }} />;
            case "switch": return (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <SkeletonLine width={wide(i)} /><SkeletonPill width={32} />
              </div>
            );
            default: return (
              <div key={i} className="col" style={{ gap: 8 }}>
                <SkeletonLine width={90} height={10} /><SkeletonBlock height={p === "area" ? 84 : 36} style={{ borderRadius: 8 }} />
              </div>
            );
          }
        })}
      </div>
    </Card>
  );
}
