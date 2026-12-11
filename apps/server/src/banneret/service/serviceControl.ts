// Banneret Hub: `service stop`, `service start` and a `status` that reports a stopped service.
// Only the service manager stops the service; nothing finds or kills a process. Every command
// reads the real state first, so one that stops half way is run again.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { CliError, Command, GlobalFlag } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import packageJson from "../../../package.json" with { type: "json" };
import { projectLocationFlags, resolveCliAuthConfig } from "../../cli/config.ts";
import { resolveHostCliHint } from "../../cli/invocation.ts";
import * as BootService from "../../cloud/bootService.ts";
import { SERVICE_UNIT_ENV } from "../../cloud/serviceProtocol.ts";
import * as ServiceProtection from "../../cloud/serviceProtection.ts";
import { acquireServiceSelectionLock } from "../../cloud/serviceSelectionLock.ts";
import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { confirmServiceStop, yesFlag } from "../restartConfirm.ts";
import { isServerOwnershipHeld } from "../../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../../serverRuntimeState.ts";
import {
  serviceLauncherLockPath,
  serviceTaskName,
  waitForServiceLauncherExit,
} from "../../serviceLauncher.ts";
import {
  runOnceArgs,
  windowsRegPath,
  WINDOWS_RUN_ONCE_KEY,
  WINDOWS_RUN_ONCE_VALUE,
} from "./startAtSignIn.ts";

const WINDOWS_STOP_TIMEOUT = Duration.seconds(120);
/** Longer than systemd's and launchd's 90 s stop grace. */
const STOP_TIMEOUT = Duration.seconds(120);
const START_POLLS = 40;
const START_POLL_INTERVAL = Duration.millis(500);

