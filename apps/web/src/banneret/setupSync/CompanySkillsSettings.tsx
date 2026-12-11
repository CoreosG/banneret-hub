// Banneret Hub: company skills on one machine, in Settings → Agent setup sync. Shown where the
// machine has joined a company that has the skills feature on, or already installs a company's
// skills. Anywhere else it renders nothing.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  ServedSkillsError,
  type ServedSkillsInput,
  type ServedSkillsView,
  servedSkillsMethod,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnrolmentView } from "../enrolmentStore";
import { useFeature } from "../featuresStore";
import { lineDiff } from "../lineDiff";
import { effectiveWorkspaceId } from "../workspaces.logic";
import { useWorkspaces } from "../workspacesStore";
import { useScopedWorkspaceChoice } from "../workspaceScope";
import {
  CompanySkillsOff,
  CompanySkillsOn,
  CompanySkillsPreview,
  InstalledCompanySkills,
  SkillDriftCard,
  SkillsDownloadRefused,
  TurnOffCompanySkillsDialog,
} from "./CompanySkills";
import {
  agentName,
  driftedFiles,
  installedSkills,
  installState,
  previewChanges,
  replacedPaths,
  shownVersion,
} from "./companySkills.logic";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:served-skills",
  tag: servedSkillsMethod,
});

type Reason = ServedSkillsError["reason"];
const isServedSkillsError = Schema.is(ServedSkillsError);

const PROBLEM: Record<Exclude<Reason, "rejected">, string> = {
  busy: "A turn is running on this computer. Try again when it ends.",
  refused:
    "This computer is marked reference only, or it already installs another company's skills.",
  unsupported: "No agent that takes skills is installed on this computer.",
  unavailable: "Your company doesn't offer skills for installing right now.",
  stale: "That file changed in the meantime. Look again.",
  failed: "Your company's server didn't answer.",
};

