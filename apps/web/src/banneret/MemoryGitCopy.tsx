// Banneret Hub: the Git memory copy's row and dialogs, wired to this machine's Hub.
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  MEMORY_PHRASE_REFUSED,
  MEMORY_REMOTE_UNCONFIRMED,
  type MemoryGitKeyInput,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Redacted from "effect/Redacted";
import { useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { namedClipboardTarget, useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { gitCopyProblem, gitCopyState, repositoryName } from "./gitCopyView";
import {
  ConfirmPrivateRepoDialog,
  GitCopyRow,
  GitRecoveryPhraseDialog,
  UnlockGitCopyDialog,
} from "./MemoryRepoEncryption";

const readSetting = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-repo",
  tag: "memory.repoSetting",
});
const saveSetting = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:configure-memory-repo",
  tag: "memory.setRepo",
});
const copyKey = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-git-key",
  tag: "memory.gitCopyKey",
});
const syncCopy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:sync-memory",
  tag: "memory.sync",
});

type KeyAction = MemoryGitKeyInput extends infer I
  ? I extends { threadId: unknown }
    ? Omit<I, "threadId">
    : never
  : never;
/** The one dialog open. A recovery phrase lives only here, and goes when the dialog does. */
type Open =
  | { readonly kind: "private" }
  | {
      readonly kind: "phrase";
      readonly change: boolean;
      readonly phrase: string;
      readonly pendingId: string;
      readonly saved: boolean;
    }
  | { readonly kind: "unlock"; readonly phrase: string; readonly wrong: boolean };

const FAILED = "Git copy failed. Try again.";

/** The Hub's own reason for a refused call, such as an unconfirmed device, else the generic line. */
function refusal(result: Parameters<typeof squashAtomCommandFailure>[0]) {
  const error = squashAtomCommandFailure(result);
  return new Error(error instanceof Error && error.message ? error.message : FAILED);
}