export class ServiceControlError extends Schema.TaggedError<ServiceControlError>()(
  "ServiceControlError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }

  // A refusal the user fixes by rerunning, so the CLI prints the message, not a stack trace.
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

/** The service manager's commands, resolved for this machine. */
const makeManager = Effect.fn("banneret.serviceControl.manager")(function* (
  status: BootService.BootServiceStatus,
) {
  const platform = yield* HostProcess.Platform;
  const uid = yield* HostProcess.UserId;
  const env = yield* HostProcess.Environment;
  const runner = yield* ProcessRunner.ProcessRunner;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  // A child of the service dies with it, so it must not wait for the stop.
  const insideService = (env[SERVICE_UNIT_ENV] ?? "") !== "";
  // Without a login session nothing sets this, so `--user` commands cannot find the user bus.
  const commandEnv =
    platform === "linux" && !env.XDG_RUNTIME_DIR && uid !== undefined
      ? { ...env, XDG_RUNTIME_DIR: `/run/user/${uid}` }
      : undefined;

  const probe = (command: string, args: ReadonlyArray<string>) =>
    runner
      .run({ command, args, env: commandEnv, timeout: Duration.seconds(10) })
      .pipe(Effect.option);
  const succeeded = (result: Option.Option<ProcessRunner.ProcessRunOutput>) =>
    Option.isSome(result) && result.value.code === 0;
  const step = (
    what: string,
    command: string,
    args: ReadonlyArray<string>,
    timeout: Duration.Input = Duration.seconds(30),
  ) =>
    runner.run({ command, args, env: commandEnv, timeout }).pipe(
      Effect.mapError(
        (cause) => new ServiceControlError({ reason: `Failed while ${what}.`, cause }),
      ),
      Effect.filterOrFail(
        (result) => result.code === 0,
        (result) => {
          const detail = result.stderr.trim();
          return new ServiceControlError({
            reason: `Failed while ${what} (exit code ${Number(result.code)}).${detail ? ` ${detail}` : ""}`,
          });
        },
      ),
      Effect.asVoid,
    );

  if (platform === "linux") {
    const unit = BootService.BOOT_SERVICE_UNIT_FILE;
    return {
      insideService,
      /** Whether a stopped service comes back without `service start`. */
      startsAtNextLogin: Effect.succeed(true),
      /** Cleanly stopped: a failed or restarting unit is a fault, not a stop. */
      isStopped: probe("systemctl", ["--user", "is-active", unit]).pipe(
        Effect.map((result) => Option.isSome(result) && result.value.stdout.trim() === "inactive"),
      ),
      stop: step(
        "stopping the service",
        "systemctl",
        ["--user", "stop", ...(insideService ? ["--no-block"] : []), unit],
        STOP_TIMEOUT,
      ),
      start: probe("systemctl", ["--user", "reset-failed", unit]).pipe(
        Effect.andThen(step("starting the service", "systemctl", ["--user", "start", unit])),
      ),
    };
  }

  if (platform === "darwin") {
    const domain = `gui/${uid}`;
    const target = `${domain}/${BootService.BOOT_SERVICE_LAUNCHD_LABEL}`;
    const loaded = probe("launchctl", ["print", target]).pipe(Effect.map(succeeded));
    return {
      insideService,
      startsAtNextLogin: Effect.succeed(true),
      isStopped: loaded.pipe(Effect.map((isLoaded) => !isLoaded)),
      // `bootout` unloads the agent and keeps its plist, so the next login loads it again.
      stop: Effect.gen(function* () {
        if (!(yield* loaded)) return;
        yield* step(
          "stopping the launch agent",
          "launchctl",
          ["bootout", ...(insideService ? [] : ["--wait"]), target],
          STOP_TIMEOUT,
        ).pipe(
          // It can unload on its own between the check and the command.
          Effect.catch((error) =>
            Effect.flatMap(loaded, (still) => (still ? Effect.fail(error) : Effect.void)),
          ),
        );
      }),
      start: Effect.gen(function* () {
        if (yield* loaded) {
          // Loaded but not running; without `-k` a running one is left alone.
          yield* probe("launchctl", ["kickstart", target]);
          return;
        }
        // A persisted `launchctl disable` override refuses bootstrap.
        yield* probe("launchctl", ["enable", target]);
        yield* step("starting the launch agent", "launchctl", [
          "bootstrap",
          domain,
          status.unitPath,
        ]);
      }),
    };
  }

  const systemRoot = env.SystemRoot || env.windir || "C:\\Windows";
  const schtasks = `${systemRoot}\\System32\\schtasks.exe`;
  const reg = windowsRegPath(systemRoot);
  const conhost = `${systemRoot}\\System32\\conhost.exe`;
  const taskName = serviceTaskName(env.USERDOMAIN ?? "", env.USERNAME ?? "");
  const task = ["/TN", taskName];
  const enableAtSignIn = `"${conhost}" --headless "${schtasks}" /Change /TN "${taskName}" /ENABLE`;
  return {
    insideService,
    // Gone once Windows has run it, even when turning the task on failed.
    startsAtNextLogin: probe(reg, runOnceArgs("query")).pipe(Effect.map(succeeded)),
    // A disabled task was stopped on purpose; an enabled one that is not running is a fault.
    isStopped: Effect.succeed((status.problems ?? []).includes("service-disabled")),
    stop: Effect.gen(function* () {
      // First, so no failure after the disable can leave it off after the next sign-in.
      yield* step("scheduling the start at the next sign-in", reg, [
        "add",
        WINDOWS_RUN_ONCE_KEY,
        "/v",
        WINDOWS_RUN_ONCE_VALUE,
        "/t",
        "REG_SZ",
        "/d",
        enableAtSignIn,
        "/f",
      ]);
      // The launcher re-registers its task after an update, and reads the disabled state first.
      yield* Effect.acquireUseRelease(
        Effect.tryPromise({
          try: () => acquireServiceSelectionLock(status.unitPath),
          catch: (cause) =>
            new ServiceControlError({ reason: "Failed while locking the task.", cause }),
        }),
        () => step("disabling the scheduled task", schtasks, ["/Change", ...task, "/DISABLE"]),
        (release) => Effect.sync(release),
      );
      // Fails when the task is not running, which is what a stop wants.
      yield* probe(schtasks, ["/End", ...task]);
      if (insideService) return;
      yield* Effect.tryPromise({
        try: (signal) => waitForServiceLauncherExit(serviceLauncherLockPath(baseDir), signal),
        catch: (cause) =>
          new ServiceControlError({ reason: "Failed while waiting for the service.", cause }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: WINDOWS_STOP_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new ServiceControlError({ reason: "The service did not stop. Run stop again." }),
            ),
        }),
      );
    }),
    start: Effect.gen(function* () {
      yield* step("enabling the scheduled task", schtasks, ["/Change", ...task, "/ENABLE"]);
      // Absent unless `stop` wrote it.
      yield* probe(reg, runOnceArgs("delete"));
      yield* step("starting the scheduled task", schtasks, ["/Run", ...task]);
    }),
  };
});

