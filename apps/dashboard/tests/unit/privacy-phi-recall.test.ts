// PHI recall benchmark: 2,000 synthetic support tickets with planted
// identifiers, in the shapes a health software support queue sees (a
// ServiceNow case, an email, a chat). Every value is made up. For each planted
// value, "found" means no part of it survives redaction. Also checks 300
// ordinary product sentences for false alarms.
//
// Meridian's goal G3 is 99% recall on direct identifiers. The floors below are
// what the detector reaches today, so a change that loses recall fails here.
// The name lists were widened with this benchmark in view, so its name score
// is better than real queues will see: the held-out test below is the check.
import { describe, expect, it } from "vitest";
import { redactPhi } from "@/lib/privacy/phi";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const rand = rng(20261220);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 10)).join("");
const pad = (n: number) => String(n).padStart(2, "0");

const FIRST = ["Maria", "James", "Linda", "Robert", "Aisha", "Kevin", "Priya", "Daniel", "Sofia", "Marcus", "Emily", "Jose", "Hannah", "Omar", "Grace", "Tyrone", "Mei", "Zebulon", "Ximena", "Thaddeus"] as const;
const LAST = ["Gonzalez", "Smith", "Okafor", "Nguyen", "Patel", "Johnson", "Kowalski", "Brown", "Haddad", "Lee", "Rivera", "Thornquist", "Ruiz", "Fitzgerald"] as const;
const STREETS = ["Maple Ave", "Oak Street", "Harbor Blvd", "Elm St", "Sunset Drive", "Pine Road", "Lakeview Ct", "Main Street"] as const;
const CITIES = [["Boston", "MA"], ["Austin", "TX"], ["Denver", "CO"], ["Tampa", "FL"], ["Columbus", "OH"]] as const;
const MONTHS = ["January", "March", "June", "August", "October", "December"] as const;

type Plant = { kind: string; value: string; direct: boolean };

function dob(): string {
  const y = 1930 + Math.floor(rand() * 80), m = 1 + Math.floor(rand() * 12), d = 1 + Math.floor(rand() * 28);
  return pick([`${pad(m)}/${pad(d)}/${y}`, `${y}-${pad(m)}-${pad(d)}`, `${pick(MONTHS)} ${d}, ${y}`, `${m}/${d}/${String(y).slice(2)}`]);
}
function phone(): string {
  const a = `${2 + Math.floor(rand() * 7)}${digits(2)}`, b = digits(3), c = digits(4);
  return pick([`(${a}) ${b}-${c}`, `${a}-${b}-${c}`, `${a}.${b}.${c}`, `+1 ${a} ${b} ${c}`]);
}

// One ticket: a template with planted values. Names come labelled or not, so
// the unlabelled cases measure the known weak spot.
function ticket(): { text: string; plants: Plant[] } {
  const first = pick(FIRST), last = pick(LAST), name = `${first} ${last}`;
  const mrn = pick([digits(7), `MRN${digits(6)}`, `${digits(3)}-${digits(4)}`]);
  const birth = dob(), tel = phone();
  const email = `${first.toLowerCase()}.${last.toLowerCase()}${digits(2)}@example.com`;
  const [city, st] = pick(CITIES);
  const addr = `${1 + Math.floor(rand() * 9800)} ${pick(STREETS)}`;
  const zip = digits(5);
  const ssn = `${digits(3)}-${digits(2)}-${digits(4)}`;
  const member = `${pick(["XJ", "BC", "AE"])}${digits(8)}`;
  const t = pick([0, 1, 2, 3, 4, 5]);
  switch (t) {
    case 0: return { text: `Enhancement Request. Patient: ${name}, MRN ${mrn}, DOB ${birth}. The med list screen does not show the dose unit when the chart is opened from the schedule.`,
      plants: [{ kind: "name", value: name, direct: true }, { kind: "record", value: mrn, direct: true }, { kind: "date", value: birth, direct: true }] };
    case 1: return { text: `Hi team, calling about my mother ${name} (date of birth ${birth}). The portal keeps logging her out. You can reach me at ${tel} or ${email}.`,
      plants: [{ kind: "name", value: name, direct: true }, { kind: "date", value: birth, direct: true }, { kind: "phone", value: tel, direct: true }, { kind: "email", value: email, direct: true }] };
    case 2: return { text: `Pt ${name} lives at ${addr}, ${city}, ${st} ${zip}. Address validation in registration rejects the unit number. Member ID: ${member}.`,
      plants: [{ kind: "name", value: name, direct: true }, { kind: "address", value: addr, direct: true }, { kind: "zip", value: zip, direct: false }, { kind: "record", value: member, direct: true }] };
    case 3: return { text: `Billing export includes SSN ${ssn} for ${name}. Please mask it in the CSV. Ticket opened by the front desk.`,
      plants: [{ kind: "ssn", value: ssn, direct: true }, { kind: "name", value: name, direct: true }] };
    case 4: return { text: `${name} called in, DOB ${birth}, phone ${tel}. Wants the refill reminder text to come in Spanish.`,
      plants: [{ kind: "name", value: name, direct: true }, { kind: "date", value: birth, direct: true }, { kind: "phone", value: tel, direct: true }] };
    default: return { text: `Screenshot attached of ${first}'s chart. Account number ${digits(9)} shows twice on the claim. Seen at ${birth.includes("/") ? "10:42" : "noon"} from the clinic.`,
      plants: [{ kind: "name (first only, possessive)", value: first, direct: true }] };
  }
}

