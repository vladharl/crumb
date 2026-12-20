import type { FieldDef } from "./custom-fields";
import { activeFormula, compileFormula, type ScoreField, type ScoringConfig } from "./scoring";

/** What a page needs to score requests on the client. */
export type ClientScoring = { name: string; formula: string; fields: ScoreField[]; usesRevenue: boolean };

/** Every custom number field a formula can read as [Label]. */
export function scoreFields(itemDefs: FieldDef[], accountDefs: FieldDef[]): ScoreField[] {
  return [
    ...accountDefs.filter(f => f.type === "number").map(f => ({ id: f.id, label: f.label, entity: "account" as const })),
    ...itemDefs.filter(f => f.type === "number").map(f => ({ id: f.id, label: f.label, entity: "item" as const })),
  ];
}

/**
 * The workspace's scoring for this viewer, or null for the revenue default.
 * A formula that reads dollars is withheld from a role without "See ARR".
 */
export function clientScoring(
  config: ScoringConfig | null | undefined, fields: ScoreField[], arrHidden: boolean,
): ClientScoring | null {
  const active = activeFormula(config);
  if (!active) return null;
  // Presets may name fields the workspace doesn't have (they fall back), so
  // only a custom formula is held to the field list.
  const compiled = compileFormula(active.formula, config?.preset === "custom" ? fields.map(f => f.label) : undefined);
  if (!compiled.ok) return null;
  if (arrHidden && compiled.usesRevenue) return null;
  return { ...active, fields, usesRevenue: compiled.usesRevenue };
}