type FormatStatus = (
  status: BootService.BootServiceStatus,
  cliVersion: string,
  commands: { readonly install: string; readonly restart: string; readonly update: string },
  protection?: ServiceProtection.ServiceProtectionState,
) => string;

/** The server that holds this home's ownership lock, if its record is readable. */
const readHomeOwner = Effect.gen(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  const record = yield* readLiveServerRuntimeState(serverRuntimeStatePath);
  // A live PID alone may be reused; the lock says an owner really runs.
  return isServerOwnershipHeld(serverRuntimeStatePath) ? record : Option.none();
});

const otherOwnerLine = (owner: { readonly pid: number; readonly port: number }) =>
  `  Server: another server uses this home (PID ${owner.pid}, port ${owner.port}), not the background service. The service takes over when it stops.`;

export const serviceStatusReport = Effect.fn("banneret.serviceControl.statusReport")(function* (
  format: FormatStatus,
  baseDirFlag: Option.Option<string>,
) {
  const service = yield* BootService.BootService;
  const path = yield* Path.Path;
  const status = yield* service.status;
  const commands = {
    install: yield* resolveHostCliHint("service install", baseDirFlag),
    restart: yield* resolveHostCliHint("service restart", baseDirFlag),
    update: yield* resolveHostCliHint("update", baseDirFlag, [
      status.installedVersion ?? packageJson.version,
    ]),
  };
  const protection =
    status.installed && (yield* HostProcess.Platform) === "linux"
      ? yield* ServiceProtection.readProtection(path.dirname(status.unitPath))
      : undefined;
  const upstream = () => format(status, packageJson.version, commands, protection);
  if (!status.installed || status.otherBaseDir !== undefined) return upstream();

  const owner = yield* readHomeOwner;
  const otherOwner = Option.filter(owner, (record) => record.serviceManaged !== true);
  const problems = status.problems ?? [];
  const manager = yield* makeManager(status);
  if (problems.includes("service-stopped") && (yield* manager.isStopped)) {
    const platform = yield* HostProcess.Platform;
    // What a stop itself causes; anything else stays a problem.
    const expected = new Set<string>(
      platform === "win32" ? ["service-stopped", "service-disabled"] : ["service-stopped"],
    );
    const start = yield* resolveHostCliHint("service start", baseDirFlag);
    return [
      "T3 Code service",
      `  Status: stopped · installed t3@${status.installedVersion ?? packageJson.version}`,
      ...Option.match(otherOwner, { onNone: () => [], onSome: (o) => [otherOwnerLine(o)] }),
      `  Unit: ${status.unitPath}`,
      `  Logs: ${status.logPath}`,
      ...problems
        .filter((problem) => !expected.has(problem))
        .map(
          (problem) => `  [${problem}] ${BootService.formatBootServiceProblem(problem, commands)}`,
        ),
      (yield* manager.startsAtNextLogin)
        ? `  Next: Run \`${start}\`. It also starts at your next login or boot.`
        : `  Next: Run \`${start}\`.`,
    ].join("\n");
  }
  const serverLines = Option.match(owner, {
    onNone: () => [],
    onSome: (record) => [
      record.serviceManaged === true
        ? `  Server: running (PID ${record.pid}, port ${record.port})`
        : otherOwnerLine(record),
    ],
  });
  return [upstream(), ...serverLines].join("\n");
});

