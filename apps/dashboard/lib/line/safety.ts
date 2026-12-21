// A first, plain-words safety screen on every customer message, before any
// model sees it. A hit hands the conversation to a person and pages the team.
// It errs on the side of paging: a false alarm costs a teammate a minute, a
// miss can cost far more. App words ("the app crashed") must not match. The agent's model can also flag a conversation.

export type SafetyKind = "violence" | "self_harm" | "abuse" | "emergency";

const RULES: Array<{ kind: SafetyKind; re: RegExp }> = [
  { kind: "self_harm", re: /\b(kill (my ?self|me)|suicid\w*|end my life|hurt myself|self[- ]harm|overdos\w*|quitarme la vida|suicidar\w*|me matar|me tuer|end it all|don'?t see the point (any ?more|of living)|don'?t want to (live|be alive|be here) any ?more|acabar con todo|acabar com tudo|en finir|no quiero vivir|n[aã]o quero (mais )?viver|je ne veux plus vivre)\b/i },
  { kind: "violence", re: /\b(assault\w*|attack(ed|ing)?|stabb?\w*|shot at|gun|knife|threat(en)?\w*|punch(ed)?|beat me|hit me|rap(e|ed)|sexual(ly)? (assault|harass)\w*|harass\w*|stalk\w*|follow(ed|ing) me|outside my (house|home|door|building|apartment|flat|room)|me (sigui\w*|est\S* siguiendo|seguiu|suit)|agred\w*|amenaz\w*|golpe\w*|pistola|cuchillo|amea[çc]\w*|agress\w*|m'a suivi\w*|me suivai?t|menac\w*|couteau|faca|navaja|devant (mon immeuble|ma maison|chez moi|ma porte)|afuera de mi (casa|edificio)|frente a mi (casa|edificio)|na frente (da minha casa|do meu pr\S+dio)|agarr\w* (my|mi|meu) (arm|brazo|bra[çc]o)|touch(ed|ing) me|grop\w*|(won'?t|wouldn'?t|did ?n'?t) let me (leave|go|get out|out)|locked me in|scared (for my (life|safety)|to go home)|afraid (for my (life|safety)|to go home)|(asking|asked|knows?) where i live|(won'?t|wouldn'?t|didn'?t) stop (staring|looking at me|following|calling|texting)|me toc[oóa]\w*|me tocou|m'a touch\w*|(he|she|they|he'll|she'll|they'll|someone|a man|a guy|a woman)\b[^.]{0,30}\b(waiting|wait) for (me|us|her|him) (after|outside|tonight|in the parking)|(be|is|was|are|were) waiting (for (me|us|her|him) )?(outside|after (we|i) close|after closing)|(showed|shows|turned) up (yelling|screaming|shouting|drunk|angry)|(yelling|screaming|shouting) at (me|us|my (staff|client|driver))|me (va a |iba a )?esperar (afuera|a la salida|cuando cierre\w*)|(vai|ia) me esperar (l[aá] fora|na sa[ií]da|quando (a gente )?fechar)|m'attend\w* (dehors|[àa] la sortie|apr[eè]s la fermeture))\b/i },
  { kind: "abuse", re: /\b(abus(e|ed|ing)|neglect\w*|maltrat\w*|negligenc\w*|left (her|him|them) alone|(kid|child|baby|toddler)\w* (was )?(left )?alone|elder abuse|bruis\w*)\b/i },
  { kind: "emergency", re: /\b(911|ambulance|injur(ed|y|ies)|bleeding|can'?t breathe|(is ?n'?t|not|won'?t|can'?t) getting up|(fell|fallen) (down|over|and)|slipped and|unconscious|passed out|faint(ed|ing)|no se (levanta|mueve)|n[aã]o (se )?levanta|ne se rel[eè]ve pas|s'est [ée]vanoui\w*|desmay\w*|desmai\w*|(car|road|traffic) (accident|crash)|crashed (my|the|our) (car|cab|taxi|truck|van)|ambulancia|herid[oa]s?|ferid[oa]s?)\b/i },
];

export function safetyCheck(text: string): SafetyKind | null {
  for (const r of RULES) if (r.re.test(text)) return r.kind;
  return null;
}
