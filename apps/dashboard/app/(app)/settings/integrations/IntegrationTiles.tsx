// Integrations overview: one pastel tile per job (Capture, Ship, Revenue,
// Alerts, Build your own). Each row links down to its card and shows its
// state. Server component: plain links, no client JS.

export type TileApp = {
  name: string;
  href: string;
  state: "on" | "off" | "fix" | "link";
};

export type Tile = {
  id: string;
  title: string;
  tint: "blue" | "peach" | "mint" | "butter" | "lilac";
  apps: TileApp[];
};

const LABEL: Record<TileApp["state"], string> = {
  on: "Connected",
  off: "Add",
  fix: "Reconnect",
  link: "Open",
};

export function IntegrationTiles({ tiles }: { tiles: Tile[] }) {
  return (
    <nav className="int-tiles" aria-label="Integrations by job">
      {tiles.map((t) => {
        const on = t.apps.filter((a) => a.state === "on").length;
        const total = t.apps.filter((a) => a.state !== "link").length;
        return (
          <section key={t.id} className={`int-tile tint-${t.tint}`} aria-labelledby={`tile-${t.id}`}>
            <header className="int-tile-head">
              <h2 id={`tile-${t.id}`}>{t.title}</h2>
              {total > 0 && <span className="int-tile-count">{on}/{total}</span>}
            </header>
            <ul>
              {t.apps.map((a) => (
                <li key={a.name + a.href}>
                  <a href={a.href} className="int-tile-row">
                    <span>{a.name}</span>
                    <span className={`int-state ${a.state}`}>{LABEL[a.state]}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
