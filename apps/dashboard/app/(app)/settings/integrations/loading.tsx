// The three tiles (page.tsx).
export default function Loading() {
  return (
    <div className="int-tiles" aria-hidden="true">
      {["mint", "peach", "butter"].map((t) => <div key={t} className={`int-tile tint-${t}`} style={{ minHeight: 280 }} />)}
    </div>
  );
}
