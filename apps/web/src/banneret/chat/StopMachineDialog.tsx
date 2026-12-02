import type { ReactNode } from "react";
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
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogPopup finalFocus={finalFocus} bottomStickOnMobile={false}>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop all?</AlertDialogTitle>
          <AlertDialogDescription>
            Pause new work and interrupt every running turn on this machine?
          </AlertDialogDescription>
          {children}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" data-slot="dialog-action" />}>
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
