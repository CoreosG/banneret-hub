import * as Effect from "effect/Effect";

import { MemoryCopies } from "~/banneret/MemoryCopies";
import {
  ConfirmPrivateRepoDialog,
  GitCopyRow,
  type GitCopyState,
  GitRecoveryPhraseDialog,
  UnlockGitCopyDialog,
} from "~/banneret/MemoryRepoEncryption";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { Route as MemoryRoute } from "~/routes/_chat.settings.memory";
import { answerRpc } from "../../test/fakeEnvironment";
import { byText, Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { MACHINE, THREADS } from "../world";

const ADDRESS = "https://git.example.com/me/notes.git";
const PHRASE = "EXAMPLE – NOT – A – REAL – PHRASE – ONLY";

const ROW: Record<string, GitCopyState> = {
  empty: "empty",
  askPrivate: "empty",
  plain: "plain",
  setup: "plain",
  setupReady: "plain",
  encrypted: "encrypted",
  changeKey: "encrypted",
  changeKeyReady: "encrypted",
  locked: "locked",
  unlock: "locked",
  setupAgain: "missing",
  altered: "altered",
  update: "newer",
};

/** Today's row, which the new one takes the place of. */
const gitRow = () =>
  byText("h4", "Private Git repository")?.parentElement?.parentElement?.parentElement;

function Layer({ state }: { readonly state: string }) {
  const row = ROW[state]!;
  const change = state.startsWith("changeKey");
  return (
    <>
      <Inject anchor={gitRow} place="replace">
        <GitCopyRow
          state={row}
          address={row === "empty" ? "" : ADDRESS}
          includeProjects={false}
          onAddressChange={noop}
          onIncludeProjectsChange={noop}
          onSave={noop}
          onEncrypt={noop}
          onSync={noop}
          onChangePhrase={noop}
          onUnlock={noop}
          onRetry={noop}
          onUpdate={noop}
        />
      </Inject>
      <ConfirmPrivateRepoDialog
        open={state === "askPrivate"}
        repository="git.example.com/me/notes"
        onCancel={noop}
        onConfirm={noop}
      />
      <GitRecoveryPhraseDialog
        open={state.startsWith("setup") && state !== "setupAgain" ? true : change}
        change={change}
        phrase={PHRASE}
        saved={state.endsWith("Ready")}
        onSavedChange={noop}
        onCopy={noop}
        onCancel={noop}
        onConfirm={noop}
      />
      <UnlockGitCopyDialog
        open={state === "unlock"}
        phrase="•••• – •••• – ••••"
        wrong
        onPhraseChange={noop}
        onCancel={noop}
        onUnlock={noop}
      />
    </>
  );
}

const scene: Scene = {
  path: () => "/settings/memory",
  setup: () => {
    answerRpc("memory.relayCopy", () => Effect.succeed({ state: "off", status: "" }));
    answerRpc("memory.repoSetting", () =>
      Effect.succeed({ url: "", projects: false, enterprise: false, status: "" }),
    );
    MemoryRoute.update({
      component: () => (
        <SettingsPageContainer>
          <MemoryCopies environmentId={MACHINE} threadId={THREADS.orchestrator.id} />
        </SettingsPageContainer>
      ),
    });
  },
  Layer,
};
export default scene;
