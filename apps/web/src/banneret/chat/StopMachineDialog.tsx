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

export function StopMachineDialog({
  open,
  onClose,
  stop,
  finalFocus,
  children,
}: {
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
          <AlertDialogDescription>
            Pause new work and interrupt every running turn on this machine?
          </AlertDialogDescription>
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
