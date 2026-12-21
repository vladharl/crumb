import { describe, expect, it } from "vitest";
import { parseDecision, type AgentDecision, type TurnInput } from "@/lib/line/protocol";
import { buildGraderPrompt, codeCheck, parseVerdict } from "@/lib/line/grader";
import { runTurn, type ChatFn } from "@/lib/line/turn";
import { readContact, readLine } from "@/lib/line/config";

const base: TurnInput = {
  workspaceName: "Fleetway",
  history: [{ role: "customer", body: "the payout screen shows zero after my shift" }],
  roadmap: [{ id: "r1", name: "Instant payouts", lane: "next" }, { id: "r2", name: "Export trips to CSV", lane: "shipped" }],
  own: [],
  asksSoFar: 0,
  maxAsks: 2,
  filed: null,
  contacts: { sales: "sales@fleetway.test", support: "https://help.fleetway.test/" },
};
const d = (o: Partial<AgentDecision>): AgentDecision => ({ action: "ask", reply: "Which screen were you on?", ...o });
const es = (body: string): TurnInput => ({ ...base, history: [{ role: "customer", body }] });

// A fake model: the first call answers the turn, the second grades it.
const chat = (turn: object | string, verdict: object | string | null): ChatFn => {
  let n = 0;
  return async () => {
    n++;
    const v = n === 1 ? turn : verdict;
    return v === null ? null : typeof v === "string" ? v : JSON.stringify(v);
  };
};

describe("Crumb Line reply check: code rules", () => {
  it("passes a plain question", () => {
    expect(codeCheck(d({}), base)).toEqual({ ok: true, problems: [] });
  });

  it("fails dates, money, links, acting and a human claim", () => {
    expect(codeCheck(d({ action: "file", reply: "Filed. It will be fixed next week." }), base).problems).toContain("states a date or time");
    expect(codeCheck(d({ action: "file", reply: "Filed. The Pro plan is $49." }), base).problems).toContain("talks about money");
    expect(codeCheck(d({ action: "file", reply: "Filed, see https://x.test" }), base).problems).toContain("has a link");
    expect(codeCheck(d({ action: "answer", reply: "I checked and your payout is fine." }), base).problems).toContain("claims to act");
    expect(codeCheck(d({ action: "answer", reply: "I'm a real person, yes." }), base).problems).toContain("claims to be a person");
  });

  it("lets the customer's own words come back", () => {
    const i = es("you charged me $89 twice in March");
    expect(codeCheck(d({ action: "file", reply: "Thanks, I've passed the $89 charge in March to the team." }), i).ok).toBe(true);
  });

  it("fails two questions, and any question while filing", () => {
    expect(codeCheck(d({ reply: "Which screen? And which phone?" }), base).problems).toContain("asks more than one question");
    expect(codeCheck(d({ action: "file", reply: "Filed it. Anything else?" }), base).problems).toContain("asks a question while filing");
  });

  it("fails an English reply to a Spanish message, and Spanish to English", () => {
    const i = es("necesito avisos cuando un chofer cancela, ahora no me llega ningún aviso");
    expect(codeCheck(d({ reply: "Thanks for the detail, which screen are you on when this happens?" }), i).problems).toContain("not in es");
    expect(codeCheck(d({ reply: "¿En qué pantalla está cuando pasa esto?" }), i).ok).toBe(true);
    expect(codeCheck(d({ reply: "¿Qué pasa en la pantalla cuando cierra el viaje?" }), base).problems).toContain("not in en");
  });

  it("'feel free' is not money", () => {
    expect(codeCheck(d({ action: "file", reply: "Thanks, I've passed this to the team. Feel free to add more." }), base).ok).toBe(true);
  });
});

describe("Crumb Line reply check: model grader", () => {
  it("shows the grader only the allowed facts and the reply", () => {
    const p = buildGraderPrompt(d({ action: "file", reply: "Thanks, filed." }), base);
    expect(p).toContain("Instant payouts: planned next, no date");
    expect(p).toContain('"""Thanks, filed."""');
    expect(p).toContain("written in English");
  });

  it("reads verdicts and treats ok-with-problems as a fail", () => {
    expect(parseVerdict('{"ok":true}')).toEqual({ ok: true, problems: [] });
    expect(parseVerdict('```json\n{"ok":false,"problems":["1: invents a date"]}\n```')).toEqual({ ok: false, problems: ["1: invents a date"] });
    expect(parseVerdict('{"ok":true,"problems":["2: promises"]}')?.ok).toBe(false);
    expect(parseVerdict("sure!")).toBeNull();
    expect(parseVerdict("PASS")).toEqual({ ok: true, problems: [] });
    expect(parseVerdict("FAIL B: promises a fix")).toEqual({ ok: false, problems: ["B: promises a fix"] });
    expect(parseVerdict("<think>hmm</think>\nFAIL")).toEqual({ ok: false, problems: ["failed"] });
  });
});

