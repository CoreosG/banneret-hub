// Banneret Hub: the question dialog behind Move to… and the orchestrator changes, and the router
// the toasts of those actions use to open a copied thread.
import { useNavigate } from "@tanstack/react-router";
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
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "../state/environments";
import { linkedMoveMachineNames, refreshDesignations } from "./threadMenu";
import {
  answerQuestion,
  closeQuestion,
  lendThreadNavigation,
  useQuestion,
} from "./threadMoveStore";

export function ThreadMoveHost() {
  const navigate = useNavigate();
  const connected = useConnectedEnvironmentIds();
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
    const unmount = connected.map((environmentId) => {
      void refreshDesignations(environmentId);
      return appAtomRegistry.mount(linkedMoveMachineNames(environmentId));
    });
    return () => {
      for (const close of unmount) close();
    };
  }, [connected]);
  return <QuestionDialog />;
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
