// Health information (PHI) detection for the "phi" redaction kind: the 18
// identifiers of the HIPAA Safe Harbor method (45 CFR 164.514(b)(2)), found in
// free text and in the words OCR reads from a screenshot (lib/privacy/ocr).
// Pure and client-safe, so Settings can preview it as you type.
//
// What each kind covers (Safe Harbor number in brackets):
//   name      names after a label (Patient:, Mr, DOB-style forms) or a common
//             first name followed by a capitalised word [1]
//   address   street addresses and PO boxes [2]
//   zip       ZIP codes after a state or a "ZIP" label [2]
//   date      full dates in any common form, removed whole [3]
//   age       ages over 89 [3]
//   phone     phone and fax numbers [4, 5]
//   email     email addresses [6]
//   ssn       social security numbers [7]
//   record    medical record, health plan, account, license and device
//             numbers after their label [8, 9, 10, 11, 13]
//   vehicle   VINs and plates after a label [12]
//   url       web addresses [14]
//   ip        IPv4 and IPv6 addresses [15]
//   id        any other run of 7 or more digits [18]
// Biometric identifiers [16] and face photos [17] are not text. Screenshots go
// through OCR; a photo of a face is not detected (see lib/privacy/ocr).
// ponytail: patterns and a name list, not a model. A name with no label and an
// uncommon first name ("Zebulon Smith") can stay. Report missed PHI covers it.

export const PHI_KINDS = [
  "name", "address", "zip", "date", "age", "phone", "email", "ssn", "record", "vehicle", "url", "ip", "id",
] as const;
export type PhiKind = (typeof PHI_KINDS)[number];

export const PHI_MARKERS: Record<PhiKind, string> = {
  name: "[name removed]",
  address: "[address removed]",
  zip: "[ZIP removed]",
  date: "[date removed]",
  age: "[age removed]",
  phone: "[phone removed]",
  email: "[email removed]",
  ssn: "[SSN removed]",
  record: "[record number removed]",
  vehicle: "[vehicle ID removed]",
  url: "[URL removed]",
  ip: "[IP removed]",
  id: "[ID removed]",
};

export type PhiSpan = { start: number; end: number; kind: PhiKind };

// Common US first names (SSA lists), lower case. Words that are also ordinary
// English (may, june, will, mark, grace, hope, faith, bill, rose, jack…) are
// left out so a sentence such as "Will Smart filters ship" stays.
const FIRST_NAMES = new Set((
  "james john robert michael david william richard joseph thomas charles christopher daniel matthew anthony donald " +
  "steven paul andrew joshua kenneth kevin brian george timothy ronald edward jason jeffrey ryan jacob gary nicholas " +
  "eric jonathan stephen larry justin scott brandon benjamin samuel gregory alexander frank raymond patrick dennis " +
  "jerry tyler aaron jose adam nathan henry douglas zachary peter kyle noah ethan jeremy walter christian keith roger " +
  "terry austin sean gerald carl harold dylan arthur lawrence jordan jesse bryan billy bruce gabriel joe logan alan " +
  "juan albert willie elijah wayne randy vincent liam mason lucas oliver elias carlos luis miguel jorge diego pedro " +
  "mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty sandra margaret ashley " +
  "kimberly emily donna michelle carol amanda melissa deborah stephanie rebecca sharon laura cynthia dorothy amy " +
  "kathleen angela shirley brenda emma anna pamela nicole samantha katherine christine helen debra rachel carolyn " +
  "janet maria catherine heather diane olivia julie virginia victoria kelly lauren christina joan evelyn judith " +
  "andrea hannah megan cheryl jacqueline martha madison teresa gloria sara janice ann kathryn abigail sophia frances " +
  "jean alice judy isabella julia denise amber doris marilyn danielle beverly theresa diana natalie brittany " +
  "charlotte marie kayla alexis lori ava mia harper amelia ella chloe zoe lily layla aria riley nora camila " +
  "elena sofia valentina lucia carmen rosa ana gabriela fernanda mariana daniela ximena guadalupe " +
  "mohammed muhammad ahmed ali omar fatima aisha wei li ming hui yan jun priya raj anil sunita deepak " +
  "marcus tyrone darnell jamal andre malik deshawn mei xin yuki " +
  "ivan dmitri sergei olga natasha svetlana vladimir yuki hiroshi kenji akira"
).split(" "));

