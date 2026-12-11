import { describe, expect, it } from "vite-plus/test";

import { handoffWaiting } from "./askEnding";

describe("handoffWaiting", () => {
  it("says why an offer a rule covers still waits when there is no orchestrator", () => {
    expect(handoffWaiting({ state: "offered", waitsForOrchestrator: true })?.text).toBe(
      "No orchestrator is set up, so this hand-off waits for you to accept it.",
    );
  });

  it("says an accepted hand-off waits to be taken, not to be accepted", () => {
    const accepted = {
      state: "accepted",
      step: "waiting_take",
      waitsForOrchestrator: true,
    } as const;
    expect(handoffWaiting(accepted)?.text).toBe(
      "No orchestrator is set up, so this hand-off waits. Your Hub takes the task once you set one up.",
    );
  });

  it("says nothing for any other hand-off, or once it has moved on", () => {
    expect(handoffWaiting({ state: "offered" })).toBeNull();
    expect(handoffWaiting({ state: "closed", waitsForOrchestrator: true })).toBeNull();
  });
});
