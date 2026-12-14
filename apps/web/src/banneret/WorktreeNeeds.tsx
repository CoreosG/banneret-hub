// Banneret Hub: Needs you cards for idle worktrees that cleanup keeps because they hold unsaved
// work. Each connected machine answers for its own worktrees.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKTREES_WS_METHODS,
  type EnvironmentId,
  type KeptWorktree,
  type KeptWorktreeAction,
  type KeptWorktreeResult,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AsyncResult } from "effect/reactivity";

import { useEnvironmentQuery } from "../state/query";
import * as Cause from "effect/Cause";
import { FolderGit2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { namedClipboardTarget, useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { useActiveFeature, useActiveWorkspaceId } from "./featuresStore";
import { InboxCheck } from "./ui/InboxCheck";

const needsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:worktree-needs",
  tag: BANNERET_WORKTREES_WS_METHODS.needs,
});
const resolveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:worktree-resolve",
  tag: BANNERET_WORKTREES_WS_METHODS.resolve,
});

export const worktreeRpc = {
  /** Null when this machine cannot answer, such as an older server. */
  needs: async (
    environmentId: EnvironmentId,
    workspaceId: string,
  ): Promise<ReadonlyArray<KeptWorktree> | null> => {
    const reply = await runAtomCommand(appAtomRegistry, needsCommand, {
      environmentId,
      input: { workspaceId },
    });
    return reply._tag === "Success" ? reply.value : null;
  },
  resolve: async (
    environmentId: EnvironmentId,
    item: KeptWorktree,
    action: KeptWorktreeAction,
  ): Promise<KeptWorktreeResult> => {
    const reply = await runAtomCommand(appAtomRegistry, resolveCommand, {
      environmentId,
      input: { path: item.path, fingerprint: item.fingerprint, action },
    });
    if (reply._tag === "Success") return reply.value;
    const error = Cause.squash(reply.cause);
    throw new Error(error instanceof Error ? error.message : "The action failed.");
  },
};

type CardState =
  | { readonly step: "asking"; readonly problem?: string }
  | { readonly step: "confirmingDelete" }
  | { readonly step: "working"; readonly action: KeptWorktreeAction }
  | { readonly step: "done"; readonly message: string; readonly patch: string | null };

function doneMessage(action: KeptWorktreeAction, result: KeptWorktreeResult) {
  if (action === "keep") return "Kept. You will be asked again if it changes.";
  const branch =
    result.deletedBranch === null ? "" : ` Deleted the local branch ${result.deletedBranch}.`;
  const saved =
    result.archivePath === null
      ? " A remote holds all its commits, so there was nothing to save."
      : "";
  return `Removed the worktree.${branch}${saved}`;
}

function PatchReceipt({
  path,
  machine,
}: {
  readonly path: string;
  readonly machine: string | null;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("patch path"),
  });
  // The archive name records the base, if any. Match the suffix written by savePatch.
  const match = /-\d{8}T\d{9}Z(?:-on-([0-9a-f]{12}))?\.patch$/.exec(path);
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="min-w-0 break-words">
          {machine ? `Saved patch on ${machine}` : "Saved patch"}
        </strong>
        <Button size="sm" variant="outline" onClick={() => copyToClipboard(path, undefined)}>
          {isCopied ? "Copied" : "Copy patch path"}
        </Button>
      </div>
      <code className="min-w-0 select-all break-all rounded-md bg-muted px-2 py-1.5 text-xs">
        {path}
      </code>
      <p>
        {match === null ? (
          "Check which commit the patch starts from before applying it."
        ) : match[1] ? (
          <>
            To restore, start a clean branch at commit <code>{match[1]}</code> in the original
            repository.
          </>
        ) : (
          "To restore, start in a new empty Git repository."
        )}{" "}
        Run{" "}
        <code className="inline-block max-w-full break-words">git am --keep-cr --empty=keep</code>{" "}
        followed by the patch path in quotes.
      </p>
    </div>
  );
}

export function WorktreeNeedCard(props: {
  readonly item: KeptWorktree;
  readonly machine: string | null;
  readonly resolve: (action: KeptWorktreeAction) => Promise<KeptWorktreeResult>;
}) {
  const { item } = props;
  const [state, setState] = useState<CardState>({ step: "asking" });
  const act = async (action: KeptWorktreeAction) => {
    setState({ step: "working", action });
    try {
      const result = await props.resolve(action);
      setState({
        step: "done",
        message: doneMessage(action, result),
        patch: action === "keep" ? null : result.archivePath,
      });
    } catch (error) {
      setState({
        step: "asking",
        problem: error instanceof Error ? error.message : "The action failed.",
      });
    }
  };
  const busy = state.step === "working";
  const patch = state.step === "done" ? state.patch : null;
  // A confirmed delete keeps its question on screen while it runs, with both answers off.
  const confirming =
    state.step === "confirmingDelete" || (state.step === "working" && state.action === "delete");
  return (
    <section
      aria-label={`Worktree of ${item.threadTitle}`}
      className={cn(
        "my-2 grid min-w-0 gap-2 rounded-lg border bg-card p-3 text-sm",
        state.step !== "done" && "border-warning/40",
      )}
    >
      <header className="flex min-w-0 items-center gap-2">
        <FolderGit2Icon
          aria-hidden
          className={cn(
            "size-4 shrink-0",
            state.step === "done" ? "text-muted-foreground" : "text-warning",
          )}
        />
        <strong className="min-w-0 truncate">{item.threadTitle}</strong>
        <span className="ml-auto shrink-0 text-xs">
          {state.step === "done" ? "Done" : "Waiting for you"}
        </span>
      </header>
      {state.step !== "done" && (
        <p>
          {item.reason}. Idle for {item.idleDays} {item.idleDays === 1 ? "day" : "days"}, so cleanup
          asks before it touches this worktree.
        </p>
      )}
      {(!patch || item.branch) && (
        <p className="min-w-0 break-words text-xs text-muted-foreground">
          {patch ? item.branch : [props.machine, item.branch].filter(Boolean).join(" · ")}
        </p>
      )}
      {!patch && <code className="min-w-0 break-all text-xs">{item.path}</code>}
      {state.step === "done" ? (
        <>
          <p role="status" className="break-words">
            {state.message}
          </p>
          {state.patch && <PatchReceipt path={state.patch} machine={props.machine} />}
        </>
      ) : confirming ? (
        <>
          <p>
            Delete this worktree, and its branch if the branch was never pushed? Work that no remote
            holds is first saved as a patch. Ignored files are not saved.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void act("delete")}
            >
              Delete worktree
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setState({ step: "asking" })}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Archive patch saves the unsaved work as a patch, then removes the worktree. Ignored
            files are not saved.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void act("keep")}>
              Keep
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act("archive")}>
              Archive patch
            </Button>
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => setState({ step: "confirmingDelete" })}
            >
              Delete
            </Button>
          </div>
        </>
      )}
      {state.step === "asking" && state.problem !== undefined && (
        <p role="alert" className="break-words text-destructive">
          {state.problem}
        </p>
      )}
    </section>
  );
}

