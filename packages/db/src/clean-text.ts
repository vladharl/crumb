// Postgres text can't hold the NUL character, and its JSON can't hold half of
// an emoji (what cutting a string at a fixed length can leave). One such
// character in a page title, a link or a pasted message fails the whole write
// with an error 500. Both become "\uFFFD", the usual sign for a character that
// can't be shown. Replaced, not removed, so a lookup never matches a value the
// caller didn't give.

const JSON_TYPES = new Set(["114", "3802"]);

/** Serialized JSON writes these characters as escapes, or lets them through as they are. */
export function cleanJson(json: string): string {
  if (!/\\u|[\0\ud800-\udfff]/.test(json)) return json;
  // Escapes are read one whole escape at a time, so the "\\u0000" somebody
  // typed (an escaped backslash, then u0000) stays as it is.
  return cleanHalves(json).replace(/\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\[^]|\0/g, (m) =>
    m === "\0" || /^\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})$/.test(m) ? "\\ufffd" : m);
}

const cleanHalves = (s: string) => s.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (m) => (m.length === 2 ? m : "\ufffd"));

type Serializers = Record<string, (value: unknown) => unknown>;

/** The client's serializers, with the cleaning after each one. */
export function cleaning(serializers: Serializers): Serializers {
  const clean = (type: string, out: unknown) =>
    typeof out !== "string" ? out : JSON_TYPES.has(type) ? cleanJson(out) : out.includes("\0") ? out.replaceAll("\0", "\ufffd") : out;
  return new Proxy(serializers, {
    // Every type has one, so text (which postgres.js sends as it is) is cleaned too.
    has: () => true,
    get: (own, type) => {
      if (typeof type === "symbol") return Reflect.get(own, type);
      return (value: unknown) => clean(type, own[type] ? own[type](value) : `${value}`);
    },
  });
}
