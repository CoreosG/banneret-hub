import { describe, expect, it } from "@effect/vitest";

import { isRefusal, refusalNotice } from "./Designations.ts";
import { RelayCallError } from "./RelayClient.ts";

const answer = (status: number, code: string, retryable: boolean) =>
  new RelayCallError({ status, code, message: "Not for you.", retryable });

describe("isRefusal", () => {
  it("is a full list, or any other final no from the relay", () => {
    expect(isRefusal(answer(409, "capacity", false))).toBe(true);
    // A full list stays full, even from a relay that marks it worth retrying.
    expect(isRefusal(answer(409, "capacity", true))).toBe(true);
    expect(isRefusal(answer(403, "forbidden", false))).toBe(true);
  });

  it("is not a failure that another try or a new sign-in may clear", () => {
    expect(isRefusal(answer(503, "unavailable", true))).toBe(false);
    expect(isRefusal(answer(500, "internal", false))).toBe(false);
    expect(isRefusal(answer(429, "capacity", true))).toBe(false);
    expect(isRefusal(answer(412, "revision_mismatch", false))).toBe(false);
    expect(isRefusal(answer(401, "token_revoked", false))).toBe(false);
    expect(isRefusal(answer(0, "redirect", false))).toBe(false);
  });

  it("says why in plain words", () => {
    expect(refusalNotice(answer(409, "capacity", false))).toBe(
      "The relay refused this: you have too many orchestrator records.",
    );
    expect(refusalNotice(answer(403, "forbidden", false))).toBe(
      "The relay refused this: Not for you.",
    );
  });
});
