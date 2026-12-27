import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The thread's Engineering tile on a plan without tracker tickets (a Cloud
// downgrade keeps trackers connected; Free can't connect one): it says the
// plan is why, instead of offering Create or pointing at Settings to connect.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/confirm", () => ({ useConfirm: () => async () => false }));
vi.mock("@/components/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/toast")>()),
  useToast: () => ({ show: () => {} }),
}));
vi.mock("@/app/(app)/thread/[shortId]/actions", () => ({
  externalStatusSetup: async () => ({ setUp: true, cloud: true }),
  unlinkExternalTicket: async () => ({ ok: true }),
  linkExistingTicket: async () => ({ ok: false, error: "failed" }),
  createExternalTicket: async () => ({ ok: false, error: "failed" }),
  listProviderTargets: async () => ({ ok: false, error: "failed" }),
  suggestExternalTicket: async () => ({ ok: false, error: "failed" }),
}));

import { ExternalTicketTile, type ExternalTicketTileProps, type TicketView } from "@/app/(app)/thread/[shortId]/ExternalTicketTile";

const AT = "2026-10-01T00:00:00.000Z";

// The unit config compiles JSX to React.createElement without importing React.
function tile(workspace: Partial<ExternalTicketTileProps["workspace"]>, tickets: TicketView[] = []): string {
  vi.stubGlobal("React", React);
  return renderToStaticMarkup(React.createElement(ExternalTicketTile, {
    itemShortId: "FB-1", itemTitle: "Export", itemBody: "", aiAvailable: false, isAdmin: true,
    workspace: { linearInstalledAt: null, jiraInstalledAt: null, githubInstalledAt: null, integrationsAllowed: true, ...workspace },
    item: { externalProvider: null, externalTicketId: null, externalTicketUrl: null, externalStatus: null, externalSyncedAt: null, tickets },
  }));
}

describe("Engineering tile", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers Connect, then Create, while the plan includes tickets", () => {
    expect(tile({})).toContain("Connect Linear, Jira, GitHub, Azure DevOps or ServiceNow");
    expect(tile({ linearInstalledAt: AT })).toContain("Create Linear ticket");
  });

  it("says the plan leaves them out, connected or not", () => {
    const free = tile({ integrationsAllowed: false });
    expect(free).toContain("include creating tickets.");
    expect(free).not.toContain("Connect Linear");
    expect(free).toContain('href="/settings/billing"');

    const downgraded = tile({ integrationsAllowed: false, linearInstalledAt: AT });
    expect(downgraded).toContain("include creating Linear tickets.");
    expect(downgraded).not.toContain("Create Linear ticket");
    expect(tile({ integrationsAllowed: false, linearInstalledAt: AT, githubInstalledAt: AT })).toContain("include creating tickets.");
  });

  it("lists every linked ticket with its project and release, and counts the done ones", () => {
    const t = (key: string, done: boolean, extra: Partial<TicketView> = {}): TicketView => ({
      id: key, provider: "linear", key, url: `https://linear.app/acme/issue/${key}`, status: done ? "Done" : "In Progress",
      done, project: null, release: null, syncedAt: null, ...extra,
    });
    const html = tile({ linearInstalledAt: AT }, [
      t("ENG-1", true, { project: "Exports", release: "Cycle 12" }),
      t("ENG-2", false),
      t("ENG-3", false),
    ]);
    expect(html).toContain("1 of 3 done");
    expect(html).toContain("ENG-1");
    expect(html).toContain("ENG-3");
    expect(html).toContain("Exports · Release: Cycle 12");
    expect(html).toContain('aria-label="Unlink ENG-2"');
    expect(html).toContain("New ticket");
    expect(html).toContain("Link existing");
    // One ticket shows its own status in the header, no count.
    const one = tile({ linearInstalledAt: AT }, [t("ENG-9", false)]);
    expect(one).not.toContain("of 1 done");
    expect(one).toContain("In Progress");
  });
});
