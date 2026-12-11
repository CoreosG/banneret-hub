import { useSyncExternalStore } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import {
  answerArchivedProject,
  readArchivedProjectQuestion,
  subscribeArchivedProjectQuestion,
} from "./archivedProjectChoice";

/** "Bring back <project>?", with Start fresh beside it. Closing it does neither. */
export function ArchivedProjectDialog() {
  const question = useSyncExternalStore(
    subscribeArchivedProjectQuestion,
    readArchivedProjectQuestion,
    readArchivedProjectQuestion,
  );

  return (
    <AlertDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) answerArchivedProject(null);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Bring back {question?.title}?</AlertDialogTitle>
          <AlertDialogDescription>
            This project is archived. Bring it back with its threads, or start fresh with a new
            project and leave the old one archived.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
          <Button variant="outline" onClick={() => answerArchivedProject("fresh")}>
            Start fresh
          </Button>
          <AlertDialogAction onClick={() => answerArchivedProject("restore")}>
            Bring back
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
