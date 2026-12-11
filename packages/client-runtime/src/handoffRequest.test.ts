import {
  EnvironmentId,
  HANDOFF_NO_PROJECT,
  handoffNewProjectId,
  handoffNewProjectName,
  ProjectId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterHandoffProjects,
  handoffChoiceId,
  handoffLinkCandidates,
  handoffProjectCandidates,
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

describe("the projects a hand-off lists", () => {
  const project = (id: string) => ({
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/${id}`,
  });
  const noProject = { id: HANDOFF_NO_PROJECT, title: "No project" };
  const ids = (projects: ReadonlyArray<{ readonly id: string }>) => projects.map(({ id }) => id);

  // Moving Mac to PC and PC to Mac differ only in whether this client has seen the other side.
  it.each([
    ["never seen", []],
    ["already seen, its No project included", [project("app"), project("scratch-folder")]],
  ])("offers what the other machine listed when this client has %s", (_, known) => {
    expect(ids(handoffProjectCandidates([project("app"), noProject], known))).toEqual([
      "app",
      HANDOFF_NO_PROJECT,
    ]);
  });

  it("adds the other projects it knows to a list of repository matches", () => {
    expect(
      ids(handoffProjectCandidates([project("clone")], [project("clone"), project("other")])),
    ).toEqual(["clone", "other"]);
  });

  it("adds nothing to a list the other machine calls complete", () => {
    const known = [project("clone"), project("company")];
    expect(ids(handoffProjectCandidates([project("clone")], known, true))).toEqual(["clone"]);
    expect(handoffProjectCandidates([], known, true)).toEqual([]);
  });

  it.each([
    ["the other machine listed nothing", undefined, ["app", HANDOFF_NO_PROJECT]],
    ["it listed repository matches", [project("clone")], ["clone", "app", HANDOFF_NO_PROJECT]],
  ])(
    "offers No project once, however many folders of it there are, when %s",
    (_, listed, offered) => {
      const known = [
        { ...project("home"), title: "No project", isScratch: true as const },
        project("app"),
        { ...project("old-home"), title: "No project", legacyScratch: true as const },
      ];
      expect(ids(handoffProjectCandidates(listed, known))).toEqual(offered);
    },
  );

  it("filters by name or folder, and always keeps the new project", () => {
    const fresh = { id: handoffNewProjectId("app"), title: "app" };
    const listed = [project("billing"), project("Café"), noProject, fresh];
    const filtered = (query: string) =>
      ids(filterHandoffProjects(listed, query, (choice) => choice.title));
    expect(filtered("  ")).toEqual(ids(listed));
    expect(filtered("BILL")).toEqual(["billing", fresh.id]);
    expect(filtered("/cafe")).toEqual(["Café", fresh.id]);
    expect(filtered("no proj")).toEqual([HANDOFF_NO_PROJECT, fresh.id]);
  });

  it("sends a new project under the typed name, or else the offered one", () => {
    const offered = handoffNewProjectId("app");
    expect(handoffNewProjectName(handoffChoiceId(offered, " shop "))).toBe("shop");
    expect(handoffChoiceId(offered, "   ")).toBe(offered);
    expect(handoffChoiceId(offered, undefined)).toBe(offered);
    expect(handoffChoiceId(ProjectId.make("billing"), "shop")).toBe("billing");
  });

  it("falls back to the projects it knows when the other machine listed none", () => {
    expect(ids(handoffProjectCandidates(undefined, [project("app")]))).toEqual(["app"]);
  });
});
