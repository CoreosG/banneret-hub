// @effect-diagnostics nodeBuiltinImport:off - confirms ownership of the local state before opening the database.
import * as NodeFS from "node:fs";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Command, GlobalFlag, Prompt } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import * as SqlClient from "effect/sql/SqlClient";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { authLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import {
  beginFirstDevice,
  deviceFingerprint,
  firstDeviceCandidates,
  submitFirstDevice,
} from "./firstDevice.ts";

const isUserError = Schema.is(CliError.UserError);
const userError = (userMessage: string) =>
  new CliError.UserError({ userMessage, cause: userMessage });

// Device labels are remote data, and terminal escape sequences must never reach the prompt.
const terminalText = (text: string) => text.replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, "").slice(0, 80);

export function ownsDeviceTerminal(input: {
  readonly stdin: boolean;
  readonly stdout: boolean;
  readonly uid: number | undefined;
  readonly owner: number;
}) {
  return input.stdin && input.stdout && input.uid !== undefined && input.uid === input.owner;
}

const confirmFirst = Command.make("confirm-first", authLocationFlags).pipe(
  Command.withDescription("Confirm the first paired device from this machine's terminal."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const stdin = process.stdin.isTTY === true;
      const stdout = process.stdout.isTTY === true;
      const uid = process.getuid?.();
      if (!stdin || !stdout || process.send !== undefined)
        return yield* userError("Run this command in an interactive terminal on this machine.");
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        prepareDirectories: false,
        quietLogs: true,
      });
      const owner = yield* Effect.try({
        try: () => {
          const base = NodeFS.statSync(config.baseDir);
          const state = NodeFS.statSync(config.stateDir);
          const database = NodeFS.lstatSync(config.dbPath);
          if (
            !base.isDirectory() ||
            !state.isDirectory() ||
            !database.isFile() ||
            base.uid !== state.uid ||
            database.uid !== state.uid
          )
            throw new Error("Hub state ownership does not match");
          return state.uid;
        },
        catch: () => userError("Use the existing Hub data directory owned by this account."),
      });
      if (!ownsDeviceTerminal({ stdin, stdout, uid, owner }))
        return yield* userError("Run this as the OS account that owns the Hub data directory.");
      yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sql = yield* SqlClient.SqlClient;
        const sessions = auth.listSessions();
        const candidates = yield* firstDeviceCandidates(sessions);
        if (candidates.length === 0)
          return yield* userError("Pair your device with this Hub before running confirm-first.");
        const device = yield* Prompt.run(
          Prompt.Select({
            message: "Choose your paired device",
            choices: candidates.map((row) => ({
              title: terminalText(row.client.label ?? row.client.browser ?? "Paired device"),
              description: `${row.client.deviceType} · paired ${DateTime.formatIso(row.issuedAt)} · ${deviceFingerprint(row.sessionId)}`,
              value: row.sessionId,
            })),
          }),
        );
        const challenge = yield* sql.withTransaction(beginFirstDevice(sessions, device));
        for (;;) {
          const now = yield* Clock.currentTimeMillis;
          const answer = yield* Prompt.run(
            Prompt.Hidden({
              message: "Enter the 6-digit code shown in Settings → Access on that device",
            }),
          ).pipe(Effect.timeoutOption(Math.max(0, challenge.expiresAt - now)));
          if (Option.isNone(answer)) return yield* userError("The confirmation code expired.");
          const result = yield* sql.withTransaction(
            submitFirstDevice(sessions, challenge.id, Redacted.value(answer.value)),
          );
          if (result === "confirmed") {
            yield* Console.log(`First device confirmed (${deviceFingerprint(device)}).`);
            return;
          }
          if (result === "locked")
            return yield* userError(
              "Too many incorrect codes. Wait for this confirmation to expire.",
            );
          yield* Console.error("The code did not match.");
        }
      }).pipe(
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(ServerConfig.layer(config))),
        ),
      );
    }).pipe(
      Effect.mapError((cause) =>
        isUserError(cause)
          ? cause
          : userError(
              cause instanceof Error ? cause.message : "The first device could not be confirmed.",
            ),
      ),
    ),
  ),
);

export const deviceCommand = Command.make("device").pipe(Command.withSubcommands([confirmFirst]));
