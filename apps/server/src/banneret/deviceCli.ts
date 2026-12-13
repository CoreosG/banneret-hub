import { installStoredWorkspacePolicy } from "./safeguards.ts";
import { anyWorkspacePolicy } from "./workspacePolicy.ts";
// oxlint-disable effecttsgo/node-builtin-import -- confirms ownership of the local state before opening the database.
import * as NodeFS from "node:fs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag, GlobalFlag, Prompt } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  authLocationFlags,
  resolveCliAuthConfig,
  type CliAuthLocationFlags,
} from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import {
  beginAdditionalDevice,
  beginFirstDevice,
  deviceConfirmationTimeLeft,
  deviceFingerprint,
  firstDeviceCandidates,
  submitFirstDevice,
  terminalDevices,
} from "./firstDevice.ts";
import { revokeFromTerminal } from "./deviceRevocationCliTransport.ts";
import { pairingActivity } from "./pairingActivity.ts";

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

const windowsOwnsState = Effect.fn("Banneret.deviceWindowsOwner")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const check = ChildProcess.make(
    windowsPowerShellPath(process.env),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
      $ErrorActionPreference = 'Stop'
      $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
      # .NET calls only: Get-Acl does not load when PowerShell 7 started the server.
      $items = @(
        [System.IO.Directory]::GetAccessControl($env:BANNERET_DEVICE_BASE),
        [System.IO.Directory]::GetAccessControl($env:BANNERET_DEVICE_STATE),
        [System.IO.File]::GetAccessControl($env:BANNERET_DEVICE_DB))
      foreach ($item in $items) {
        if ($item.GetOwner([System.Security.Principal.SecurityIdentifier]) -ne $user) { exit 1 }
      }
    `,
    ],
    {
      env: {
        BANNERET_DEVICE_BASE: config.baseDir,
        BANNERET_DEVICE_STATE: config.stateDir,
        BANNERET_DEVICE_DB: config.dbPath,
      },
      extendEnv: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  return yield* Effect.scoped(Effect.flatMap(spawner.spawn(check), (child) => child.exitCode)).pipe(
    Effect.timeout("10 seconds"),
    Effect.match({ onSuccess: (code) => code === 0, onFailure: () => false }),
  );
});

const withOwnerTerminal = Effect.fn("Banneret.deviceTerminal")(
  function* <A, E, R>(flags: CliAuthLocationFlags, run: Effect.Effect<A, E, R>, yes = false) {
    const stdin = process.stdin.isTTY === true;
    const stdout = process.stdout.isTTY === true;
    const uid = process.getuid?.();
    if (!yes && (!stdin || !stdout || process.send !== undefined))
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
    const ownsState =
      (yield* HostProcess.Platform) === "win32"
        ? yield* windowsOwnsState(config)
        : ownsDeviceTerminal({ stdin: yes || stdin, stdout: yes || stdout, uid, owner });
    if (!ownsState)
      return yield* userError("Run this as the OS account that owns the Hub data directory.");
    return yield* Effect.andThen(installStoredWorkspacePolicy(config.stateDir), run).pipe(
      Effect.scoped,
      Effect.provide(
        EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(ServerConfig.layer(config))),
      ),
    );
  },
  Effect.mapError((cause) =>
    isUserError(cause)
      ? cause
      : userError(cause instanceof Error ? cause.message : "Could not manage paired devices."),
  ),
);

const confirmDevice = Effect.fn("Banneret.deviceConfirm")(function* (fingerprint?: string) {
  if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) {
    yield* Console.log("Paired devices are ready to use.");
    return;
  }
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = auth.listSessions();
  let challenge;
  if (fingerprint === undefined) {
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
    challenge = yield* beginFirstDevice(sessions, device);
  } else {
    challenge = yield* beginAdditionalDevice(sessions, fingerprint);
  }
  for (;;) {
    const now = yield* Clock.currentTimeMillis;
    const remaining = deviceConfirmationTimeLeft(challenge.expiresAt, now);
    const answer = yield* Prompt.run(
      Prompt.Hidden({
        message: `Enter the 6-digit code shown in Settings → Sharing & access on that device (${remaining})`,
      }),
    ).pipe(Effect.timeoutOption(Math.max(0, challenge.expiresAt - now)));
    if (Option.isNone(answer)) return yield* userError("The confirmation code expired.");
    const result = yield* submitFirstDevice(sessions, challenge.id, Redacted.value(answer.value));
    if (result === "confirmed") {
      yield* Console.log(`Device confirmed (${challenge.fingerprint}).`);
      return;
    }
    if (result === "locked") {
      const lockedAt = yield* Clock.currentTimeMillis;
      return yield* userError(
        `Too many incorrect codes (${deviceConfirmationTimeLeft(challenge.expiresAt, lockedAt)}).`,
      );
    }
    yield* Console.error("The code did not match.");
  }
});

const confirmFirst = Command.make("confirm-first", authLocationFlags).pipe(
  Command.withDescription("Confirm the first paired device from this machine's terminal."),
  Command.withHandler((flags) => withOwnerTerminal(flags, confirmDevice())),
);

const confirm = Command.make("confirm", { ...authLocationFlags, id: Argument.String("id") }).pipe(
  Command.withDescription("Confirm a device by its ID from banneret device list."),
  Command.withHandler((flags) => withOwnerTerminal(flags, confirmDevice(flags.id))),
);

const list = Command.make("list", authLocationFlags).pipe(
  Command.withDescription("List paired devices from this machine's terminal."),
  Command.withHandler((flags) =>
    withOwnerTerminal(
      flags,
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const rows = yield* terminalDevices(auth.listSessions());
        const confirmation = yield* anyWorkspacePolicy("deviceConfirmation");
        if (rows.length === 0) return yield* Console.log("No paired devices.");
        for (const { row, counts } of rows) {
          const { sessionId, client } = row;
          const detail = [
            client.label ?? client.browser ?? "Paired device",
            client.os,
            client.ipAddress,
          ]
            .filter((value) => value !== undefined)
            .map(terminalText);
          const lastSeen = DateTime.formatIso(DateTime.makeUnsafe(pairingActivity(row)));
          yield* Console.log(
            [
              deviceFingerprint(sessionId),
              ...(confirmation ? [counts ? "Confirmed" : "Unconfirmed"] : []),
              ...detail,
              `Last seen ${lastSeen}`,
            ].join(" · "),
          );
        }
      }),
    ),
  ),
);

const revoke = Command.make("revoke", {
  ...authLocationFlags,
  id: Argument.String("id").pipe(Argument.optional),
  stale: Flag.Boolean("stale").pipe(Flag.withDefault(false)),
  yes: Flag.Boolean("yes").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription(
    "Revoke a paired device by ID, or remove stale and duplicate local desktop pairings.",
  ),
  Command.withHandler((flags) =>
    withOwnerTerminal(
      flags,
      Effect.gen(function* () {
        const id = Option.getOrUndefined(flags.id);
        if (flags.stale === (id !== undefined))
          return yield* userError("Choose one device ID or use --stale.");
        const target =
          id === undefined
            ? { kind: "stale" as const }
            : { kind: "device" as const, fingerprint: id };
        const removed = yield* revokeFromTerminal(target, (rows) =>
          flags.yes
            ? Effect.succeed(true)
            : Prompt.run(
                Prompt.Confirm({
                  message:
                    id === undefined
                      ? `Revoke ${rows.length} stale or duplicate ${rows.length === 1 ? "pairing" : "pairings"}?`
                      : `Revoke ${terminalText(rows[0]?.label ?? "this paired device")} (${id})?`,
                  initial: false,
                }),
              ),
        );
        yield* Console.log(`Revoked ${removed} ${removed === 1 ? "pairing" : "pairings"}.`);
      }),
      flags.yes,
    ),
  ),
);

export const deviceCommand = Command.make("device").pipe(
  Command.withSubcommands([list, confirm, confirmFirst, revoke]),
);