// Inspecting kept worktrees can run Git. Share one inspection per machine and
// workspace without polling each checkout for the lifetime of the sidebar.
const STALE_MS = 30_000;
const inspection = Atom.family((key: string) => {
  const [workspaceId, environmentId] = JSON.parse(key) as [string, EnvironmentId];
  return Atom.make((get) => {
    // The sidebar may be the only reader, especially when the previous count was zero.
    const check = () => {
      const last = Option.getOrNull(get.self<AsyncResult.AsyncResult<unknown>>());
      if (last?._tag === "Success" && !last.waiting && Date.now() - last.timestamp > STALE_MS) {
        get.refreshSelf();
      }
    };
    window.addEventListener("focus", check);
    get.addFinalizer(() => window.removeEventListener("focus", check));
    return Effect.promise(() => worktreeRpc.needs(environmentId, workspaceId).catch(() => null));
  }).pipe(Atom.setIdleTTL(0));
});

const inspections = Atom.family((key: string) => {
  const [workspaceId, ids] = JSON.parse(key) as [string, EnvironmentId[]];
  return Atom.make((get) =>
    ids.map((id) => get(inspection(JSON.stringify([workspaceId, id])))),
  ).pipe(Atom.setIdleTTL(0));
});

export function useWorktreeSummary(enabled: boolean) {
  const workspaceId = useActiveWorkspaceId() ?? "personal";
  const allowed = useActiveFeature("worktreeHousekeeping");
  const ids = useConnectedEnvironmentIds();
  const results = useAtomValue(
    inspections(JSON.stringify([workspaceId, enabled && allowed ? ids : []])),
  );
  const count = results.reduce(
    (sum, result) => sum + (AsyncResult.getOrElse(result, () => null)?.length ?? 0),
    0,
  );
  return {
    count,
    failed: results.some(
      (result) => !result.waiting && AsyncResult.getOrElse(result, () => null) === null,
    ),
    checking: results.some(
      (result) => result.waiting && AsyncResult.getOrElse(result, () => null) === null,
    ),
  };
}

function MachineWorktreeNeeds(props: {
  readonly workspaceId: string;
  readonly environmentId: EnvironmentId;
  readonly machine: string | null;
}) {
  const { environmentId, workspaceId } = props;
  const {
    data: items,
    dataUpdatedAt,
    refresh,
    isPending,
  } = useEnvironmentQuery(inspection(JSON.stringify([workspaceId, environmentId])));
  const [receipts, setReceipts] = useState<readonly KeptWorktree[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recheck an old sidebar reading when opening the inbox
  useEffect(() => {
    if (!isPending && dataUpdatedAt && Date.now() - dataUpdatedAt > STALE_MS) refresh();
  }, [dataUpdatedAt, isPending, refresh]);
  const machine = props.machine ?? "a connected machine";

  // Keep the confirmation (including the archive path) visible after the
  // shared count refreshes. A changed fingerprint requires a new decision.
  const cards = [
    ...(items ?? []),
    ...receipts.filter((receipt) => !items?.some((item) => item.path === receipt.path)),
  ];
  return (
    <>
      {items === null && (
        <InboxCheck machine={machine} subject="worktrees" retry={isPending ? undefined : refresh} />
      )}
      {cards.map((item) => (
        <WorktreeNeedCard
          key={JSON.stringify([item.path, item.fingerprint])}
          item={item}
          machine={props.machine}
          resolve={async (action) => {
            const result = await worktreeRpc
              .resolve(environmentId, item, action)
              .catch((error: unknown) => {
                refresh();
                throw error;
              });
            setReceipts((previous) => [
              ...previous.filter((entry) => entry.path !== item.path),
              item,
            ]);
            refresh();
            return result;
          }}
        />
      ))}
    </>
  );
}

export function LocalWorktreeNeeds() {
  return useActiveFeature("worktreeHousekeeping") ? <WorktreeNeedsContent /> : null;
}

function WorktreeNeedsContent() {
  const environmentIds = useConnectedEnvironmentIds();
  const identities = useEnvironmentIdentities();
  const workspaceId = useActiveWorkspaceId() ?? "personal";
  return environmentIds.map((environmentId) => (
    <MachineWorktreeNeeds
      key={JSON.stringify([environmentId, workspaceId])}
      workspaceId={workspaceId}
      environmentId={environmentId}
      machine={identities.find((entry) => entry.environmentId === environmentId)?.label ?? null}
    />
  ));
}
