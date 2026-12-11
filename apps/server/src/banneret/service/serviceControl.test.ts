// @effect-diagnostics nodeBuiltinImport:off - Holds the real Windows launcher lock.
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { serviceCommand } from "../../cli/service.ts";
import * as BootService from "../../cloud/bootService.ts";
import { SERVICE_UNIT_ENV } from "../../cloud/serviceProtocol.ts";
import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ServerOwnership from "../../serverOwnership.ts";
import { persistServerRuntimeState } from "../../serverRuntimeState.ts";
import { serviceLauncherLockPath } from "../../serviceLauncher.ts";
import { controlService, serviceStatusReport } from "./serviceControl.ts";
import { WINDOWS_RUN_ONCE_KEY, WINDOWS_RUN_ONCE_VALUE } from "./startAtSignIn.ts";

const SCHTASKS = "C:\\Windows\\System32\\schtasks.exe";
const REG = "C:\\Windows\\System32\\reg.exe";
const TASK = "banneret-hub-PC-theo";

/** A service manager faked at the process boundary: nothing here reaches the real machine. */
const setup = Effect.fn("test.service_control_setup")(function* (
  platform: NodeJS.Platform,
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly installed?: boolean;
    readonly otherBaseDir?: string;
    readonly failCommand?: (command: string) => boolean;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bn-service-control-" });
  const config = yield* ServerConfig.deriveServerPaths(baseDir, undefined, {});
  yield* fs.makeDirectory(config.stateDir, { recursive: true });
  yield* fs.makeDirectory(path.join(baseDir, "runtime"), { recursive: true });
  const manager = {
    /** systemd's ActiveState; launchd and Task Scheduler only use "active" or not. */
    activeState: "active",
    taskEnabled: true,
    runOnce: undefined as string | undefined,
  };
  const commands: Array<string> = [];
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        const command = `${input.command} ${input.args.join(" ")}`;
        commands.push(command);
        const failed = options.failCommand?.(command) === true;
        let code = failed ? 1 : 0;
        let stdout = "";
        if (!failed) {
          if (command.startsWith("systemctl --user stop")) manager.activeState = "inactive";
          if (command.startsWith("systemctl --user start")) manager.activeState = "active";
          if (command.startsWith("launchctl bootout")) manager.activeState = "inactive";
          if (command.startsWith("launchctl bootstrap")) manager.activeState = "active";
          if (command.startsWith("launchctl print gui")) {
            code = manager.activeState === "active" ? 0 : 113;
          }
          if (command.startsWith("systemctl --user is-active")) {
            stdout = `${manager.activeState}\n`;
            code = manager.activeState === "active" ? 0 : 3;
          }
          if (command === `${SCHTASKS} /Change /TN ${TASK} /DISABLE`) manager.taskEnabled = false;
          if (command === `${SCHTASKS} /Change /TN ${TASK} /ENABLE`) manager.taskEnabled = true;
          if (command === `${SCHTASKS} /End /TN ${TASK}`) manager.activeState = "inactive";
          if (command === `${SCHTASKS} /Run /TN ${TASK}`) manager.activeState = "active";
          if (input.command === REG && input.args[0] === "add") {
            manager.runOnce = input.args[input.args.indexOf("/d") + 1];
          }
          if (input.command === REG && input.args[0] === "query") {
            code = manager.runOnce === undefined ? 1 : 0;
          }
          if (input.command === REG && input.args[0] === "delete") {
            code = manager.runOnce === undefined ? 1 : 0;
            manager.runOnce = undefined;
          }
        }
        return {
          stdout,
          stderr: "",
          code: ChildProcessSpawner.ExitCode(code),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  const unitPath = path.join(baseDir, "unit");
  // The shape BootService reports: `current` is false whenever there is any problem.
  const status = Effect.sync((): BootService.BootServiceStatus => {
    const installed = options.installed !== false;
    const problems = [
      ...(platform === "win32" && !manager.taskEnabled ? ["service-disabled" as const] : []),
      ...(manager.activeState === "active" ? [] : ["service-stopped" as const]),
    ];
    return {
      supported: true,
      installed,
      current: installed && problems.length === 0,
      installedVersion: "1.2.3",
      ...(options.otherBaseDir === undefined ? {} : { otherBaseDir: options.otherBaseDir }),
      problems,
      unitPath,
      logPath: path.join(baseDir, "boot-service.log"),
    };
  });
  const layer = Layer.mergeAll(
    Layer.mock(BootService.BootService, { status }),
    Layer.succeed(ProcessRunner.ProcessRunner, runner),
    Layer.succeed(ServerConfig.ServerConfig, { ...config, baseDir } as never),
    Layer.succeed(HostProcess.Platform, platform),
    Layer.succeed(HostProcess.UserId, 501),
    Layer.succeed(HostProcess.Environment, {
      XDG_RUNTIME_DIR: "/run/user/501",
      USERDOMAIN: "PC",
      USERNAME: "theo",
      PATH: "",
      ...options.env,
    }),
  );
  const writeRuntimeRecord = (serviceManaged: boolean) =>
    persistServerRuntimeState({
      path: config.serverRuntimeStatePath,
      state: {
        version: 1,
        pid: process.pid,
        port: 3793,
        origin: "http://127.0.0.1:3793",
        startedAt: "2026-12-01T00:00:00.000Z",
        ...(serviceManaged ? { serviceManaged: true } : {}),
      },
    });
  const output = Effect.map(TestConsole.logLines, (lines) => lines.join("\n"));
  return { baseDir, config, manager, commands, layer, unitPath, writeRuntimeRecord, output };
});

const format = () => "UPSTREAM STATUS";
const control = (action: "stop" | "start") => controlService(action, format, Option.none());
const report = serviceStatusReport(format, Option.none());
const changing = (commands: ReadonlyArray<string>) =>
  commands.filter(
    (command) =>
      !/ is-active | show-user | show |launchctl print |\/Query|reg\.exe query/.test(
        ` ${command} `,
      ),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, TestConsole.layer, NetService.layer))(
  "service stop and start",
  (it) => {
    it.effect("systemd: stops without disabling, reports stopped, and starts again", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux");
        yield* control("stop").pipe(Effect.provide(harness.layer));
        assert.deepEqual(changing(harness.commands), [
          "systemctl --user stop banneret-hub.service",
        ]);
        const stopped = yield* report.pipe(Effect.provide(harness.layer));
        assert.include(stopped, "Status: stopped · installed t3@1.2.3");
        assert.include(stopped, "service start`");
        assert.notInclude(stopped, "repair");
        assert.notInclude(stopped, "[service-stopped]");
        // Twice is not a fault.
        yield* control("stop").pipe(Effect.provide(harness.layer));

        harness.commands.length = 0;
        yield* control("start").pipe(Effect.provide(harness.layer));
        assert.deepEqual(changing(harness.commands), [
          "systemctl --user reset-failed banneret-hub.service",
          "systemctl --user start banneret-hub.service",
        ]);
        assert.include(yield* harness.output, "UPSTREAM STATUS");
        yield* control("start").pipe(Effect.provide(harness.layer));
      }),
    );

    it.effect("systemd: a failed unit is a fault, not a stopped service", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux");
        harness.manager.activeState = "failed";
        assert.equal(yield* report.pipe(Effect.provide(harness.layer)), "UPSTREAM STATUS");
      }),
    );

    it.effect("systemd: from inside the service, queues the stop and says how to start", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux", {
          env: { [SERVICE_UNIT_ENV]: "banneret-hub.service" },
        });
        yield* control("stop").pipe(Effect.provide(harness.layer));
        assert.deepEqual(changing(harness.commands), [
          "systemctl --user stop --no-block banneret-hub.service",
        ]);
        assert.include(yield* harness.output, "This session runs inside it");
      }),
    );

    it.effect("launchd: unloads the agent, keeps its plist, and bootstraps it again", () =>
      Effect.gen(function* () {
        const harness = yield* setup("darwin");
        yield* control("stop").pipe(Effect.provide(harness.layer));
        yield* control("stop").pipe(Effect.provide(harness.layer));
        assert.deepEqual(changing(harness.commands), [
          "launchctl bootout --wait gui/501/com.coreosg.banneret-hub.service",
        ]);
        assert.include(yield* report.pipe(Effect.provide(harness.layer)), "Status: stopped");

        harness.commands.length = 0;
        yield* control("start").pipe(Effect.provide(harness.layer));
        yield* control("start").pipe(Effect.provide(harness.layer));
        assert.deepEqual(changing(harness.commands), [
          "launchctl enable gui/501/com.coreosg.banneret-hub.service",
          `launchctl bootstrap gui/501 ${harness.unitPath}`,
          "launchctl kickstart gui/501/com.coreosg.banneret-hub.service",
        ]);
      }),
    );

    it.effect("Windows: disables and ends the task, and enables it again at the next sign-in", () =>
      Effect.gen(function* () {
        const harness = yield* setup("win32");
        yield* control("stop").pipe(Effect.provide(harness.layer));
        const changes = changing(harness.commands);
        assert.isTrue(changes[0]!.startsWith(`${REG} add ${WINDOWS_RUN_ONCE_KEY} /v `));
        assert.include(changes[0], WINDOWS_RUN_ONCE_VALUE);
        assert.deepEqual(changes.slice(1), [
          `${SCHTASKS} /Change /TN ${TASK} /DISABLE`,
          `${SCHTASKS} /End /TN ${TASK}`,
        ]);
        assert.equal(
          harness.manager.runOnce,
          `"C:\\Windows\\System32\\conhost.exe" --headless "${SCHTASKS}" /Change /TN "${TASK}" /ENABLE`,
        );
        // Windows ignores a RunOnce command longer than this.
        assert.isBelow(harness.manager.runOnce!.length, 260);
        const stopped = yield* report.pipe(Effect.provide(harness.layer));
        assert.include(stopped, "Status: stopped");
        assert.notInclude(stopped, "[service-disabled]");
        yield* control("stop").pipe(Effect.provide(harness.layer));

        harness.commands.length = 0;
        yield* control("start").pipe(Effect.provide(harness.layer));
        assert.deepEqual(changing(harness.commands), [
          `${SCHTASKS} /Change /TN ${TASK} /ENABLE`,
          `${REG} delete ${WINDOWS_RUN_ONCE_KEY} /v ${WINDOWS_RUN_ONCE_VALUE} /f`,
          `${SCHTASKS} /Run /TN ${TASK}`,
        ]);
        assert.isUndefined(harness.manager.runOnce);
      }),
    );

    it.effect("Windows: promises a start at sign-in only while the entry exists", () =>
      Effect.gen(function* () {
        const harness = yield* setup("win32");
        yield* control("stop").pipe(Effect.provide(harness.layer));
        const promised = yield* report.pipe(Effect.provide(harness.layer));
        assert.include(promised, "It also starts at your next login or boot.");
        // Windows deleted the entry, then turning the task on failed.
        harness.manager.runOnce = undefined;
        const stranded = yield* report.pipe(Effect.provide(harness.layer));
        assert.include(stranded, "Status: stopped");
        assert.match(stranded, /Next: Run `[^`]*service start`\.$/m);
        assert.notInclude(stranded, "also starts");
      }),
    );

    it.effect("Windows: leaves the task enabled when the sign-in entry cannot be written", () =>
      Effect.gen(function* () {
        const harness = yield* setup("win32", {
          failCommand: (command) => command.startsWith(`${REG} add`),
        });
        const error = yield* control("stop").pipe(Effect.provide(harness.layer), Effect.flip);
        assert.include(error.message, "next sign-in");
        assert.isTrue(harness.manager.taskEnabled);
        assert.deepEqual(changing(harness.commands).length, 1);
      }),
    );

    it.effect("Windows: stop returns only once the launcher has released its lock", () =>
      Effect.gen(function* () {
        const harness = yield* setup("win32");
        const lock = new NodeSqlite.DatabaseSync(serviceLauncherLockPath(harness.baseDir));
        lock.exec("BEGIN EXCLUSIVE");
        const error = yield* control("stop").pipe(
          Effect.provide(harness.layer),
          Effect.flip,
          Effect.forkChild,
        );
        yield* TestClock.adjust("121 seconds");
        assert.include((yield* Fiber.join(error)).message, "did not stop");
        lock.close();
      }),
    );

    it.effect("without a service, stop is a no-op and start says to install one", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux", { installed: false });
        yield* control("stop").pipe(Effect.provide(harness.layer));
        const error = yield* control("start").pipe(Effect.provide(harness.layer), Effect.flip);
        assert.include(error.message, "service install");
        assert.deepEqual(harness.commands, []);
      }),
    );

    it.effect("changes nothing when the stop is declined", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux");
        yield* controlService("stop", format, Option.none(), Effect.succeed(false)).pipe(
          Effect.provide(harness.layer),
        );
        assert.deepEqual(changing(harness.commands), []);
        assert.include(yield* harness.output, "Left running.");
      }),
    );

    it.effect("leaves a service that serves another home alone", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux", { otherBaseDir: "/home/me/other" });
        for (const action of ["stop", "start"] as const) {
          const error = yield* control(action).pipe(Effect.provide(harness.layer), Effect.flip);
          assert.include(error.message, "/home/me/other");
        }
        assert.deepEqual(harness.commands, []);
      }),
    );

    it.effect(
      "while another server owns the home, no second server starts and none is reported",
      () =>
        Effect.gen(function* () {
          const harness = yield* setup("linux");
          const statePath = harness.config.serverRuntimeStatePath;
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* ServerOwnership.holdServerOwnershipLock(statePath);
              yield* harness.writeRuntimeRecord(false);
              // The lock every server takes first refuses a second one on this home.
              const second = yield* Effect.scoped(
                ServerOwnership.holdServerOwnershipLock(statePath),
              ).pipe(Effect.flip);
              assert.equal(second._tag, "ServerAlreadyRunningError");

              harness.manager.activeState = "inactive";
              yield* control("start").pipe(Effect.provide(harness.layer));
              const output = yield* harness.output;
              assert.include(
                output,
                `another server uses this home (PID ${process.pid}, port 3793)`,
              );
              assert.notInclude(output, "Server: running");
              // Nothing but the service manager was asked to do anything.
              assert.deepEqual(changing(harness.commands), [
                "systemctl --user reset-failed banneret-hub.service",
                "systemctl --user start banneret-hub.service",
              ]);
            }),
          );
        }),
    );

    it.effect("names the running service's process and port, only while it holds the home", () =>
      Effect.gen(function* () {
        const harness = yield* setup("linux");
        yield* harness.writeRuntimeRecord(true);
        // A record without a held lock may name a reused PID.
        assert.equal(yield* report.pipe(Effect.provide(harness.layer)), "UPSTREAM STATUS");
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* ServerOwnership.holdServerOwnershipLock(harness.config.serverRuntimeStatePath);
            assert.equal(
              yield* report.pipe(Effect.provide(harness.layer)),
              `UPSTREAM STATUS\n  Server: running (PID ${process.pid}, port 3793)`,
            );
          }),
        );
      }),
    );

    it.effect("is wired into `service` with upstream's commands", () =>
      Effect.gen(function* () {
        // Help only: the real command would reach this machine's service manager.
        yield* Command.runWith(serviceCommand, { version: "0.0.0" })(["--help"]);
        const help = (yield* TestConsole.logLines).join("\n");
        for (const name of ["install", "restart", "stop", "start", "status", "uninstall"]) {
          assert.match(help, new RegExp(`\\b${name}\\b`));
        }
      }),
    );
  },
);
