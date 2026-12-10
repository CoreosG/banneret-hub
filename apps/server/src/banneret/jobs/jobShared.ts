// Banneret Hub: what every system's job backend shares.
import * as Schema from "effect/Schema";

export class JobError extends Schema.TaggedError<JobError>()("JobError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

/** Safe in a unit name, a task name and a path. */
export const JOB_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const alreadyRunning = (name: string) =>
  new JobError({
    reason: `A job named ${name} is already running. Stop it first: banneret job stop ${name}`,
  });

export const commandNotFound = (command: string) =>
  new JobError({
    reason: `The job was not started, because the command was not found: ${command}`,
  });

// `exited 7`, or `killed TERM` for a signal. Missing when the machine went down under the job.
export const describeExit = (recorded: string) => {
  const [how, status] = recorded.trim().split(" ");
  if (!status) return "exited (code unknown)";
  return how === "exited" ? `exited ${status}` : `exited (SIG${status})`;
};
