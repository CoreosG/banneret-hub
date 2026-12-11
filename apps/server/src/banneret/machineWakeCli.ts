// Banneret Hub: `t3 environment wake` sets the command that wakes a linked machine. Setting it takes a
// terminal on the machine that holds the link, since the app will run it there.
import { EnvironmentId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import { authLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { readWakeCommands, setWakeCommand } from "./MachineWake.ts";

export const environmentWakeCommand = Command.make("wake", {
  ...authLocationFlags,
  environmentId: Argument.String("environment-id").pipe(
    Argument.withDescription("The linked environment's id, from `t3 environment list`."),
    Argument.withSchema(Schema.String.pipe(Schema.decodeTo(Schema.toType(EnvironmentId)))),
  ),
  command: Flag.String("command").pipe(
    Flag.withDescription("The shell command that wakes it, run on this machine."),
    Flag.optional,
  ),
  clear: Flag.Boolean("clear").pipe(
    Flag.withDescription("Remove its wake command."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Set, show or remove the command that wakes a linked environment's machine.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
      const command = Option.map(flags.command, (value) => value.trim());
      if (Option.isSome(command) && (flags.clear || command.value === "")) {
        return yield* new CliError.UserError({
          cause: null,
          userMessage: "Pass --command with a command, or --clear, not both.",
        });
      }
      yield* Effect.gen(function* () {
        if (flags.clear) {
          yield* setWakeCommand(flags.environmentId, null);
          yield* Console.log(`${flags.environmentId} has no wake command now.\n`);
        } else if (Option.isSome(command)) {
          yield* setWakeCommand(flags.environmentId, command.value);
          yield* Console.log(`Saved the wake command for ${flags.environmentId}.\n`);
        } else {
          const saved = (yield* readWakeCommands)[flags.environmentId];
          yield* Console.log(
            saved === undefined ? `${flags.environmentId} has no wake command.\n` : `${saved}\n`,
          );
        }
      }).pipe(Effect.provideService(ServerConfig.ServerConfig, config));
    }),
  ),
);
