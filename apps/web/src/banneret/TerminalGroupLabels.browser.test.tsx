import "~/index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { getTranslationsSnapshot, GTProvider } from "gt-react";
import { expect, it } from "vite-plus/test";

import { keepBrowserStorage } from "./test/browserStorage";
import { render } from "../../test/render";
import ThreadTerminalDrawer from "../components/ThreadTerminalDrawer";
import { initializeI18n } from "../i18n/initializeI18n";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";

const threadId = ThreadId.make("terminal-group-labels");
const threadRef = { environmentId: EnvironmentId.make("local"), threadId };

function drawer(split: boolean) {
  return (
    <AppAtomRegistryProvider>
      <ThreadTerminalDrawer
        threadRef={threadRef}
        threadId={threadId}
        cwd="/repo"
        height={240}
        terminalIds={["term-1", "term-2"]}
        activeTerminalId="term-1"
        terminalGroups={
          split
            ? [{ id: "group-1", terminalIds: ["term-1", "term-2"] }]
            : [
                { id: "group-1", terminalIds: ["term-1"] },
                { id: "group-2", terminalIds: ["term-2"] },
              ]
        }
        activeTerminalGroupId="group-1"
        onSplitTerminal={() => {}}
        onSplitTerminalVertical={() => {}}
        onNewTerminal={() => {}}
        onActiveTerminalChange={() => {}}
        onCloseTerminal={() => {}}
        onHeightChange={() => {}}
        onAddTerminalContext={() => {}}
        keybindings={[]}
      />
    </AppAtomRegistryProvider>
  );
}

it("shows terminal labels without a heading when there is one group", async () => {
  using _storage = keepBrowserStorage();
  await using screen = await render(drawer(true));
  await expect
    .element(screen.getByRole("button", { name: "Terminal 2", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Side by side/ }))
    .not.toBeInTheDocument();
});

it("calls a group with one terminal One terminal", async () => {
  using _storage = keepBrowserStorage();
  await using screen = await render(drawer(false));
  await expect.element(screen.getByRole("button", { name: /^One terminal/ }).first()).toBeVisible();
});

it("translates One terminal with the web catalog", async () => {
  using _storage = keepBrowserStorage();
  initializeI18n(() => {});
  const translations = await getTranslationsSnapshot("fr");
  await using screen = await render(
    <GTProvider locale="fr" translations={translations}>
      {drawer(false)}
    </GTProvider>,
  );
  await expect.element(screen.getByRole("button", { name: /^Un terminal/ }).first()).toBeVisible();
});
