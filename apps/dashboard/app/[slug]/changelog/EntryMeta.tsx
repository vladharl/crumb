import type { ChangelogLink } from "@crumb/db";

// An entry's version and links, under its title on the public page and embed.
export function EntryMeta({ version, links }: { version: string | null; links: ChangelogLink[] }) {
  if (!version && links.length === 0) return null;
  return (
    <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
      {version && <span className="pill mono text-xs">{version}</span>}
      {links.map(l => (
        <a key={l.url} href={l.url} target="_blank" rel="noopener nofollow" className="text-sm" style={{ color: "var(--text)", textDecoration: "underline", textUnderlineOffset: 3 }}>
          {l.label}
        </a>
      ))}
    </div>
  );
}
