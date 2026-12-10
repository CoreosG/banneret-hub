import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { Argument, Command, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import { projectLocationFlags, resolveCliAuthConfig } from "../../cli/config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { type JobHome, listJobs, runJob, stopJob } from "./Jobs.ts";

type LocationFlags = Parameters<typeof resolveCliAuthConfig>[0];

const withHome = Effect.fn("banneret.jobs.cli")(
  function* <A, E extends { readonly message: string }, R>(
    flags: LocationFlags,
    run: (home: JobHome) => Effect.Effect<A, E, R>,
  ) {
    const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
      prepareDirectories: false,
      quietLogs: true,
    });
    return yield* run(config);
  },
  Effect.mapError(
    (cause) => new CliError.UserError({ userMessage: cause.message, cause: cause.message }),
  ),
  Effect.provide(ProcessRunner.layer),
);

const run = Command.make("run", {
  ...projectLocationFlags,
  name: Argument.String("name"),
  command: Argument.String("command").pipe(Argument.variadic()),
}).pipe(
  Command.withDescription(
    "Start a command that keeps running when the server restarts: banneret job run <name> -- <command…>",
  ),
  Command.withHandler((flags) =>
    withHome(flags, (home) =>
      runJob(home, flags.name, flags.command).pipe(
        Effect.flatMap(({ logPath }) => Console.log(`${flags.name}\nLog: ${logPath}`)),
      ),
    ),
  ),
);

const list = Command.make("list", projectLocationFlags).pipe(
  Command.withDescription("List this home's jobs."),
  Command.withHandler((flags) =>
    withHome(flags, (home) =>
      Effect.gen(function* () {
        const jobs = yield* listJobs(home);
        if (jobs.length === 0) return yield* Console.log("No jobs.");
        for (const job of jobs) {
          yield* Console.log(
            [job.name, job.state, `started ${job.startedAt}`, job.logPath].join(" · "),
          );
        }
      }),
    ),
  ),
);

const stop = Command.make("stop", { ...projectLocationFlags, name: Argument.String("name") }).pipe(
  Command.withDescription("Stop a running job, or remove an exited one. Its log is kept."),
  Command.withHandler((flags) =>
    withHome(flags, (home) =>
      stopJob(home, flags.name).pipe(
        Effect.flatMap((outcome) =>
          Console.log(`${outcome === "stopped" ? "Stopped" : "Removed"} ${flags.name}.`),
        ),
      ),
    ),
  ),
);

export const jobCommand = Command.make("job").pipe(
  Command.withDescription("Run commands that outlive a restart of the server."),
  Command.withSubcommands([run, list, stop]),
);
