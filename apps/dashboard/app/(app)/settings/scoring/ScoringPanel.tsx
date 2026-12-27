"use client";

import { useMemo, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import {
  byScoreDesc, compileFormula, evaluate, formatScore, FORMULA_MAX, NAME_MAX, RICE_FORMULA, REVENUE_VARIABLES, VARIABLES,
  type ScoreInputs, type ScoringConfig, type ScoringPreset,
} from "@/lib/scoring";
import { useToast } from "@/components/toast";
import { saveScoring } from "./actions";

export type PreviewRow = { shortId: string; title: string; accountName: string; input: ScoreInputs };

const PRESETS: Array<{ value: ScoringPreset; label: string }> = [
  { value: "revenue", label: "Revenue (default)" },
  { value: "rice", label: "RICE" },
  { value: "custom", label: "Your own formula" },
];
const STARTER = "arr / 1000 * impact + pipeline / 2000";
const PREVIEW_ROWS = 5;

export function ScoringPanel({ initial, canEdit, fieldLabels, preview, arrHidden }: {
  initial: ScoringConfig;
  canEdit: boolean;
  fieldLabels: string[];
  preview: PreviewRow[];
  arrHidden: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const [preset, setPreset] = useState<ScoringPreset>(initial.preset);
  const [name, setName] = useState(initial.name ?? "");
  const [formula, setFormula] = useState(initial.formula ?? STARTER);
  const [error, setError] = useState<string | null>(null);

  const text = preset === "rice" ? RICE_FORMULA : formula;
  const compiled = useMemo(
    () => (preset === "revenue" ? null : compileFormula(text, preset === "custom" ? fieldLabels : undefined)),
    [preset, text, fieldLabels],
  );
  const hiddenForMe = arrHidden && compiled?.ok && compiled.usesRevenue;
  const top = useMemo(() => {
    if (!compiled?.ok || hiddenForMe) return [];
    return preview
      .map(r => ({ ...r, score: evaluate(compiled.tree, r.input) }))
      .sort((a, b) => byScoreDesc(a.score, b.score))
      .slice(0, PREVIEW_ROWS);
  }, [compiled, preview, hiddenForMe]);

  const dirty = preset !== initial.preset
    || (preset === "custom" && (name !== (initial.name ?? "") || formula !== (initial.formula ?? STARTER)));

  function save() {
    setError(null);
    start(async () => {
      const r = await saveScoring({ preset, name, formula });
      if (!r.ok) { setError(r.error); return; }
      toast.show({ message: "Scoring saved" });
      router.refresh();
    });
  }

  return (
    <>
      <Card>
        <CardHead title="Scoring" after={<Pill>{PRESETS.find(p => p.value === initial.preset)?.label.replace(" (default)", "")}</Pill>} />
        <div className="card-body col gap-3">
          <p className="text-sm muted" style={{ margin: 0 }}>
            Revenue ranks by ARR at stake. Pick another score to add it as a sort in the inbox and a card on each request.
          </p>
          <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
            <span className="text-sm" style={{ minWidth: 90 }}>Score</span>
            <Dropdown
              ariaLabel="Score"
              value={preset}
              disabled={!canEdit || busy}
              onChange={v => setPreset(v as ScoringPreset)}
              options={PRESETS}
            />
          </div>
          {preset === "custom" && (
            <>
              <label className="row gap-3 center" style={{ flexWrap: "wrap" }}>
                <span className="text-sm" style={{ minWidth: 90 }}>Name</span>
                <input className="input" style={{ maxWidth: 220 }} value={name} maxLength={NAME_MAX} placeholder="Deal score"
                  disabled={!canEdit || busy} onChange={e => setName(e.target.value)} />
              </label>
              <label className="col gap-1">
                <span className="text-sm">Formula</span>
                <textarea className="input mono text-sm" rows={3} value={formula} maxLength={FORMULA_MAX} spellCheck={false}
                  disabled={!canEdit || busy} onChange={e => setFormula(e.target.value)} />
              </label>
            </>
          )}
          {preset === "rice" && (
            <p className="mono text-xs" style={{ margin: 0, padding: "8px 10px", borderRadius: 10, background: "var(--cream-2, #F1F0E8)" }}>{RICE_FORMULA}</p>
          )}
          {preset !== "revenue" && compiled && !compiled.ok && (
            <span className="text-xs" style={{ color: "var(--err-text)" }}>{compiled.error}</span>
          )}
          {preset !== "revenue" && (
            <details>
              <summary className="text-xs muted" style={{ cursor: "pointer" }}>What a formula can use</summary>
              <div className="col gap-1" style={{ marginTop: 8 }}>
                {VARIABLES.map(v => (
                  <span key={v.name} className="text-xs">
                    <span className="mono">{v.name}</span> <span className="muted">{v.about}</span>
                  </span>
                ))}
                <span className="text-xs">
                  <span className="mono">[Field]</span>{" "}
                  <span className="muted">
                    {fieldLabels.length ? `A custom number field: ${fieldLabels.map(l => `[${l}]`).join(", ")}` : "A custom number field (none yet)"}
                  </span>
                </span>
                <span className="text-xs muted">
                  <span className="mono">+ - * / ^ ( )</span>, <span className="mono">min max log sqrt abs round</span>,{" "}
                  <span className="mono">fallback(x, 1)</span> when a value is missing.
                </span>
              </div>
            </details>
          )}
          {canEdit ? (
            <div className="row gap-3 center">
              <Btn sm variant="primary" disabled={busy || !dirty || (preset !== "revenue" && !compiled?.ok)} onClick={save}>Save</Btn>
              {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
            </div>
          ) : (
            <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this.</p>
          )}
        </div>
      </Card>

      {preset !== "revenue" && compiled?.ok && (
        <Card>
          <CardHead title="Top open requests" after={<span className="text-xs muted">{preview.length} open</span>} />
          <div className="card-body col gap-2">
            {hiddenForMe ? (
              <p className="text-sm muted" style={{ margin: 0 }}>This score uses {compiled.variables.filter(v => REVENUE_VARIABLES.has(v)).join(" and ")}, which your role can't see.</p>
            ) : top.length === 0 ? (
              <p className="text-sm muted" style={{ margin: 0 }}>No open requests yet.</p>
            ) : top.map((r, i) => (
              <div key={r.shortId} className="row gap-3 center" style={{ minWidth: 0 }}>
                <span className="mono text-xs muted" style={{ width: 16 }}>{i + 1}</span>
                <span className="col" style={{ minWidth: 0, flex: 1, gap: 1 }}>
                  <span className="text-sm truncate">{r.title}</span>
                  <span className="text-2xs muted truncate">{r.shortId} · {r.accountName}</span>
                </span>
                <span className="mono text-sm" style={{ fontWeight: 600 }}>{formatScore(r.score)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}
