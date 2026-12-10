import { describe, expect, it } from "@effect/vitest";
import type { SandboxReceipt } from "@t3tools/contracts";
import templatePack from "../../../../../docs/banneret/template-pack/workflow.json" with { type: "json" };
import {
  readWorkflow,
  SANDBOX_PROCEDURE_STEPS,
  sandboxHandoffOf,
} from "../relay/WorkflowDocument.ts";
import { bookingNotice } from "./SandboxHandoff.ts";
import { taskPrompts, taskPromptText } from "./startTask.ts";

const endsAt = "2026-12-10T12:00:00Z";
const booking = (state: string) =>
  ({ state, control: "inside", endsAt }) as typeof SandboxReceipt.Type;
const minutesLeft = (minutes: number) => Date.parse(endsAt) - minutes * 60_000;
const handoff = (workflow: unknown) => sandboxHandoffOf(readWorkflow({ workflow }));
const pack = handoff(templatePack);

describe("sandbox booking notices", () => {
  it("the default template pack has a sentence for every step and warns 2 minutes ahead", () => {
    expect(Object.keys(pack.procedure)).toEqual([...SANDBOX_PROCEDURE_STEPS]);
    expect(pack.expiryNoticeSeconds).toBe(120);
  });

  it("warns as long before the end as the company set", () => {
    const at = (minutes: number, expiryNoticeSeconds: number) =>
      bookingNotice(
        booking("running"),
        minutesLeft(minutes),
        false,
        handoff({ sandboxHandoff: { expiryNoticeSeconds } }),
      )?.key;
    expect(at(11, 600)).toBe("running");
    expect(at(10, 600)).toBe("expiring-" + endsAt);
    expect(at(0, 0)).toBe("running");
  });

  it("reports each state with no sentence and no warning when there is no template", () => {
    const none = handoff({});
    for (const [state, key] of [
      ["starting", "starting"],
      ["running", "running"],
      ["ended", "closed"],
    ] as const)
      expect(bookingNotice(booking(state), minutesLeft(0), false, none)).toEqual({
        key,
        text: undefined,
      });
    for (const prompt of taskPrompts) {
      const text = taskPromptText(prompt.text, true, none.procedure.task);
      expect(text).not.toContain("sandbox procedure");
      expect(text).not.toContain("banneret_sandbox_request");
    }
  });

  it("uses the company's sentences and drops unusable values", () => {
    const own = handoff({
      sandboxHandoff: {
        expiryNoticeSeconds: -1,
        procedure: { closed: "Tell the desk.", task: "Book at the desk.", starting: 3 },
      },
    });
    expect(own).toEqual({
      expiryNoticeSeconds: 0,
      procedure: { closed: "Tell the desk.", task: "Book at the desk." },
    });
    expect(bookingNotice(booking("ended"), 0, false, own)?.text).toBe("Tell the desk.");
    expect(taskPromptText(taskPrompts[0]!.text, false, own.procedure.task)).toContain(
      "Book at the desk.",
    );
  });
});
