// Runs work that shares a key one after the other, so two of the same request
// at once (a double click, a resend, two tabs) can't both find that nothing has
// happened yet. Different keys don't wait for each other.
// ponytail: in this process only. One dashboard process is the deployment
// shape; with more, use a Postgres advisory lock here.
const g = globalThis as typeof globalThis & { __crumbTurns?: Map<string, Promise<unknown>> };
const turns = (g.__crumbTurns ??= new Map());

export function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(key) ?? Promise.resolve()).then(work, work);
  const settled: Promise<unknown> = mine.catch(() => {}).then(() => { if (turns.get(key) === settled) turns.delete(key); });
  turns.set(key, settled);
  return mine;
}
