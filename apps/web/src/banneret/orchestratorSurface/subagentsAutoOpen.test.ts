import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { subagentsOfferRevisionFor } from "./subagentsAutoOpen";

const ref = { environmentId: EnvironmentId.make("desk"), threadId: ThreadId.make("orch") };
const store = () => useRightPanelStore.getState();
const surfaces = () =>
  selectThreadRightPanelState(store().byThreadKey, ref).surfaces.map((surface) => surface.id);
/** What useProactivePanels does when a thread's set of subagents changes. */
const delegate = (key: string, orchestrator: boolean) =>
  store().openProactive(
    ref,
    { kind: "subagents", key },
    subagentsOfferRevisionFor(orchestrator, store().getUserActionRevision(ref)),
  );

beforeEach(() => useRightPanelStore.setState(useRightPanelStore.getInitialState()));

describe("the Subagents tab on delegation", () => {
  it("opens by itself on an ordinary thread", () => {
    expect(delegate("thread:a", false)).toBe(true);
    expect(surfaces()).toEqual(["subagents"]);
  });

  it("stays closed on an orchestrator thread, however often it delegates", () => {
    expect(delegate("thread:a", true)).toBe(false);
    expect(delegate("thread:a,thread:b", true)).toBe(false);
    expect(surfaces()).toEqual([]);
  });

  it("does not open for agents already offered when the role is not known yet, as after a reload", () => {
    delegate("thread:a", true);
    expect(delegate("thread:a", false)).toBe(false);
    expect(surfaces()).toEqual([]);
  });

  it("still opens by hand on an orchestrator thread", () => {
    delegate("thread:a", true);
    store().open(ref, "subagents");
    expect(surfaces()).toEqual(["subagents"]);
  });
});
