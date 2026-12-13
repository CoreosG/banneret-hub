import { useRef, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import "./StopMachineDialog.css";

export function stopQuestion(company: boolean) {
  return company
    ? "Pause automatic work on all your machines in this company and interrupt every running turn on this machine?"
    : "Pause automatic work and interrupt every running turn on this machine?";
}

export function StopMachineDialog({
  company,
  open,
  onClose,
  stop,
  finalFocus,
  children,
}: {
  company: boolean;
  children?: ReactNode;
  open: boolean;
  onClose: () => void;
  stop: (() => void) | undefined;
  finalFocus?: (() => HTMLElement | null) | undefined;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogPopup initialFocus={cancel} finalFocus={finalFocus} bottomStickOnMobile={false}>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop all?</AlertDialogTitle>
          <AlertDialogDescription>{stopQuestion(company)}</AlertDialogDescription>
          {children}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose
            ref={cancel}
            data-banneret-stop-cancel
            render={<Button variant="outline" />}
          >
            Cancel
          </AlertDialogClose>
          <Button
            variant="destructive"
            disabled={!stop}
            onClick={() => {
              onClose();
              stop?.();
            }}
          >
            Stop everything
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
