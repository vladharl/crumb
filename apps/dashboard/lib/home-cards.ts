// The question cards Home can show. Admins pick the workspace's cards and
// their order (workspaces.home_cards); each person can pin one more for
// themselves (workspace_users.home_pin). Each card answers one question and
// links to the page that answers it in full.

export const HOME_CARDS = [
  { id: "needs",   question: "Waiting on you",                    href: "/needs-you" },
  { id: "build",   question: "What should we build?",             href: "/insights?v=revenue" },
  { id: "untold",  question: "Who hasn't heard back?",            href: "/initiatives/tell" },
  { id: "release", question: "Did a release hurt reviews?",       href: "/signals/releases" },
  { id: "risk",    question: "Which customers are at risk?",      href: "/accounts" },
  { id: "changed", question: "What changed?",                     href: "/insights" },
  { id: "loop",    question: "How long until customers hear back?",    href: "/insights?v=loop" },
  { id: "trend",   question: "How much is coming in?",            href: "/insights" },
  { id: "areas",   question: "Which areas are busiest?",          href: "/insights?v=themes" },
  { id: "quiet",   question: "Which big customers went quiet?",   href: "/insights?v=revenue" },
] as const;

export type HomeCardId = (typeof HOME_CARDS)[number]["id"];

export const DEFAULT_HOME_CARDS: HomeCardId[] = ["needs", "build", "untold", "release", "risk"];

const IDS = new Set<string>(HOME_CARDS.map(c => c.id));
export const isHomeCard = (id: unknown): id is HomeCardId => typeof id === "string" && IDS.has(id);

export const homeCard = (id: HomeCardId) => HOME_CARDS.find(c => c.id === id)!;

/** The workspace's cards, known ids only, no repeats; the default when unset or empty. */
export function workspaceCards(saved: string[] | null | undefined): HomeCardId[] {
  const list = [...new Set((saved ?? []).filter(isHomeCard))];
  return list.length ? list : DEFAULT_HOME_CARDS;
}

/** What one person sees: the workspace's cards, then their pin unless it is already there. */
export function cardsFor(
  saved: string[] | null | undefined,
  pin: string | null | undefined,
  order?: string[] | null,
): { cards: HomeCardId[]; pinned: HomeCardId | null } {
  const team = workspaceCards(saved);
  const pinned = isHomeCard(pin) && !team.includes(pin) ? pin : null;
  const all = pinned ? [...team, pinned] : team;
  // The person's own order first (cards they dragged), then any card they
  // haven't placed yet, in the team order.
  const mine = (order ?? []).filter((id): id is HomeCardId => isHomeCard(id) && all.includes(id));
  const cards = [...new Set([...mine, ...all])];
  return { cards, pinned };
}

/** Full-width by default: the cards with long lists or a chart. */
export const DEFAULT_WIDE: HomeCardId[] = ["needs", "build", "trend"];

/**
 * Which cards span the full width for one person: their own choice when they
 * made one, else the admin's, else the default.
 */
export function wideFor(teamWide: string[] | null | undefined, mineWide: string[] | null | undefined): Set<HomeCardId> {
  const pick = mineWide ?? teamWide;
  return new Set(pick ? pick.filter(isHomeCard) : DEFAULT_WIDE);
}