// Common US surnames (Census 2010 top list), lower case, for "Zebulon
// Okafor"-style names whose first name is not on the list above. Surnames that
// are also ordinary words (brown, white, green, young, king, hill, wood, long,
// stone, price, park, hunter, bell, gray, cook, banks, rose) are left out.
const SURNAMES = new Set((
  "smith johnson williams jones garcia miller davis rodriguez martinez hernandez lopez gonzalez wilson anderson " +
  "thomas taylor moore jackson martin lee perez thompson harris sanchez clark ramirez lewis robinson walker " +
  "allen scott torres nguyen flores adams nelson baker rivera campbell mitchell carter roberts gomez phillips " +
  "evans turner diaz parker cruz edwards collins reyes stewart morris morales murphy cook rogers gutierrez ortiz " +
  "morgan cooper peterson bailey reed kelly howard ramos kim cox richardson watson brooks chavez bennett " +
  "mendoza ruiz hughes alvarez castillo sanders patel myers jimenez foster powell jenkins perry russell sullivan " +
  "fisher henderson coleman simmons patterson jordan reynolds hamilton graham wallace gonzales griffin " +
  "west hayes bryant herrera gibson ellis tran medina aguilar marshall vasquez castro wagner fernandez " +
  "chen wang li zhang liu yang huang zhao wu zhou nguyen pham hoang vu kowalski nowak okafor okonkwo adeyemi " +
  "haddad khan ahmed hussain singh kumar shah das gupta mehta fitzgerald obrien o'brien mcdonald kennedy " +
  "schmidt schneider weber becker hoffmann schulz rossi russo romano ferrari esposito ivanov petrov silva santos"
).split(" "));

// Words that start a sentence in feedback and are never part of a name.
const NOT_A_NAME = new Set((
  "the a an and or but if when then this that these those it its we our you your they their he she his her i my me " +
  "please thanks thank hi hello hey dear team support crumb app page button chart tab view report dashboard " +
  "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august " +
  "september october november december today yesterday tomorrow " +
  "id mrn dob ssn number no phone fax email account record chart portal plan policy"
).split(" "));

const CAP = "[A-Z][a-zA-Z'’-]{1,}";
const CAP_OR_UPPER = "(?:[A-Z][a-zA-Z'’-]+)";