export function MemoryGitCopy({ environmentId, threadId }: ScopedThreadRef) {
  const navigate = useNavigate();
  const { copyToClipboard } = useCopyToClipboard({
    target: namedClipboardTarget("recovery phrase"),
  });
  const [revision, setRevision] = useState(0);
  const [draftUrl, setUrl] = useState<string>();
  const [draftProjects, setProjects] = useState<boolean>();
  const [dialog, setDialog] = useState<Open>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  async function read() {
    const result = await runAtomCommand(appAtomRegistry, readSetting, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not read Git copy settings.");
    return result.value;
  }
  async function key(action: KeyAction) {
    const result = await runAtomCommand(appAtomRegistry, copyKey, {
      environmentId,
      input: { threadId, ...action } as MemoryGitKeyInput,
    });
    if (result._tag !== "Success") throw new Error("Could not read Git copy settings.");
    return result.value;
  }
  async function sync() {
    const result = await runAtomCommand(appAtomRegistry, syncCopy, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw refusal(result);
  }

  const loaded = useChatRead(async () => {
    const [setting, encryption] = await Promise.all([read(), key({ action: "read" })]);
    return { setting, encryption };
  }, [environmentId, threadId, revision].join(":"));
  const setting = loaded.value?.setting;
  const url = draftUrl ?? setting?.url ?? "";
  const projects = draftProjects ?? setting?.projects ?? false;
  const changed =
    setting !== undefined && (url.trim() !== setting.url || projects !== setting.projects);
  const row = loaded.value
    ? gitCopyState(loaded.value.setting.url, loaded.value.encryption)
    : "empty";
  const problem =
    failure ||
    loaded.error ||
    (!changed && loaded.value ? gitCopyProblem(row, loaded.value.encryption.status) : "");

  /** Holds the row while one step runs, then reads it again. */
  async function step(run: () => Promise<void>) {
    setBusy(true);
    setFailure("");
    try {
      await run();
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : FAILED);
    }
    setBusy(false);
    setRevision((previous) => previous + 1);
  }

  const save = (privateConfirmed: boolean) =>
    step(async () => {
      if (privateConfirmed) setDialog(undefined);
      const address = url.trim();
      const result = await runAtomCommand(appAtomRegistry, saveSetting, {
        environmentId,
        input: {
          threadId,
          url: address,
          projects,
          ...(privateConfirmed ? { privateConfirmed } : {}),
        },
      });
      if (result._tag !== "Success") throw refusal(result);
      if (result.value === MEMORY_REMOTE_UNCONFIRMED) return setDialog({ kind: "private" });
      // A refused change can keep the same address and leave project notes unchanged.
      const saved = await read();
      if (saved.url !== address || saved.projects !== projects) return setFailure(result.value);
      setUrl(undefined);
      setProjects(undefined);
      // At once, so the row says whether this repository is already encrypted.
      if (address) await sync();
    });

  const newPhrase = (change: boolean) =>
    step(async () => {
      const view = await key({ action: change ? "rotate" : "setup" });
      if (view.phrase && view.pendingId)
        setDialog({
          kind: "phrase",
          change,
          phrase: Redacted.value(view.phrase),
          pendingId: view.pendingId,
          saved: false,
        });
      else setFailure(view.error ?? FAILED);
    });

  const phrase = dialog?.kind === "phrase" ? dialog : undefined;
  const unlock = dialog?.kind === "unlock" ? dialog : undefined;

  return (
    <div className="min-w-0">
      <fieldset disabled={busy || !loaded.value} className="min-w-0">
        <GitCopyRow
          state={row}
          address={url}
          upToDate={loaded.value !== undefined && !problem}
          projectNotes={setting?.enterprise === true}
          includeProjects={projects}
          changed={changed}
          onDiscard={() => {
            setUrl(undefined);
            setProjects(undefined);
            setFailure("");
          }}
          onAddressChange={(value) => {
            setFailure("");
            setUrl(value);
          }}
          onIncludeProjectsChange={(value) => {
            setFailure("");
            setProjects(value);
          }}
          onSave={() => void save(false)}
          onEncrypt={() => void newPhrase(false)}
          onChangePhrase={() => void newPhrase(true)}
          onSync={() => void step(sync)}
          onRetry={() => void step(sync)}
          onUnlock={() => setDialog({ kind: "unlock", phrase: "", wrong: false })}
          onUpdate={() => void navigate({ to: "/settings/about" })}
        />
      </fieldset>
      {problem ? (
        <p role="status" className="px-3 pb-2.5 text-muted-foreground text-xs">
          {problem}
        </p>
      ) : null}
      <ConfirmPrivateRepoDialog
        open={dialog?.kind === "private"}
        repository={repositoryName(url)}
        onCancel={() => setDialog(undefined)}
        onConfirm={() => void save(true)}
      />
      <GitRecoveryPhraseDialog
        open={phrase !== undefined}
        change={phrase?.change ?? false}
        phrase={phrase?.phrase ?? ""}
        saved={phrase?.saved ?? false}
        onSavedChange={(saved) => phrase && setDialog({ ...phrase, saved })}
        onCopy={() => phrase && copyToClipboard(phrase.phrase, undefined)}
        onCancel={() => {
          if (!phrase) return;
          setDialog(undefined);
          void step(async () => {
            await key({ action: "cancel", pendingId: phrase.pendingId });
          });
        }}
        onConfirm={() => {
          if (!phrase) return;
          setDialog(undefined);
          void step(async () => {
            const view = await key({
              action: "confirm",
              pendingId: phrase.pendingId,
              acknowledged: true,
            });
            if (view.error) setFailure(view.error);
          });
        }}
      />
      <UnlockGitCopyDialog
        open={unlock !== undefined}
        phrase={unlock?.phrase ?? ""}
        wrong={unlock?.wrong ?? false}
        onPhraseChange={(next) => unlock && setDialog({ ...unlock, phrase: next, wrong: false })}
        onCancel={() => setDialog(undefined)}
        onUnlock={() => {
          const entered = unlock?.phrase.trim();
          if (!unlock || !entered) return;
          void step(async () => {
            // Hub phrases have no outer whitespace; a paste often adds some.
            const view = await key({ action: "unlock", phrase: Redacted.make(entered) });
            if (view.error === MEMORY_PHRASE_REFUSED) setDialog({ ...unlock, wrong: true });
            else {
              setDialog(undefined);
              if (view.error) setFailure(view.error);
            }
          });
        }}
      />
    </div>
  );
}
