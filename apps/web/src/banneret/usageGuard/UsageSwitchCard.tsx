// Banneret Hub: the usage guard's switch card in a workspace's orchestrator thread. It shows what a
// switch would move and waits for the person's OK (Approve switch / Don't switch), then reports what
// moved with Undo. The server verifies that only a person decides; this card only hides the buttons.
import { Link } from "@tanstack/react-router";
import type {
  EnvironmentId,
  UsageGuardAccountView,
  UsageGuardWorkspaceView,
  UsageSwitchPreview,
} from "@t3tools/contracts";
import { GaugeIcon, SlidersHorizontalIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { useThreadOwningWorkspace } from "./threadWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { previewSummary, shortLabel } from "./logic";
import { switchAction, useCanChangeUsageGuard, useUsageGuard } from "./store";

function Preview({ preview }: { preview: UsageSwitchPreview }) {
  return (
    <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2 text-xs">
      <div className="font-medium">
        {preview.target ? `Moves to ${preview.target.model}` : "No fallback can take the work"}
        {preview.target ? ` · ${previewSummary(preview)}` : ""}
      </div>
      {preview.projects.length > 0 && (
        <ul aria-label="Projects that move" className="list-disc pl-4">
          {preview.projects.map((project) => (
            <li key={project.projectId}>{project.title}</li>
          ))}
        </ul>
      )}
      {Boolean(preview.recipes?.length) && (
        <ul aria-label="Recipes that move" className="list-disc pl-4">
          {preview.recipes?.map((recipe) => (
            <li key={recipe.recipeId}>{recipe.title}</li>
          ))}
        </ul>
      )}
      {preview.chats.length > 0 && (
        <ul aria-label="Chats that move" className="list-disc pl-4">
          {preview.chats.map((chat) => (
            <li key={chat.threadId}>
              {chat.title}
              <span className="text-muted-foreground">
                {chat.when === "after_turn" ? " · after its current turn" : " · now"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {preview.staying.length > 0 && (
        <ul aria-label="Chats that stay" className="list-disc pl-4 text-muted-foreground">
          {preview.staying.map((chat) => (
            <li key={chat.threadId}>
              {chat.title} · stays
              {chat.reason === "orchestrator"
                ? " (the orchestrator option is off)"
                : " (chats are off)"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SwitchCard({
  environmentId,
  threadId,
  account,
  view,
}: {
  environmentId: EnvironmentId;
  /** The thread the card is in: the server refuses a decision from a thread outside the workspace. */
  threadId: string;
  account: UsageGuardAccountView;
  view: UsageGuardWorkspaceView;
}) {
  const canChange = useCanChangeUsageGuard(environmentId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const record = view.switch;
  if (!record) return null;
  const name = shortLabel(account);
  const percent = account.reading.kind === "percent" ? Math.round(account.reading.percent) : null;
  async function run(action: "approve" | "decline" | "undo") {
    setBusy(true);
    setProblem(undefined);
    const result = await switchAction(environmentId, {
      accountKey: account.accountKey,
      workspaceId: view.workspaceId,
      action,
      threadId,
      // An approval names the preview that was shown, so a changed one is refused.
      ...(action === "approve" && record?.preview ? { previewId: record.preview.id } : {}),
    });
    setBusy(false);
    if (!result.ok) setProblem(result.message);
  }
  const waiting = record.status === "awaiting";
  const done = record.status === "applied" || record.status === "undone";
  if (!waiting && !done && record.status !== "applying" && record.status !== "undoing") return null;
  return (
    <section
      aria-label={waiting ? "Usage guard switch" : "Usage guard switch report"}
      className="my-3 max-w-2xl space-y-2 rounded-xl border border-border bg-card p-3 text-sm"
    >
      <header className="flex items-center gap-2 font-medium">
        <GaugeIcon className="size-4" aria-hidden />
        <span>
          Usage guard ·{" "}
          {waiting ? "Switch reached" : record.status === "undone" ? "Undone" : "Switched"}
        </span>
        <span className="ml-auto text-xs font-normal text-muted-foreground">
          {waiting
            ? "Waiting for your OK"
            : record.status === "applying"
              ? "Switching…"
              : record.status === "undoing"
                ? "Undoing…"
                : record.status === "undone"
                  ? "Put back"
                  : "Done"}
        </span>
      </header>
      {waiting && (
        <p>
          {name}
          {percent === null ? "" : ` is at ${percent}%`} of its usage window. Move the work in this
          workspace to the first fallback that can take it?
        </p>
      )}
      {record.preview && <Preview preview={record.preview} />}
      {record.moved && (
        <p className="text-xs text-muted-foreground">
          Moved {record.moved.projects} {record.moved.projects === 1 ? "project" : "projects"}
          {record.moved.recipes
            ? `, ${record.moved.recipes} ${record.moved.recipes === 1 ? "recipe" : "recipes"}`
            : ""}
          {record.moved.chats > 0 ? `, ${record.moved.chats} chats` : ""}
          {record.moved.pendingChats > 0
            ? `. ${record.moved.pendingChats} switch after their current turn`
            : ""}
          {record.moved.skipped > 0
            ? `. ${record.moved.skipped} left alone because they changed`
            : ""}
          {record.moved.failed > 0 ? `. ${record.moved.failed} could not be moved or restored` : ""}
          .
        </p>
      )}
      {problem && (
        <p role="alert" className="text-xs text-destructive-foreground">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {waiting && canChange && (
          <>
            <Button
              size="sm"
              disabled={busy || !record.preview?.target}
              onClick={() => void run("approve")}
            >
              Approve switch
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("decline")}>
              Don't switch
            </Button>
          </>
        )}
        {record.status === "applied" && canChange && (
          <Button size="sm" disabled={busy} onClick={() => void run("undo")}>
            <Undo2Icon aria-hidden />
            Undo
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          render={<Link to="/settings/banneret" hash="usage-guard" />}
        >
          <SlidersHorizontalIcon aria-hidden />
          {waiting ? "Fallback list" : "Usage guard settings"}
        </Button>
      </div>
      {waiting && (
        <p className="text-xs text-muted-foreground">
          "Don't switch" stays declined for this usage window. Stop still applies at its own
          threshold. This card is for this workspace only.
        </p>
      )}
    </section>
  );
}

/** The switch cards of the workspace a thread belongs to, in its orchestrator threads only. */
export function UsageSwitchCards({ thread }: { thread: ScopedThreadRef }) {
  const prefix = relayKey({ environmentId: thread.environmentId, relayOrigin: "" });
  const orchestrator = useOrchestrators((state) =>
    Object.entries(state.byRelay).some(
      ([key, designations]) =>
        key.startsWith(prefix) &&
        (designations.main === thread.threadId ||
          Object.values(designations.projects).includes(thread.threadId)),
    ),
  );
  const status = useUsageGuard(orchestrator ? thread.environmentId : null);
  const workspaceId = useThreadOwningWorkspace(thread);
  return (
    <>
      {(workspaceId === null ? [] : (status?.accounts ?? [])).flatMap((account) => {
        const view = account.workspaces.find((entry) => entry.workspaceId === workspaceId);
        return view?.switch &&
          view.switch.status !== "unavailable" &&
          view.switch.status !== "declined" ? (
          <SwitchCard
            key={account.accountKey}
            environmentId={thread.environmentId}
            threadId={thread.threadId}
            account={account}
            view={view}
          />
        ) : (
          []
        );
      })}
    </>
  );
}
