import { describe, it, expect, vi } from "vitest";

// The checklist module also renders the server component; keep the unit test
// off the session/DB-backed clear action.
vi.mock("@/app/(app)/settings/sample-actions", () => ({ clearSampleData: vi.fn() }));
vi.mock("@/app/(app)/home/actions", () => ({ skipSetup: vi.fn() }));

import { setupSteps, type SetupFacts } from "@/components/SetupChecklist";

const fresh: SetupFacts = {
  widgetInstalled: false,
  productUrl: false,
  teammates: 1,
  cloud: false,
  emailProvider: null,
  guideDone: false,
  assistant: false,
  roadmapPublished: false,
};

const step = (f: SetupFacts, title: string) => setupSteps(f).find(s => s.title === title)!;

describe("setupSteps", () => {
  it("lists the journey in order, each step linking to where it's done", () => {
    expect(setupSteps(fresh).map(s => [s.title, s.href, s.done])).toEqual([
      ["Choose how to use Crumb", "/start", false],
      ["Install the widget", "/settings/install", false],
      ["Set your Product URL", "/settings/branding", false],
      ["Invite your team", "/settings/team?invite=1", false],
      ["Wire email delivery", "/settings#email-delivery", false],
      ["Publish your roadmap", "/initiatives", false],
    ]);
  });

  it("needs one way in, and puts the other last as optional", () => {
    const optional = (f: Partial<SetupFacts>) => setupSteps({ ...fresh, ...f }).filter(s => s.optional).map(s => s.title);
    // Nobody has to add an assistant: until a way is taken, both are open.
    expect(optional({})).toEqual([]);
    expect(optional({ assistant: true })).toEqual(["Connect your tools"]);
    expect(optional({ assistant: true, guideDone: true })).toEqual(["Connect your tools"]);
    // A team that connected its tools isn't sent back to add an assistant.
    expect(optional({ guideDone: true })).toEqual(["Add Crumb to your AI assistant"]);
    expect(setupSteps({ ...fresh, guideDone: true })[0]).toMatchObject({ title: "Set up in Crumb", done: true });
  });

  it("marks each step done from its fact", () => {
    const done = setupSteps({
      ...fresh,
      widgetInstalled: true,
      productUrl: true,
      teammates: 3,
      emailProvider: { name: "smtp", from: "loops@acme.test" },
      guideDone: true,
      assistant: true,
      roadmapPublished: true,
    });
    expect(done.every(s => s.done)).toBe(true);
    expect(step({ ...fresh, teammates: 3 }, "Invite your team").detail).toBe("3 teammates.");
  });

  it("leaves the email step out on Cloud, where Crumb runs email", () => {
    expect(setupSteps({ ...fresh, cloud: true }).map(s => s.title)).not.toContain("Wire email delivery");
  });

  it("counts email as done only when a provider is set up, and names it", () => {
    // The Email delivery card on the same page reads the same fact.
    const smtp = step({ ...fresh, emailProvider: { name: "smtp", from: "loops@acme.test" } }, "Wire email delivery");
    expect(smtp.done).toBe(true);
    expect(smtp.detail).toContain("smtp (loops@acme.test)");
    expect(step(fresh, "Wire email delivery").done).toBe(false);
  });

  it("explains the Product URL in terms of customer emails", () => {
    expect(step(fresh, "Set your Product URL").detail).toMatch(/email/i);
  });

  it("never uses an em-dash in step copy", () => {
    const all = [fresh, { ...fresh, widgetInstalled: true, productUrl: true, teammates: 2, cloud: true, guideDone: true, roadmapPublished: true }];
    for (const f of all) {
      for (const s of setupSteps(f)) expect(`${s.title} ${s.detail}`).not.toContain("—");
    }
  });
});
