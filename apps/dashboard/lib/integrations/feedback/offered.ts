// Connectors a workspace can't newly connect right now. One that is already
// connected keeps syncing and can be updated or disconnected, and requests that
// came from it keep their name. Take a provider out of the set to offer it
// again. Client-safe.
export const NOT_OFFERED: ReadonlySet<string> = new Set(["zendesk"]);

/** The options to show: all that are offered, plus any this workspace uses. */
export function offeredOptions<T extends { value: string }>(options: readonly T[], inUse: readonly string[]): T[] {
  return options.filter((o) => !NOT_OFFERED.has(o.value) || inUse.includes(o.value));
}
