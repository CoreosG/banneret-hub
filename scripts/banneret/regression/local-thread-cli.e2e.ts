import { expect } from "e2e";

import { environmentId, makeState, runPromise } from "../../scenarios/t3.ts";
import { HUB_HOME, test, WEB } from "./hub.ts";
import { addWorkspace, startThread } from "./support.ts";

test("the local CLI can find and message a company thread", WEB, async ({ app, t3 }) => {
  const project = await t3.project("Local CLI company project");
  const environment = await runPromise(environmentId(app.baseUrl ?? ""));
  const company = "ent-0123456789abdcfe";
  const restore = await addWorkspace({
    id: company,
    name: "Local CLI Company",
    kind: "enterprise",
    projectKeys: [`path:${environment}:${project}`],
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  try {
    const { cli } = makeState(HUB_HOME);
    const title = "CLI-started company thread";
    const { threadId } = await startThread({
      project,
      title,
      message: "Initial company message",
      provider: "devReplay",
      model: "multi-turn",
    });
    const list = async (workspace: ReadonlyArray<string>) =>
      JSON.parse(
        (await runPromise(cli(["thread", "list", "--project", project, "--json", ...workspace])))
          .stdout,
      );
    expect(await list([])).toEqual(expect.arrayContaining([expect.objectContaining({ threadId })]));
    expect(await list(["--workspace", company])).toEqual(
      expect.arrayContaining([expect.objectContaining({ threadId })]),
    );
    expect(await list(["--workspace", "personal"])).toEqual([]);

    const show = ["thread", "show", threadId, "--json"];
    expect(JSON.parse((await runPromise(cli(show))).stdout).thread.title).toBe(title);
    const message = "Follow-up sent by the local CLI";
    const send = ["thread", "send", threadId, message];
    for (const command of [show, send]) {
      const refused = await runPromise(cli([...command, "--workspace", "personal"], [1]));
      expect(refused.stderr).toContain("in another workspace");
    }
    await runPromise(cli([...send, "--wait", "--json"], [0, 2]));
    const shown = JSON.parse((await runPromise(cli([...show, "--workspace", company]))).stdout);
    expect(shown.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "user", text: message })]),
    );
  } finally {
    await restore();
  }
});