export const controlService = Effect.fn("banneret.serviceControl.control")(function* <
  E = never,
  R = never,
>(
  action: "stop" | "start",
  format: FormatStatus,
  baseDirFlag: Option.Option<string>,
  /** Asked before a stop that is about to happen; false leaves the service running. */
  confirmStop?: Effect.Effect<boolean, E, R>,
) {
  const service = yield* BootService.BootService;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const status = yield* service.status;
  if (!status.supported) {
    return yield* new ServiceControlError({
      reason: "The background service is not supported on this machine.",
    });
  }
  if (!status.installed) {
    const install = yield* resolveHostCliHint("service install", baseDirFlag);
    const reason = `T3 Code service is not installed. Run \`${install}\`.`;
    // Nothing to stop is the state `stop` wants; `start` could not do what was asked.
    if (action === "stop") return yield* Console.log(reason);
    return yield* new ServiceControlError({ reason });
  }
  if (status.otherBaseDir !== undefined) {
    return yield* new ServiceControlError({
      reason: `The T3 Code service serves ${status.otherBaseDir}, not ${baseDir}, so nothing was changed. Pass \`${BootService.formatBootServiceBaseDirOption(status.otherBaseDir)}\` to ${action} it.`,
    });
  }
  const manager = yield* makeManager(status);
  if (action === "stop") {
    if (confirmStop !== undefined && !(yield* confirmStop)) {
      return yield* Console.log("Left running.");
    }
    if (manager.insideService) {
      // Printed first: the stop ends this session.
      yield* Console.log(
        `Stopping the T3 Code service. This session runs inside it and disconnects.\nTo start it again, run \`${yield* resolveHostCliHint("service start", baseDirFlag)}\` in a terminal.`,
      );
      return yield* manager.stop;
    }
    yield* manager.stop;
  } else {
    yield* manager.start;
    // The manager accepts a start before the service runs.
    yield* service.status.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(START_POLL_INTERVAL),
        times: START_POLLS,
        while: (current) => (current.problems ?? []).includes("service-stopped"),
      }),
    );
  }
  yield* Console.log(yield* serviceStatusReport(format, baseDirFlag));
});

type LocationFlags = Parameters<typeof resolveCliAuthConfig>[0];

const runWithService = Effect.fn("banneret.serviceControl.run")(function* <A, E, R>(
  flags: LocationFlags,
  run: Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  return yield* run.pipe(
    Effect.provide(
      Layer.mergeAll(
        BootService.layer({
          baseDir: config.baseDir,
          logsDir: config.logsDir,
          cliVersion: packageJson.version,
        }).pipe(Layer.provideMerge(ProcessRunner.layer), Layer.provide(FetchHttpClient.layer)),
        ServerConfig.layer(config),
      ),
    ),
  );
});

const makeStopCommand = (format: FormatStatus) =>
  Command.make("stop", { ...projectLocationFlags, yes: yesFlag }).pipe(
    Command.withDescription(
      "Stop the T3 Code background service. It stays installed and starts again at your next login or boot.",
    ),
    Command.withHandler((flags) =>
      runWithService(
        flags,
        Effect.flatMap(ServerConfig.ServerConfig, (config) =>
          controlService(
            "stop",
            format,
            flags.baseDir,
            confirmServiceStop({ config, assumeYes: flags.yes, question: "Stop anyway?" }),
          ),
        ),
      ),
    ),
  );

const makeStartCommand = (format: FormatStatus) =>
  Command.make("start", projectLocationFlags).pipe(
    Command.withDescription("Start the installed T3 Code background service."),
    Command.withHandler((flags) =>
      runWithService(flags, controlService("start", format, flags.baseDir)),
    ),
  );

/** `stop`, `start`, and upstream's `status` command with the report above. */
export function serviceControlCommands<Name extends string, Input, ContextInput, E, R>(
  statusCommand: Command.Command<Name, Input, ContextInput, E, R>,
  format: FormatStatus,
) {
  return [
    makeStopCommand(format),
    makeStartCommand(format),
    statusCommand.pipe(
      Command.withHandler((input) => {
        const flags = input as unknown as LocationFlags;
        return runWithService(
          flags,
          serviceStatusReport(format, flags.baseDir).pipe(Effect.flatMap(Console.log)),
        );
      }),
    ),
  ] as const;
}