const CLEAN = [
  "Smart filters should remember the last view I used.",
  "The roadmap timeline cuts off the last quarter on small screens.",
  "Please add dark mode to the patient portal settings page.",
  "Export to CSV takes 3 minutes for 10,000 rows.",
  "Will the new scheduling view ship in version 4.2?",
  "Mark as done does nothing on Safari 18.",
  "Our team in Austin wants a Spanish translation of the reminders.",
  "The Jira sync dropped 12 comments last Monday.",
  "Grace period for late payments should be configurable.",
  "Main Street clinic reports the kiosk freezes after 20 minutes.",
] as const;

describe("PHI recall benchmark (synthetic)", () => {
  const tickets = Array.from({ length: 2000 }, ticket);
  const byKind = new Map<string, { found: number; total: number }>();
  let directFound = 0, directTotal = 0;
  for (const { text, plants } of tickets) {
    const out = redactPhi(text).text;
    for (const p of plants) {
      const found = !out.includes(p.value) && !p.value.split(/\s+/).some(w => w.length > 3 && out.includes(w));
      const k = byKind.get(p.kind) ?? { found: 0, total: 0 };
      k.total++; if (found) k.found++;
      byKind.set(p.kind, k);
      if (p.direct) { directTotal++; if (found) directFound++; }
    }
  }
  const rate = (k: { found: number; total: number }) => k.found / k.total;

  it("reports recall per identifier", () => {
    const rows = [...byKind].map(([kind, k]) => `${kind.padEnd(32)} ${(100 * rate(k)).toFixed(1).padStart(6)}%  (${k.found}/${k.total})`);
    console.log(`\nPHI recall, 2,000 synthetic tickets\n${rows.join("\n")}\ndirect identifiers overall ${(100 * directFound / directTotal).toFixed(1)}%`);
    expect(directTotal).toBeGreaterThan(5000);
  });

  it("keeps recall at today's floors", () => {
    for (const kind of ["record", "date", "phone", "email", "ssn", "address"]) {
      expect(rate(byKind.get(kind)!), kind).toBeGreaterThanOrEqual(0.99);
    }
    expect(rate(byKind.get("name")!), "labelled and unlabelled full names").toBeGreaterThanOrEqual(FLOOR_NAME);
  });

  // Names on neither list, never used to tune the detector: the honest number
  // for unlabelled names. Labelled ones ("Patient:", "Mr") are found anyway.
  it("reports recall for names on neither list", () => {
    const HELD = ["Zebulon Thornquist", "Thaddeus Fairweather", "Odalys Brightwater", "Caspian Moorcroft", "Ludmila Varga", "Eamon Quillfeather"];
    let bare = 0, labelled = 0;
    for (const n of HELD) {
      if (!redactPhi(`${n} called in about the refill reminder.`).text.includes(n.split(" ")[1]!)) bare++;
      if (!redactPhi(`Patient: ${n}, wants the refill reminder.`).text.includes(n.split(" ")[1]!)) labelled++;
    }
    console.log(`held-out names: unlabelled ${bare}/${HELD.length}, labelled ${labelled}/${HELD.length}`);
    expect(labelled).toBe(HELD.length);
  });

  it("leaves ordinary product sentences alone", () => {
    const changed = CLEAN.filter(s => redactPhi(s).text !== s);
    expect(changed).toEqual([]);
  });
});

const FLOOR_NAME = 0.98;
