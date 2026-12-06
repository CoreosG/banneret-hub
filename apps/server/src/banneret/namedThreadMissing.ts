// Banneret Hub: a write that names a thread the caller cannot reach ends here, with the same answer
// as a thread that does not exist. The scoped thread service answers null for both.
import { OrchestratorMcpFailure } from "@t3tools/contracts";

export const namedThreadMissing = new OrchestratorMcpFailure({
  code: "thread_not_found",
  message: "The thread was not found.",
});