function Problem({ reason, onRetry }: { readonly reason: Reason; readonly onRetry?: () => void }) {
  if (reason === "rejected") return <SkillsDownloadRefused />;
  return (
    <Alert variant="error">
      <TriangleAlertIcon />
      <AlertTitle>Company skills</AlertTitle>
      <AlertDescription>{PROBLEM[reason]}</AlertDescription>
      {onRetry ? (
        <AlertAction>
          <Button size="xs" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}

async function call(environmentId: EnvironmentId, input: ServedSkillsInput) {
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input },
    { reportFailure: false, reportDefect: false },
  );
  if (result._tag === "Success") return { ok: true as const, view: result.value };
  const error = Cause.squash(result.cause);
  return {
    ok: false as const,
    reason: isServedSkillsError(error) ? error.reason : ("failed" as const),
  };
}

export function CompanySkillsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const permitted = useAtomValue(command.permissionAtom(environmentId));
  const workspaces = useWorkspaces();
  const activeId = effectiveWorkspaceId(useScopedWorkspaceChoice(), workspaces);
  const active = workspaces.find((workspace) => workspace.id === activeId);
  const enrolment = useEnrolmentView(environmentId, active?.relay?.origin);
  const featureOn = useFeature(environmentId, activeId, "skills");
  /** The active workspace's company, when this machine can take its skills. */
  const offering =
    enrolment?.state === "configured" && featureOn ? active?.relay?.origin : undefined;

  const [view, setView] = useState<ServedSkillsView | null>(null);
  const [loadFailure, setLoadFailure] = useState<Reason | null>(null);
  const [preview, setPreview] = useState<ServedSkillsView | null>(null);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<Reason | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const installing = Boolean(view?.relayOrigin);

  /** Takes the machine's answer, or why there is none. */
  function show(answer: Awaited<ReturnType<typeof call>>) {
    if (answer.ok) setView(answer.view);
    setLoadFailure(answer.ok ? null : answer.reason);
  }
  const status: ServedSkillsInput = { kind: "status", ...(offering && { relayOrigin: offering }) };
  const onAnswer = useEffectEvent(show);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the machine writes between turns, so an installing machine is read again while the page is open
  useEffect(() => {
    if (!permitted) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const answer = await call(environmentId, {
        kind: "status",
        ...(offering && { relayOrigin: offering }),
      });
      if (!live) return;
      onAnswer(answer);
      // Only an installing machine changes by itself; asking about an offer reaches the relay.
      if (installing) timer = setTimeout(() => void read(), 5000);
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [environmentId, offering, permitted, installing]);

  /** Runs one action; the machine's answer replaces what is shown. */
  async function act(input: ServedSkillsInput) {
    if (busy) return null;
    setBusy(true);
    setProblem(null);
    const answer = await call(environmentId, input);
    setBusy(false);
    return answer;
  }

  async function openPreview() {
    if (!offering) return;
    const answer = await act({ kind: "preview", relayOrigin: offering });
    if (!answer) return;
    if (!answer.ok) return setProblem(answer.reason);
    setPreview(answer.view);
    setStale(false);
  }

  async function turnOn() {
    if (!offering || !preview?.offeredSha) return;
    const answer = await act({
      kind: "enable",
      relayOrigin: offering,
      bundleSha: preview.offeredSha,
      replace: replacedPaths(preview),
    });
    if (!answer) return;
    if (!answer.ok) return answer.reason === "stale" ? setStale(true) : setProblem(answer.reason);
    setPreview(null);
    setView(answer.view);
  }

  async function change(input: ServedSkillsInput) {
    const answer = await act(input);
    if (!answer) return;
    if (!answer.ok) return setProblem(answer.reason);
    // Turned off, the machine is read again so the company's offer shows.
    setView(input.kind === "disable" ? null : answer.view);
  }

  if (!permitted) return null;
  if (!view)
    return loadFailure && offering ? (
      <Problem reason={loadFailure} onRetry={() => void call(environmentId, status).then(show)} />
    ) : null;
  if (!view.supported) return null;

  if (view.relayOrigin === null) {
    if (!offering || !active) return null;
    return (
      <>
        {problem ? <Problem reason={problem} /> : null}
        {preview ? (
          <CompanySkillsPreview
            company={active.name}
            changes={previewChanges(preview)}
            stale={stale}
            onCancel={() => setPreview(null)}
            onTurnOn={() => void turnOn()}
            onPreviewAgain={() => void openPreview()}
          />
        ) : (
          <CompanySkillsOff
            offered={view.offeredSha !== null}
            onPreview={() => void openPreview()}
          />
        )}
      </>
    );
  }

  const company =
    workspaces.find((workspace) => workspace.relay?.origin === view.relayOrigin)?.name ??
    "Your company";
  const state = installState(view);
  // Drift waits for a choice; a kept file shows its card again only while being compared.
  const cards = view.files.filter(
    (file) => file.status === "changed" && (!file.kept || file.skill === comparing),
  );
  return (
    <>
      {problem ? <Problem reason={problem} /> : null}
      {view.rejected ? <SkillsDownloadRefused /> : null}
      {cards.map((file) => (
        <SkillDriftCard
          key={file.path}
          skill={file.skill}
          agent={agentName[file.provider]}
          diff={lineDiff(file.local ?? "", file.served ?? "")}
          onTakeLatest={() => void change({ kind: "takeLatest", path: file.path })}
          onKeepMine={() => {
            setComparing(null);
            if (!file.kept) void change({ kind: "keepMine", path: file.path });
          }}
        />
      ))}
      <CompanySkillsOn
        company={company}
        state={state}
        version={shownVersion(view)}
        onTurnOff={() => setConfirmingOff(true)}
      />
      {driftedFiles(view).length > 0 ? null : (
        <InstalledCompanySkills skills={installedSkills(view)} onCompare={setComparing} />
      )}
      <TurnOffCompanySkillsDialog
        open={confirmingOff}
        onOpenChange={setConfirmingOff}
        onConfirm={() => {
          setConfirmingOff(false);
          void change({ kind: "disable" });
        }}
      />
    </>
  );
}
