import type { TaskLeaseStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  chooseReason,
  emptyReleaseForm,
  releaseForOther,
  releaseFormProblem,
  releaseInput,
  releaseReasonLabel,
  releaseReasonOptions,
} from "./lease.logic";

const vendor = { id: "waiting_on_vendor", label: "Waiting on vendor", freeToContinueDefault: true };

describe("releasing another person's claim", () => {
  const status: TaskLeaseStatus = {
    availability: "available",
    viewer: null,
    lease: { holder: "robin", state: "held", since: null, claimants: ["robin"] },
    lastRelease: null,
    actions: {
      take: false,
      release: false,
      finish: false,
      withdraw: false,
      delegatedRelease: { claim: "claim-7", holderId: "user-2" },
    },
    busy: false,
  };

  it("is offered only when the server named the claim", () => {
    expect(releaseForOther(status)?.holder).toBe("robin");
    const { delegatedRelease: _, ...actions } = status.actions;
    expect(releaseForOther({ ...status, actions })).toBeNull();
  });

  it("sends back exactly that claim and holder, and nothing extra for one's own", () => {
    const form = { ...emptyReleaseForm, reason: "blocked" };
    expect(releaseInput(form, releaseForOther(status)!).delegatedRelease).toEqual({
      claim: "claim-7",
      holderId: "user-2",
    });
    expect(releaseInput(form)).not.toHaveProperty("delegatedRelease");
  });
});

describe("release reasons", () => {
  it("offers the company's reasons in its order, then Other", () => {
    expect(releaseReasonOptions([vendor]).map((option) => option.label)).toEqual([
      "Waiting on vendor",
      "Other",
    ]);
  });

  it("offers the shipped reasons when the relay lists none", () => {
    expect(releaseReasonOptions(undefined).map((option) => option.id)).toEqual([
      "done",
      "blocked",
      "handing_over",
      "out_of_usage",
      "wrong_approach",
      "duplicate",
      "deprioritised",
      "other",
    ]);
  });

  it("starts free to continue as the company's reason says", () => {
    expect(chooseReason(emptyReleaseForm, vendor).freeToContinue).toBe(true);
    const done = releaseReasonOptions(undefined)[0]!;
    expect(chooseReason({ ...emptyReleaseForm, freeToContinue: true }, done).freeToContinue).toBe(
      false,
    );
  });

  it("accepts waiting_on_vendor only when the company lists it", () => {
    const form = chooseReason(emptyReleaseForm, vendor);
    expect(releaseFormProblem(form, [vendor])).toBeNull();
    expect(releaseFormProblem(form, undefined)).toContain("is not a release reason here");
  });

  it("shows a label exactly as given, and an unlisted token in readable words", () => {
    expect(
      releaseReasonLabel("qa", [{ id: "qa", label: "QA rejected", freeToContinueDefault: false }]),
    ).toBe("QA rejected");
    expect(releaseReasonLabel("waiting_on_vendor", undefined)).toBe("Waiting on vendor");
    expect(releaseReasonLabel("other", [vendor])).toBe("Other");
  });
});
