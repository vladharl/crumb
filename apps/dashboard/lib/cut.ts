// Cutting text at a length without leaving half an emoji behind. Half of one
// shows as a broken mark, and the server and the browser write it differently,
// which makes React draw the whole page again.

/** The first `max` characters, or one less when that would split an emoji. */
export const cut = (s: string, max: number): string => s.slice(0, max).replace(/[\ud800-\udbff]$/, "");

/** The first letter (or whole emoji) of a name, for an avatar. */
export const firstLetter = (name: string): string => (String.fromCodePoint(name.trim().codePointAt(0) ?? 63)).toUpperCase();
