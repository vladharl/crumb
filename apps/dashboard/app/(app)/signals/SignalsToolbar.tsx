"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Dropdown } from "@crumb/ui";
import { SortFilter, type SortFilterGroup } from "../inbox/SortFilter";
import {
  parseSignalScope, signalQuery, CHANNELS, RATINGS, RANGES, SORTS, PLATFORM_LABEL, langLabel, type ScopePatch,
} from "@/lib/signals/scope";
import { sourceLabel } from "@/lib/signals/types";
import type { FilterOptions } from "@/lib/signals/query";
import s from "./signals.module.css";

const ANY = "";

/** Filters behind one Sort & filter button, the range, and a text search. All in the URL. */
export function SignalsToolbar({ path, query, options, resultCount }: {
  path: string;
  query: string;
  options: FilterOptions;
  resultCount: number;
}) {
  const router = useRouter();
  const scope = useMemo(() => parseSignalScope(Object.fromEntries(new URLSearchParams(query))), [query]);
  const [, start] = useTransition();
  const go = (patch: ScopePatch) => start(() => router.push(`${path}${signalQuery(scope, patch)}`, { scroll: false }));
  const set = (k: keyof ScopePatch) => (v: string) => go({ [k]: v || null });
  const [q, setQ] = useState(scope.q ?? "");
  useEffect(() => setQ(scope.q ?? ""), [scope.q]);

  const groups: SortFilterGroup[] = [
    { key: "channel", label: "Channel", value: scope.channel, any: "production", onChange: v => go({ channel: v }), options: CHANNELS },
    { key: "kind", label: "Source", value: scope.kind ?? ANY, any: ANY, onChange: set("kind"),
      options: [{ value: ANY, label: "Any source" }, ...options.kinds.map(k => ({ value: k, label: sourceLabel(k) }))] },
    ...(options.platforms.length ? [{ key: "platform", label: "Platform", value: scope.platform ?? ANY, any: ANY, onChange: set("platform"),
      options: [{ value: ANY, label: "Any platform" }, ...options.platforms.map(p => ({ value: p, label: PLATFORM_LABEL[p] ?? p }))] }] : []),
    ...(options.versions.length ? [{ key: "version", label: "App version", value: scope.version ?? ANY, any: ANY, searchable: options.versions.length > 8, onChange: set("version"),
      options: [{ value: ANY, label: "Any version" }, ...options.versions.map(v => ({ value: v, label: v }))] }] : []),
    ...(options.topics.length ? [{ key: "topic", label: "Topic", value: scope.topic ?? ANY, any: ANY, searchable: options.topics.length > 8, onChange: set("topic"),
      options: [{ value: ANY, label: "Any topic" }, { value: "none", label: "In no topic yet" }, ...options.topics.map(t => ({ value: t.id, label: t.name }))] }] : []),
    { key: "rating", label: "Rating", value: scope.rating ?? ANY, any: ANY, onChange: set("rating"),
      options: [{ value: ANY, label: "Any rating" }, ...RATINGS] },
    ...(options.langs.length ? [{ key: "lang", label: "Language", value: scope.lang ?? ANY, any: ANY, searchable: options.langs.length > 8, onChange: set("lang"),
      options: [{ value: ANY, label: "Any language" }, ...options.langs.map(l => ({ value: l, label: langLabel(l) }))] }] : []),
  ];

  return (
    <div className={s.toolbar}>
      <SortFilter
        sort={{ value: scope.sort, options: SORTS, onChange: v => go({ sort: v }) }}
        groups={groups}
        resultCount={resultCount}
        onReset={() => go({ sort: null, channel: "production", kind: null, platform: null, version: null, rating: null, lang: null, q: null, topic: null })}
      />
      <div className={s.toolRight}>
        <form className={s.searchForm} onSubmit={e => { e.preventDefault(); go({ q: q.trim() || null }); }}>
          <input className={s.search} type="search" placeholder="Search text" aria-label="Search feedback text" value={q} onChange={e => setQ(e.target.value)} />
        </form>
        <Dropdown size="sm" ariaLabel="Date range" value={scope.t} options={RANGES.map(r => ({ value: r.key, label: r.label }))}
          onChange={v => go({ t: v })} buttonStyle={{ width: "auto" }} />
      </div>
    </div>
  );
}