// A label that names a person, then up to three name words, "Last, First" too.
// Relationship labels ignore case; titles (Mr, Dr) must be capitalised so
// "500 ms Then" is not a name; "name" needs "is" or a colon.
const NAME_TAIL = `(${CAP_OR_UPPER}(?:,?\\s+${CAP_OR_UPPER}){0,2}(?:\\s+[A-Z]\\.)?)`;
const NAME_LABELED = [
  new RegExp(
    String.raw`\b(?:patient|pt|member|resident|client|guardian|parent|mother|father|son|daughter|` +
    String.raw`wife|husband|spouse|caregiver|caller)\b(?:'s)?(?:\s+name)?(?:\s+is)?\s*[:#-]?\s*` + NAME_TAIL,
    "gi",
  ),
  new RegExp(String.raw`\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|MR|MRS|MS|DR)\b\.?\s+` + NAME_TAIL, "g"),
  new RegExp(String.raw`\bname\s*(?:is|:)\s*` + NAME_TAIL, "gi"),
];
const FIRST_POSSESSIVE = /\b([A-Z][a-z]+)['’]s\s+(?:chart|record|records|file|labs?|results?|visit|appointment|meds|medications?|prescriptions?|insurance|claim|bill|diagnosis|scan|x-ray|mri|referral)\b/g;
const NAME_PAIR = new RegExp(`\\b(${CAP})\\s+(?:[A-Z]\\.\\s+)?(${CAP})\\b`, "g");

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATE_PATTERNS = [
  /(?<![\w./-])\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})(?![\w/-])/g,         // 03/14/1957, 3-14-57
  /(?<![\w./-])\d{4}-\d{1,2}-\d{1,2}(?![\w/-])/g,                            // 1957-03-14
  new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, "gi"), // March 14, 1957
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?(?:,?\\s+\\d{4})?\\b`, "gi"),  // 14 March 1957
];
const DOB_LABELED = /\b(?:dob|d\.o\.b\.?|date of birth|born|birth ?date|dod|date of death|admitted|admission date|discharged|discharge date)\b\s*[:#-]?\s*(\d[\d/.-]{4,9}\d)/gi;

const AGE = /\b(?:age[d]?\s*[:#-]?\s*)?(?:9\d|1[0-2]\d)\s*(?:-|\s)?(?:years?|yrs?|y\/?o|year-old|years-old)\b|\bage[d]?\s*[:#-]?\s*(?:9\d|1[0-2]\d)\b/gi;

const SUFFIXES = "street st avenue ave road rd boulevard blvd drive dr lane ln way court ct place pl terrace ter parkway pkwy highway hwy circle cir square sq trail trl".split(" ");
// Capitalised or upper case only, so "3 times on the way" is not an address.
const STREET_SUFFIX = SUFFIXES.flatMap(w => [w[0]!.toUpperCase() + w.slice(1), w.toUpperCase()]).join("|");
const ADDRESS = new RegExp(
  `\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Z0-9][a-zA-Z0-9'’-]*\\s+){1,4}(?:${STREET_SUFFIX})\\b\\.?` +
  `(?:,?\\s*(?:[Aa]pt|APT|[Aa]partment|[Uu]nit|UNIT|[Ss]uite|STE|[Ss]te|#)\\.?\\s*[A-Za-z0-9-]+)?`,
  "g",
);
const PO_BOX = /\bp\.?\s?o\.?\s*box\s+\d+\b/gi;
const STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR";
const ZIP = new RegExp(`(?:\\b(?:${STATES})\\b,?\\s+|\\bzip(?:\\s*code)?\\s*[:#-]?\\s*)(\\d{5}(?:-\\d{4})?)\\b`, "g");
const ZIP_LABEL_CI = /\bzip(?:\s*code)?\s*[:#-]?\s*(\d{5}(?:-\d{4})?)\b/gi;

const RECORD_LABELED = new RegExp(
  String.raw`\b(?:mrn|mr#|medical record(?:\s+(?:number|no\.?|#))?|chart(?:\s+(?:number|no\.?|#))|patient id|patient #|` +
  String.raw`member id|member #|member number|subscriber id|policy(?:\s+(?:number|no\.?|#|id))|group(?:\s+(?:number|no\.?|#))|` +
  String.raw`medicaid(?:\s+(?:id|number|#))?|medicare(?:\s+(?:id|number|#))?|mbi|hicn|insurance id|beneficiary(?:\s+(?:id|number))?|` +
  String.raw`account(?:\s+(?:number|no\.?|#))|acct\s*#?|claim(?:\s+(?:number|no\.?|#))|encounter(?:\s+(?:id|number|#))|` +
  String.raw`license(?:\s+(?:number|no\.?|#))?|licence(?:\s+(?:number|no\.?|#))?|dea(?:\s+(?:number|no\.?|#))?|npi|certificate(?:\s+(?:number|no\.?|#))?|` +
  String.raw`serial(?:\s+(?:number|no\.?|#))?|s\/n|device id|udi|imei)\b\.?\s*[:#-]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,})`,
  "gi",
);
const VIN = /\b(?=[A-HJ-NPR-Z0-9]{17}\b)(?=[A-HJ-NPR-Z0-9]*\d)(?=[A-HJ-NPR-Z0-9]*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}\b/g;
const PLATE = /\b(?:license plate|plate(?:\s+(?:number|no\.?|#))?|tag number)\s*[:#-]?\s*((?=[A-Z0-9 -]*\d)[A-Z0-9][A-Z0-9 -]{1,8}[A-Z0-9])\b/gi;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SSN = /(?<![\w-])\d{3}[- ]\d{2}[- ]\d{4}(?![\w-])/g;
const PHONE = /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}(?![\w])/g;
const URL = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
const IPV6 = /(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}:?){1,6}(?![\w:])/gi;
const LONG_DIGITS = /(?<![\w.])\d{7,}(?![\w.])/g;

function each(re: RegExp, text: string, fn: (m: RegExpExecArray) => void) {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    fn(m);
    if (m[0].length === 0) re.lastIndex++;
  }
}

// The span of capture group `g` inside match m (the label before it stays).
function groupSpan(m: RegExpExecArray, g = 1): { start: number; end: number } | null {
  const v = m[g];
  if (!v) return null;
  const at = m.index + m[0].lastIndexOf(v);
  return { start: at, end: at + v.length };
}

function isNameWord(w: string): boolean {
  return !NOT_A_NAME.has(w.toLowerCase());
}

/** Every PHI span in `text`, sorted, with overlaps merged into the first kind. */
export function findPhi(text: string): PhiSpan[] {
  if (!text) return [];
  const spans: PhiSpan[] = [];
  const add = (start: number, end: number, kind: PhiKind) => { if (end > start) spans.push({ start, end, kind }); };
  const addWhole = (re: RegExp, kind: PhiKind) => each(re, text, m => add(m.index, m.index + m[0].length, kind));
  const addGroup = (re: RegExp, kind: PhiKind) => each(re, text, m => { const s = groupSpan(m); if (s) add(s.start, s.end, kind); });

  // Labeled values first, so "MRN: 00482913" is a record, not a bare id.
  addGroup(RECORD_LABELED, "record");
  addGroup(PLATE, "vehicle");
  addWhole(VIN, "vehicle");
  addWhole(EMAIL, "email");
  addWhole(URL, "url");
  addWhole(IPV4, "ip");
  each(IPV6, text, m => { if (/[a-f]/i.test(m[0]) || m[0].includes("::")) add(m.index, m.index + m[0].length, "ip"); });
  addGroup(DOB_LABELED, "date");
  for (const re of DATE_PATTERNS) addWhole(re, "date");
  addWhole(SSN, "ssn");
  each(PHONE, text, m => {
    const n = m[0].replace(/\D/g, "").length;
    if (n >= 10 && n <= 15) add(m.index, m.index + m[0].length, "phone");
  });
  addWhole(AGE, "age");
  addWhole(ADDRESS, "address");
  addWhole(PO_BOX, "address");
  addGroup(ZIP, "zip");
  addGroup(ZIP_LABEL_CI, "zip");

  for (const re of NAME_LABELED) each(re, text, m => {
    const s = groupSpan(m);
    if (!s) return;
    // Trim words that are not names off the end ("Patient Maria said").
    const words = text.slice(s.start, s.end).split(/(\s+|,\s*)/);
    let keep = "";
    for (const w of words) {
      if (/^\s+$|^,\s*$/.test(w)) { keep += w; continue; }
      if (!/^[A-Z]/.test(w) || !isNameWord(w)) break;
      keep += w;
    }
    keep = keep.replace(/[\s,]+$/, "");
    if (keep) add(s.start, s.start + keep.length, "name");
  });
  each(NAME_PAIR, text, m => {
    const first = m[1]!.toLowerCase(), last = m[2]!.toLowerCase().replace(/['’]s$/, "");
    if (FIRST_NAMES.has(first) && isNameWord(m[2]!)) add(m.index, m.index + m[0].length, "name");
    else if (SURNAMES.has(last) && isNameWord(m[1]!) && !FIRST_NAMES.has(last)) add(m.index, m.index + m[0].length, "name");
  });
  // A known first name on its own before a clinical noun: "Maria's chart".
  each(FIRST_POSSESSIVE, text, m => {
    if (FIRST_NAMES.has(m[1]!.toLowerCase())) add(m.index, m.index + m[1]!.length, "name");
  });

  addWhole(LONG_DIGITS, "id");

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: PhiSpan[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) { last.end = Math.max(last.end, s.end); continue; }
    merged.push({ ...s });
  }
  return merged;
}

export type PhiResult = { text: string; count: number; kinds: PhiKind[] };

/** `text` with every PHI span swapped for its marker. */
export function redactPhi(text: string): PhiResult {
  const spans = findPhi(text);
  if (!spans.length) return { text, count: 0, kinds: [] };
  let out = "";
  let at = 0;
  const kinds = new Set<PhiKind>();
  for (const s of spans) {
    out += text.slice(at, s.start) + PHI_MARKERS[s.kind];
    at = s.end;
    kinds.add(s.kind);
  }
  out += text.slice(at);
  return { text: out, count: spans.length, kinds: [...kinds] };
}

/** Remove extra terms a reviewer typed (a missed name), case-insensitive, whole words. */
export function redactTerms(text: string, terms: readonly string[]): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const raw of terms) {
    const t = raw.trim();
    if (t.length < 2) continue;
    const re = new RegExp(`(?<![\\w])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "gi");
    out = out.replace(re, () => { count++; return "[PHI removed]"; });
  }
  return { text: out, count };
}
