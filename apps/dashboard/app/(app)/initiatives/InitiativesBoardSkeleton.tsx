import { SkeletonBlock } from "@crumb/ui";
import { COLUMNS } from "./columns";

/** The board's lanes while it loads: the same grid and headings, a couple of card-sized blocks in each. */
export function InitiativesBoardSkeleton() {
  return (
    <div className="board-cols">
      {COLUMNS.map(c => {
        const shipped = c.key === "shipped";
        return (
          <div key={c.key} className="col gap-2" style={shipped ? { gridColumn: "1 / -1" } : undefined}>
            <div className="col gap-0" style={{ padding: "2px 2px 6px" }}>
              <span className="serif text-md">{c.label}</span>
              {c.hint && <span className="text-xs muted">{c.hint}</span>}
            </div>
            <div className={shipped ? "board-cols" : "col gap-2"} style={{ padding: shipped ? 0 : 4 }}>
              {[0, 1].map(i => (
                <div key={i} style={shipped ? { padding: 4 } : undefined}>
                  <SkeletonBlock height={128} style={{ borderRadius: "var(--r-md)" }} />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
