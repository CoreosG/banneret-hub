import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { readFeature, useActiveWorkspaceId } from "./featuresStore";
import { Button } from "../components/ui/button";
import { memoryNoteCountLabel } from "./memoryCounts";
import { Switch } from "../components/ui/switch";
import { SettingsRow } from "../components/settings/settingsLayout";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { useEffect, useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { useQuietThreadShell } from "../state/entities";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";
import { currentWorkspaces } from "./workspacesStore";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { useRelayFeedStore, watchFeed } from "./relayFeedStore";
import { randomUUID } from "../lib/utils";
import { chatRpc, chatSecretNotice, conversations, useChatRead } from "./chat/client";
import { feedbackDraftUrl } from "./workflowFeedback.logic";

const review = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Workflow review",
  tag: "memory.workflow",
});
const needs = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Pending workflow reviews",
  tag: "memory.workflowNeeds",
});
export const isWorkflowPhrase = (prompt: string) =>
  /^review\s+my\s+workflow\s*[.!?]*$/i.test(prompt.trim());
export const WORKFLOW_RUN_ERROR = {
  title: "Could not run the workflow review.",
  description:
    "Check that Banneret memory is on for this machine in Settings and that this chat is your private main orchestrator.",
};
export const WORKFLOW_HINT = {
  title: "Workflow review runs in your main orchestrator chat",
  description: "Open that chat and choose Review my workflow, or use the command palette.",
};
/** Default runs locally. Company reviews also require Banneret to own memory. */
export function workflowReviewOffered(environmentId: EnvironmentId, workspaceId: string | null) {
  if (
    !readFeature(environmentId, workspaceId, "orchestrators") ||
    !readFeature(environmentId, workspaceId, "memory")
  )
    return false;
  if (workspaceId === null) return true;
  const relayOrigin = currentWorkspaces().find(
    (w) => w.id === workspaceId && w.kind === "enterprise",
  )?.relay?.origin;
  if (!relayOrigin) return false;
  const feed = useRelayFeedStore.getState().feeds[relayKey({ environmentId, relayOrigin })];
  return feed?.elsewhere?.memory === undefined;
}
type Action = "read" | "run" | "enable" | "disable" | "dismiss" | "setup" | "rule" | "propose";
const useWorkflowRevision = create<Record<string, number>>(() => ({}));
export async function workflowAction(ref: ScopedThreadRef, action: Action, created?: number) {
  const result = await runAtomCommand(appAtomRegistry, review, {
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, action, ...(created === undefined ? {} : { created }) },
  });
  if (result._tag !== "Success")
    throw new Error("Could not update workflow review. Check your main orchestrator chat.");
  if (action !== "read") {
    const key = JSON.stringify([ref.environmentId, ref.threadId]);
    useWorkflowRevision.setState((s) => ({
      [key]: (s[key] ?? 0) + 1,
      ...(action === "dismiss" && {
        [JSON.stringify([ref.environmentId])]: (s[JSON.stringify([ref.environmentId])] ?? 0) + 1,
      }),
    }));
  }
  return result.value;
}