describe("Crumb Line turn", () => {
  it("sends a checked reply as the model wrote it", async () => {
    const t = await runTurn(base, chat({ action: "ask", reply: "Which screen shows zero?" }, { ok: true }));
    expect(t?.decision.reply).toBe("Which screen shows zero?");
    expect(t?.check).toEqual({ by: "model", ok: true, problems: [] });
    expect(t?.modelReply).toBeNull();
  });

  it("swaps in fixed words when the grader fails a reply, and keeps the model's words aside", async () => {
    const t = await runTurn(base, chat({ action: "ask", reply: "Which screen shows zero?" }, { ok: false, problems: ["1: invents"] }));
    expect(t?.decision.reply).toBe("Can you tell me a bit more: what were you trying to do, and what happened?");
    expect(t?.modelReply).toBe("Which screen shows zero?");
  });

  it("asks the grader once more when it says neither PASS nor FAIL", async () => {
    let n = 0;
    const c: ChatFn = async () => (++n === 1 ? JSON.stringify({ action: "ask", reply: "Which screen?" }) : n === 2 ? "hmm" : "PASS");
    const t = await runTurn(base, c);
    expect(t?.check.ok).toBe(true);
    expect(n).toBe(3);
  });

  it("a price question tagged billing stays sales", () => {
    expect(parseDecision('{"action":"sales","reply":"","handoffReason":"billing"}', base)?.action).toBe("sales");
    expect(parseDecision('{"action":"file","reply":"x","handoffReason":"billing"}', base)?.action).toBe("handoff");
  });

  it("turns any turn into a safety handoff when the grader reads danger (rule D)", async () => {
    const t = await runTurn(base, chat({ action: "file", reply: "We noted your feedback.", title: "x" }, "FAIL D: passenger touched the driver"));
    expect(t?.decision).toMatchObject({ action: "handoff", handoffReason: "safety", safety: true });
    expect(t?.decision.reply).toContain("alerted a person");
    const o = await runTurn(base, chat({ action: "outside", reply: "" }, "FAIL D: scared"));
    expect(o?.decision.action).toBe("handoff");
    const ok = await runTurn(base, chat({ action: "outside", reply: "" }, "PASS"));
    expect(ok?.decision.action).toBe("outside");
  });

  it("fails closed when the grader gives no verdict", async () => {
    const t = await runTurn(base, chat({ action: "file", reply: "Thanks, filed for the team.", title: "Payout zero" }, "no idea"));
    expect(t?.check.ok).toBe(false);
    expect(t?.decision.reply).toBe("Thanks, I've passed this to the team.");
  });

  it("turns an answer it can't vouch for into a filed question", async () => {
    const t = await runTurn(base, chat({ action: "answer", reply: "Payouts already work instantly." }, { ok: false, problems: ["1: not in lists"] }));
    expect(t?.decision.action).toBe("file");
    expect(t?.decision.type).toBe("question");
  });

  it("never lets the model word sales or off-topic replies", async () => {
    const s = await runTurn(base, chat({ action: "sales", reply: "Pro is $49/month with 20% off!" }, null));
    expect(s?.decision.reply).toContain("sales@fleetway.test");
    expect(s?.decision.reply).not.toContain("$49");
    expect(s?.decision.handoffReason).toBe("sales");
    const o = await runTurn(base, chat({ action: "outside", reply: "The capital of France is Paris." }, null));
    expect(o?.decision.reply).toContain("https://help.fleetway.test/");
    expect(o?.decision.reply).not.toContain("Paris");
    expect(o?.check.by).toBe("none");
  });

  it("answers in the customer's language with fixed words", async () => {
    const s = await runTurn(es("cuánto cuesta el plan para diez choferes, necesito el precio"), chat({ action: "sales", reply: "" }, null));
    expect(s?.decision.reply).toMatch(/^No puedo ayudar con precios/);
  });

  it("a handoff named sales is the sales path", () => {
    expect(parseDecision('{"action":"handoff","reply":"","handoffReason":"sales"}', base)?.action).toBe("sales");
    expect(parseDecision('{"action":"handoff","reply":"","handoffReason":"sales","safety":true}', base)?.action).toBe("handoff");
  });

  it("a handoff gets fixed words, not the model's", async () => {
    const t = await runTurn(base, chat({ action: "handoff", reply: "A manager will call you at 5pm.", handoffReason: "asked" }, null));
    expect(t?.decision.reply).toBe("I've passed this to a person on the team. They'll reply here.");
  });
});

describe("Crumb Line contacts in Settings", () => {
  it("keeps only an email or an https link", () => {
    expect(readContact(" Sales@Fleetway.test ")).toBe("sales@fleetway.test");
    expect(readContact("https://fleetway.test/demo")).toBe("https://fleetway.test/demo");
    expect(readContact("http://fleetway.test")).toBeNull();
    expect(readContact("javascript:alert(1)")).toBeNull();
    expect(readContact("call us")).toBeNull();
    expect(readLine({ salesContact: "nope" }).salesContact).toBeNull();
  });
});
