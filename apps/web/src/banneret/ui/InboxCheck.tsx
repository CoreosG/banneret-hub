import { Button } from "../../components/ui/button";
import { QuietLine } from "./QuietLine";

/** Keep a machine that has not answered distinct from one with nothing to review. */
export function InboxCheck(props: {
  readonly machine: string;
  readonly subject: "worktrees" | "schedules";
  readonly retry?: (() => void) | undefined;
}) {
  const { machine, subject, retry } = props;
  return (
    <QuietLine
      className="break-words"
      fact={
        retry ? `Could not check ${subject} on ${machine}.` : `Checking ${subject} on ${machine}…`
      }
      action={
        retry && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Retry ${subject === "worktrees" ? "worktree" : "schedule"} check on ${machine}`}
            onClick={retry}
          >
            Retry
          </Button>
        )
      }
    />
  );
}
