import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type BanneretWorkspace,
  type EnvironmentId,
  withWorkspaceClaims,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { deleteWorkspace } from "./workspaces.logic";
import { saveWorkspaces, useWorkspacesStore } from "./workspacesStore";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });

const first = "path:a:/first";
const second = "path:a:/second";
const company: BanneretWorkspace = withWorkspaceClaims(
  {
    id: "ent-company",
    name: "Company",
    kind: "enterprise",
    relay: { origin: "https://relay.example", displayName: "Company" },
    projectKeys: [],
    updatedAt: "2026-12-12T09:34:31.924Z",
  },
  new Map([[first, false]]),
  "2026-12-12T09:34:31.924Z",
);
// Machine b left the company: its copy is a tombstone that released the first project.
const left: BanneretWorkspace = {
  ...withWorkspaceClaims(company, new Map([[first, true]]), "2026-12-12T09:35:43.924Z"),
  projectKeys: [],
  updatedAt: "2026-12-12T09:36:13.000Z",
  deleted: true,
};

const putsTo = () =>
  vi
    .mocked(runAtomCommand)
    .mock.calls.map(
      ([, , options]) =>
        options as { environmentId: string; input: { workspaces: BanneretWorkspace[] } },
    )
    .map(({ environmentId, input }) => [environmentId, input.workspaces.map((row) => row.id)]);

beforeEach(() => {
  vi.mocked(runAtomCommand).mockReset();
  vi.mocked(runAtomCommand).mockImplementation(
    async (_registry, _command, options) =>
      AsyncResult.success({
        workspaces: (options as { input: { workspaces: BanneretWorkspace[] } }).input.workspaces,
      }) as never,
  );
  useWorkspacesStore.setState({
    local: [],
    byEnvironment: {
      ["a" as EnvironmentId]: [company],
      ["b" as EnvironmentId]: [left],
    },
  });
});

it("adding a project to a company never brings it back on the machine that left", async () => {
  const added = withWorkspaceClaims(
    company,
    new Map([[second, false]]),
    "2026-12-12T09:37:04.746Z",
  );
  await saveWorkspaces([{ ...added, updatedAt: "2026-12-12T09:37:04.746Z" }]);
  expect(putsTo()).toEqual([["a", ["ent-company"]]]);
  expect(useWorkspacesStore.getState().byEnvironment["b" as EnvironmentId]).toEqual([left]);
});

it("removing a company still reaches every machine", async () => {
  await saveWorkspaces(deleteWorkspace(company, [company], "2026-12-12T09:40:00.000Z"));
  expect(putsTo()).toEqual([
    ["a", ["ent-company"]],
    ["b", ["ent-company"]],
  ]);
});
