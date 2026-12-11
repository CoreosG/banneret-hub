import { describe, expect, it } from "vite-plus/test";

import { handoffWaiting } from "./askEnding";

describe("handoffWaiting", () => {
  it("says why an offer a rule covers still waits when there is no orchestrator", () => {
    expect(handoffWaiting({ state: "offered", waitsForOrchestrator: true })?.text).toBe(
      "No orchestrator is set up, so this hand-off waits for you to accept it.",
    );
  });

  it("says nothing for any other offer, or once it has moved on", () => {
    expect(handoffWaiting({ state: "offered" })).toBeNull();
    expect(handoffWaiting({ state: "accepted", waitsForOrchestrator: true })).toBeNull();
  });
});
