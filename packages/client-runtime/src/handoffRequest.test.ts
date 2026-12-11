import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  handoffLinkCandidates,
  handoffRequestTarget,
  uniqueHandoffOptions,
} from "./handoffRequest.ts";

const option = (id: string, label: string, reason: string | null = null) => ({
  environmentId: EnvironmentId.make(id),
  label,
  reason,
});

describe("the machines a hand-off lists", () => {
  it("starts on the machine the agent named when it can take the thread", () => {
    const options = [option("mac", "Mac"), option("box", "Box")];
    expect(handoffRequestTarget(options, EnvironmentId.make("mac"))?.label).toBe("Mac");
  });

  it("hides an old link beside the one that works", () => {
    expect(
      uniqueHandoffOptions([
        option("mac-old", "Mac", "The link expired."),
        option("mac", "Mac"),
        option("box", "Box", "Not answering right now."),
      ]).map((entry) => entry.environmentId),
    ).toEqual(["mac", "box"]);
  });

  it("lists a name once when none of its links work", () => {
    expect(
      uniqueHandoffOptions([
        option("mac-old", "Mac", "The link expired."),
        option("mac", "Mac", "Not answering right now."),
      ]),
    ).toHaveLength(1);
  });

  it("offers no machine that is not linked", () => {
    expect(
      handoffLinkCandidates([
        {
          environmentId: EnvironmentId.make("wsl"),
          label: "WSL",
          linked: false,
          connected: true,
          urls: ["http://wsl.example.test"],
        } as never,
      ]),
    ).toEqual([]);
  });
});