type WorkflowReport = NonNullable<Awaited<ReturnType<typeof workflowAction>>["report"]>;
function CompanyDraft({ target, text }: { target: RelayTarget; text: string }) {
  const [channel, setChannel] = useState<string>();
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [status, setStatus] = useState("");
  const [key] = useState(randomUUID);
  async function click() {
    setState("busy");
    try {
      if (channel) {
        await chatRpc.run(target, { kind: "post", id: channel, text, key });
        setState("sent");
        setStatus("Sent to #feedback.");
        return;
      }
      const available = (await conversations(target)).find(
        (c) => c.kind === "channel" && c.name === "feedback" && c.me.can.post && !c.archived,
      );
      setChannel(available?.id);
      setStatus(available ? "" : "No writable #feedback channel here.");
    } catch (error) {
      setStatus(
        chatSecretNotice((error as { code?: string } | null)?.code) ??
          "Could not reach the feedback channel.",
      );
    }
    setState("idle");
  }
  return (
    <>
      <button disabled={state !== "idle"} onClick={() => void click()}>
        {channel
          ? "Send draft to #feedback on " + target.relayOrigin
          : "Find company feedback channel"}
      </button>
      {status && <span role="status">{status}</span>}
    </>
  );
}
export function WorkflowResult({
  report,
  act,
  target,
  openProposal,
  feedbackUrl,
}: {
  report: WorkflowReport;
  /** The company's `feedback.url`: absent keeps the default, empty hides the button. */
  feedbackUrl?: string | undefined;
  openProposal?: ((key: string) => void) | undefined;
  target?: RelayTarget | undefined;
  act: (action: "dismiss" | "setup" | "rule" | "propose") => void;
}) {
  const [copied, setCopied] = useState("");
  const draft = report.reviewing
    ? null
    : report.judgment
      ? report.judgment.draft
      : report.retries
        ? {
            title: "Explain agent retries",
            body: "An agent needed to retry work. Show what caused a retry and what changed before the next attempt.",
          }
        : report.failures
          ? {
              title: "Explain failed agent tools",
              body: "An agent tool failed. Show what caused the failure and how to recover.",
            }
          : report.contested
            ? {
                title: "Help diagnose contested reminders",
                body: "A rule reminder was contested. Show why the rule was selected and how to adjust it.",
              }
            : null;
  const issueUrl = draft && feedbackDraftUrl(feedbackUrl, draft);
  return (
    <article
      aria-label="Workflow review result"
      className="chat-content-lane grid gap-2 rounded border p-3"
    >
      <h3>Workflow review</h3>
      {report.reviewing && <p role="status">Reviewing your workflow in the main chat.</p>}
      {report.paused === "memoryScope" && (
        <p role="status">
          Review paused: this chat's Memory setting does not cover the notes it would name.
        </p>
      )}
      {report.judgment && <p>{report.judgment.summary}</p>}
      <strong>Your agents and setup</strong>
      {report.judgment?.setup && (
        <button onClick={() => act("setup")}>Propose setup change: {report.judgment.setup}</button>
      )}
      {report.judgment?.rule && (
        <button onClick={() => act("rule")}>Propose rule: {report.judgment.rule}</button>
      )}
      <p>{report.retries} agent retries.</p>
      <p>
        Memory notes · {memoryNoteCountLabel(report.proposed, "proposed")} ·{" "}
        {memoryNoteCountLabel(report.disputed, "disputed")} ·{" "}
        {memoryNoteCountLabel(report.stale, "stale")}
      </p>
      <p>
        {report.fired} reminders fired, {report.acknowledged} acknowledged, {report.contested}{" "}
        contested.
      </p>
      {!report.reviewing && !report.judgment && (report.retries > 0 || report.failures > 0) && (
        <button onClick={() => act("propose")}>
          Propose a rule to diagnose failures before retrying
        </button>
      )}
      <p>
        {report.failures} failed tools or commands. {report.approvals} approval requests.{" "}
        {report.corrections} repeated corrections.
      </p>
      {report.topRule && (
        <p>
          Most frequent reminder: {report.topRule} ({report.topCount} times).
        </p>
      )}
      {report.proposalKey && openProposal && (
        <button onClick={() => openProposal(report.proposalKey!)}>
          Review proposed note: {report.proposalKey}
        </button>
      )}
      <strong>The platform</strong>
      {draft ? (
        <>
          <h4>{draft.title}</h4>
          <p>{draft.body}</p>
          <button
            onClick={() =>
              void navigator.clipboard.writeText(draft.title + "\n\n" + draft.body).then(
                () => setCopied("Copied."),
                () => setCopied("Could not copy."),
              )
            }
          >
            Copy draft
          </button>
          {issueUrl && (
            <button onClick={() => window.open(issueUrl, "_blank", "noopener,noreferrer")}>
              {feedbackUrl ? "Open draft as an issue" : "Open draft as a public issue"}
            </button>
          )}
          {target && (
            <CompanyDraft
              key={JSON.stringify([target, report.created, draft])}
              target={target}
              text={draft.title + "\n\n" + draft.body}
            />
          )}
          {copied && <p role="status">{copied}</p>}
        </>
      ) : (
        !report.reviewing && <p>No platform suggestions.</p>
      )}
      {report.pending && <button onClick={() => act("dismiss")}>Mark reviewed</button>}
    </article>
  );
}
export function WorkflowReview({
  environmentId,
  threadId,
  revision = 0,
  settings = false,
  retryInbox,
  runInHeader = false,
  openProposal,
}: {
  revision?: number;
  settings?: boolean;
  runInHeader?: boolean;
  retryInbox?: () => void;
  openProposal?: (key: string) => void;
} & ScopedThreadRef) {
  const ref = { environmentId, threadId };
  const thread = useQuietThreadShell(ref);
  const version = useWorkflowRevision((s) => s[JSON.stringify([environmentId, threadId])] ?? 0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const state = useChatRead(
    () => workflowAction(ref, "read"),
    [
      environmentId,
      threadId,
      revision,
      version,
      thread?.latestRun?.runId,
      thread?.latestRun?.status,
    ].join(":"),
  );
  const relayOrigin = state.value?.relayOrigin;
  const feed = useRelayFeedStore((s) =>
    relayOrigin ? s.feeds[relayKey({ environmentId, relayOrigin })] : undefined,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's relay feed, which carries the company's feedback address
  useEffect(() => {
    if (relayOrigin) return watchFeed({ environmentId, relayOrigin });
  }, [environmentId, relayOrigin]);
  async function act(action: Action) {
    setBusy(true);
    try {
      await workflowAction(ref, action, state.value?.report?.created);
      setStatus(["propose", "rule", "setup"].includes(action) ? "Note proposed for review." : "");
    } catch {
      setStatus("Could not apply the action. Open the current report in your main chat.");
    }
    setBusy(false);
  }
  if (retryInbox) {
    if (state.error || state.missing)
      return (
        <WorkflowRetry retry={retryInbox} message="Could not load your pending workflow review." />
      );
    if (!state.value) return <p role="status">Loading workflow review…</p>;
    if (!state.value.report?.pending) return null;
  }
  if (!state.value) return state.error && !settings ? <p role="alert">{state.error}</p> : null;
  return (
    <fieldset disabled={busy} className="grid gap-1">
      {settings && (
        <SettingsRow
          title="Weekly workflow review"
          control={
            <Switch
              aria-label="Weekly workflow review"
              disabled={busy}
              checked={state.value.weekly}
              onCheckedChange={(checked) => void act(checked ? "enable" : "disable")}
            />
          }
        />
      )}
      {!runInHeader && (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => void act("run")}>
            Review my workflow
          </Button>
        </div>
      )}
      {state.value.report && (
        <WorkflowResult
          openProposal={openProposal}
          report={state.value.report}
          target={relayOrigin ? { environmentId, relayOrigin } : undefined}
          // Until a company's settings are read, it may have turned the public button off.
          feedbackUrl={relayOrigin && !feed?.sectionsKnown ? "" : feed?.feedbackUrl}
          act={act}
        />
      )}
      {status && <p role="status">{status}</p>}
    </fieldset>
  );
}
// The server returns only the designated main thread with an outstanding report.
// Leave the report itself in the inbox. Sidebar and Today need only this id.
export const workflowNeedsRpc = {
  async read(environmentId: EnvironmentId, workspaceId: string) {
    const result = await runAtomCommand(appAtomRegistry, needs, {
      environmentId,
      input: { workspaceId },
    });
    return result._tag === "Success" ? { threadId: result.value } : { failed: true };
  },
};
const pendingReview = Atom.family((key: string | null) => {
  const read = async () => {
    if (!key) return null;
    const [environmentId, workspaceId] = JSON.parse(key) as [EnvironmentId, string];
    return workflowNeedsRpc.read(environmentId, workspaceId);
  };
  const atom = Atom.make(Effect.promise(read)).pipe(Atom.setIdleTTL(0));
  return key === null ? atom : atom.pipe(Atom.withRefresh("5 minutes"), Atom.setIdleTTL(0));
});

export function usePendingWorkflow(enabled: boolean) {
  const environmentId = usePrimaryEnvironmentId();
  const workspaceId = useActiveWorkspaceId() ?? "personal";
  const revision = useWorkflowRevision((s) =>
    environmentId ? (s[JSON.stringify([environmentId])] ?? 0) : 0,
  );
  const key =
    enabled && environmentId ? JSON.stringify([environmentId, workspaceId, revision]) : null;
  const atom = pendingReview(key);
  const response = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const pending = AsyncResult.getOrElse(response, () => null);
  const threadId = pending?.threadId;
  return {
    ref: environmentId && threadId ? { environmentId, threadId } : null,
    checking: !!key && AsyncResult.isInitial(response),
    retry: pending?.failed || AsyncResult.isFailure(response) ? refresh : null,
  };
}

function WorkflowRetry({ retry, message }: { retry: () => void; message: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span role="status">{message}</span>
      <Button variant="outline" size="sm" onClick={retry} aria-label="Retry workflow review">
        Retry
      </Button>
    </div>
  );
}

export function WorkflowNeeds() {
  const { ref, checking, retry } = usePendingWorkflow(true);
  const [attempt, setAttempt] = useState(0);
  if (checking) return <p role="status">Checking workflow review…</p>;
  if (retry) return <WorkflowRetry retry={retry} message="Could not check your workflow review." />;
  return ref ? (
    <WorkflowReview
      retryInbox={() => setAttempt((n) => n + 1)}
      key={JSON.stringify([ref, attempt])}
      {...ref}
    />
  ) : null;
}
