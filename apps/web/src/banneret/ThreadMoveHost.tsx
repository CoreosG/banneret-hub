// Banneret Hub: the Move to… picker and its shortcut, the question dialog behind the orchestrator
// changes, and the router the toasts of those actions use to open a copied thread.
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { registerCommands } from "../shortcuts/dispatcher";
import { useConnectedEnvironmentIds } from "../state/environments";
import { resolveThreadRouteRef } from "../threadRoutes";
import { refreshDesignations } from "./threadMenu";
import { ThreadMovePicker } from "./ThreadMovePicker";
import { KeepProjectOffersRead } from "./ThreadProjectOffers";
import {
  answerQuestion,
  closeQuestion,
  lendThreadNavigation,
  moveSource,
  openMovePicker,
  useQuestion,
} from "./threadMoveStore";

export function ThreadMoveHost() {
  const navigate = useNavigate();
  const connected = useConnectedEnvironmentIds();
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lends the router to toasts raised from stores
  useEffect(() => {
    lendThreadNavigation(
      (ref) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: ref.environmentId, threadId: ref.threadId },
        }),
    );
    return () => lendThreadNavigation(null);
  }, [navigate]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the command palette builds its menu from the designations this window has read
  useEffect(() => {
    for (const environmentId of connected) void refreshDesignations(environmentId);
  }, [connected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the shortcut with the app's key dispatcher
  useEffect(
    () =>
      registerCommands({
        "thread.move": () => {
          const active = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
          if (!active || !moveSource(active)) return false;
          void openMovePicker(active);
        },
      }),
    [router],
  );
  return (
    <>
      <QuestionDialog />
      <ThreadMovePicker />
      <KeepProjectOffersRead environmentIds={connected} />
    </>
  );
}

export function QuestionDialog() {
  const { question, busy } = useQuestion();
  return (
    <AlertDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) closeQuestion();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{question?.title}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line">
            {question?.lines.join("\n")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
            Cancel
          </AlertDialogClose>
          {question?.buttons.map((button) => (
            <Button
              key={button.label}
              variant={button.primary ? "default" : "outline"}
              disabled={busy}
              onClick={() => void answerQuestion(button)}
            >
              {button.label}
            </Button>
          ))}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
