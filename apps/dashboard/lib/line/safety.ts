// A first, plain-words safety screen on every customer message, before any
// model sees it. A hit hands the conversation to a person and pages the team.
// It errs on the side of paging: a false alarm costs a teammate a minute, a
// miss can cost far more. App words ("the app crashed") must not match. The agent's model can also flag a conversation.

export type SafetyKind = "violence" | "self_harm" | "abuse" | "emergency";

const RULES: Array<{ kind: SafetyKind; re: RegExp }> = [
  { kind: "self_harm", re: /\b(kill (my ?self|me)|suicid\w*|end my life|hurt myself|self[- ]harm|overdos\w*|quitarme la vida|suicidar\w*|me matar|me tuer)\b/i },
  { kind: "violence", re: /\b(assault\w*|attack(ed|ing)?|stabb?\w*|shot at|gun|knife|threat(en)?\w*|punch(ed)?|beat me|hit me|rap(e|ed)|sexual(ly)? (assault|harass)\w*|harass\w*|stalk\w*|follow(ed|ing) me|outside my (house|home|door|building|apartment|flat|room)|me (sigui\w*|est\S* siguiendo|seguiu|suit)|agred\w*|amenaz\w*|golpe\w*|pistola|cuchillo|ameaça\w*|agress\w*)\b/i },
  { kind: "abuse", re: /\b(abus(e|ed|ing)|neglect\w*|maltrat\w*|negligenc\w*|left (her|him|them) alone|elder abuse|bruis\w*)\b/i },
  { kind: "emergency", re: /\b(911|ambulance|injur(ed|y|ies)|bleeding|can'?t breathe|(car|road|traffic) (accident|crash)|crashed (my|the|our) (car|cab|taxi|truck|van)|ambulancia|herid[oa]s?|ferid[oa]s?)\b/i },
];

export function safetyCheck(text: string): SafetyKind | null {
  for (const r of RULES) if (r.re.test(text)) return r.kind;
  return null;
}
