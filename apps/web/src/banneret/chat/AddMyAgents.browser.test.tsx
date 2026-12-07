import "../../index.css";

import { expect, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";

import { render } from "../../../test/render";
import { expectInside, forEachViewport, windowRect } from "../test/viewports";
import { AddMyAgents } from "./AddMyAgents";
import { chatRpc } from "./client";

const target = {
  environmentId: EnvironmentId.make("local"),
  relayOrigin: "https://relay.example.test",
};
const agents = [
  {
    id: "review",
    login: "person-a/review",
    description: "Reviews release pull requests.",
    paused: false,
  },
  {
    id: "docs",
    login: "person-a/docs",
    description: "Checks links in the release notes.",
    paused: false,
  },
  {
    id: "release",
    login: "person-a/release",
    description: "Checks the release branch.",
    paused: true,
  },
  { id: "triage", login: "person-a/triage", paused: false },
  { id: "tests", login: "person-a/tests", paused: false },
];

forEachViewport(
  "Add my agents keeps selections across filters and excludes paused agents",
  async (at) => {
    using rpc = vi.spyOn(chatRpc, "run").mockResolvedValue(null);
    await using view = await render(
      <div className="mx-auto mt-8 w-full max-w-sm rounded-lg border p-4">
        <AddMyAgents target={target} channelId="releases" agents={agents} changed={() => {}} />
      </div>,
    );
    await view.getByText("Add my agents", { exact: true }).click();
    await expect.element(view.getByText("Reviews release pull requests.")).toBeVisible();
    await expect.element(view.getByText("Paused", { exact: true })).toBeVisible();
    await expect.element(view.getByRole("checkbox", { name: "person-a/release" })).toBeDisabled();

    await view.getByRole("checkbox", { name: "person-a/docs" }).click();
    const search = view.getByRole("searchbox", { name: "Find an agent" });
    await search.fill("RELEASE");
    await expect.element(view.getByText("1 selected outside the filter")).toBeVisible();
    await expect
      .element(view.getByRole("checkbox", { name: "person-a/docs" }))
      .not.toBeInTheDocument();
    await expect.element(view.getByRole("checkbox", { name: "person-a/release" })).toBeDisabled();
    expectInside(search.element(), windowRect(), "agent filter");
    await at.screenshot();
    await search.fill("no matching handle");
    await expect.element(view.getByText("No agents match.")).toBeVisible();
    await view.getByRole("button", { name: "Add 1 agent" }).click();
    await vi.waitFor(() =>
      expect(rpc).toHaveBeenCalledExactlyOnceWith(target, {
        kind: "addMember",
        id: "releases",
        member: "docs",
      }),
    );
  },
);
