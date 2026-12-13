import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../../components/ui/dialog";
import { useState } from "react";
import { allBoardCards } from "@t3tools/contracts";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { trackerName } from "../task.logic";
import { chatErrorMessage, chatRpc } from "./client";

// Only the explicit submit writes to the tracker.
type State =
  | { kind: "idle" | "choosing" | "posting" }
  | { kind: "failed"; message: string }
  | { kind: "posted"; url: string; label: string };
export function PostToTracker({
  enterprise,
  id,
  linked,
  message,
}: {
  enterprise: EnterpriseFeed;
  id: string;
  linked: string | undefined;
  message: string;
}) {
  const [state, set] = useState<State>({ kind: "idle" });
  const [selected, select] = useState("");
  const trigger = (
    <button
      type="button"
      onClick={() => {
        select(linked ?? "");
        set({ kind: "choosing" });
      }}
    >
      Post to an issue
    </button>
  );
  if (state.kind === "idle") return trigger;
  if (state.kind === "posted")
    return state.url.startsWith("https://") && URL.canParse(state.url) ? (
      <a href={state.url} target="_blank" rel="noreferrer">
        Posted to {state.label}
      </a>
    ) : (
      <span role="status">Posted to {state.label}</span>
    );
  const tasks = allBoardCards(enterprise.feed.board?.value)
    .filter((card) => card.kind !== "draft")
    .map((card) => card.task);
  const task = tasks.find((t) => t.id === selected);
  const posting = state.kind === "posting";
  const close = () => {
    if (!posting) set({ kind: "idle" });
  };
  return (
    <>
      {trigger}
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogPopup showCloseButton={!posting} className="sm:max-w-lg">
          <form
            className="contents"
            onSubmit={async (e) => {
              e.preventDefault();
              if (posting || !task) return;
              set({ kind: "posting" });
              try {
                const result = await chatRpc.run(enterprise.target, {
                  kind: "promote",
                  id,
                  tracker: task.ref.tracker,
                  scope: task.ref.scope,
                  key: task.ref.key,
                  host: task.ref.host,
                  hubOrigin: location.origin,
                });
                set(
                  typeof result === "string"
                    ? {
                        kind: "posted",
                        url: task.ref.url,
                        label: task.ref.scope + "#" + task.ref.key,
                      }
                    : { kind: "failed", message: "Check the issue for your comment." },
                );
              } catch (error) {
                set({
                  kind: "failed",
                  message: chatErrorMessage(error),
                });
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>Post to an issue</DialogTitle>
              <DialogDescription>
                Anyone who can read the issue will see this message and a link back to this chat.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex min-w-0 flex-col gap-3 text-sm">
                <blockquote className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted p-3 wrap-anywhere">
                  {message}
                </blockquote>
                {tasks.length === 0 ? (
                  <p>No issues on the board.</p>
                ) : (
                  <label className="flex min-w-0 flex-col gap-1 font-medium">
                    Issue
                    <select
                      className="w-full min-w-0 rounded-md border bg-background p-2 font-normal"
                      required
                      value={task?.id ?? ""}
                      disabled={posting}
                      onChange={(e) => {
                        select(e.target.value);
                        set({ kind: "choosing" });
                      }}
                    >
                      <option value="">Choose an issue</option>
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {trackerName(t.ref.tracker)} · {t.ref.scope}#{t.ref.key} · {t.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {task && (
                  <p className="wrap-anywhere">
                    <strong>
                      {task.ref.scope}#{task.ref.key}
                    </strong>{" "}
                    · {task.title}
                  </p>
                )}
                {state.kind === "failed" && (
                  <p role="alert" className="text-destructive-foreground wrap-anywhere">
                    {state.message}
                  </p>
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={posting} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!task || posting}>
                {posting ? "Posting…" : "Post comment"}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
