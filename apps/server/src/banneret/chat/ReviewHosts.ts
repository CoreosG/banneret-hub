// @effect-diagnostics nodeBuiltinImport:off - read the operator's local CLI config without invoking its auth probe.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { AskPr } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { parse } from "yaml";

import { ServerSettingsService } from "../../serverSettings.ts";
import { SourceControlDrivers } from "../../sourceControl/builtInDrivers.ts";
import { isNamedHost } from "../trackers.ts";

interface CliConfig {
  readonly hostEnv: string;
  readonly configEnv: string;
  readonly directory: string;
  readonly filename: string;
  readonly hostsKey?: string;
  readonly windowsConfigEnv?: string;
  readonly windowsDirectory?: string;
  readonly legacyFirst?: boolean;
}

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const exactHost = (actual: string, configured: string) =>
  isNamedHost(configured) && actual.toLowerCase() === configured.toLowerCase();

const cliHasHost = (
  cli: CliConfig,
  host: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) =>
  Effect.tryPromise({
    try: async () => {
      if (exactHost(host, env[cli.hostEnv] ?? "")) return true;
      const home = NodeOS.homedir();
      const legacy = NodePath.join(home, ".config", cli.directory);
      const windows = cli.windowsConfigEnv && env[cli.windowsConfigEnv];
      const platformDirectory =
        platform === "win32" && windows
          ? NodePath.join(windows, cli.windowsDirectory ?? cli.directory)
          : platform === "darwin" && cli.legacyFirst
            ? NodePath.join(home, "Library", "Application Support", cli.directory)
            : legacy;
      const preferred = env.XDG_CONFIG_HOME
        ? NodePath.join(env.XDG_CONFIG_HOME, cli.directory)
        : platformDirectory;
      const override = env[cli.configEnv];
      const directories = override
        ? [override]
        : cli.legacyFirst
          ? [legacy, preferred]
          : [preferred];
      for (const directory of new Set(directories)) {
        const path = NodePath.join(directory, cli.filename);
        const contents = await NodeFSP.readFile(path, "utf8").catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          },
        );
        if (contents === undefined) continue;
        const config = record(parse(contents));
        const hosts = cli.hostsKey === undefined ? config : record(config?.[cli.hostsKey]);
        return Object.keys(hosts ?? {}).some((key) => exactHost(host, key));
      }
      return false;
    },
    catch: () => "local tracker configuration is unreadable" as const,
  }).pipe(Effect.orElseSucceed(() => false));

export const ReviewHosts = Context.Reference<
  (pr: Pick<AskPr, "tracker" | "host">) => Effect.Effect<boolean>
>("t3/banneret/ReviewHosts", { defaultValue: () => () => Effect.succeed(false) });

export const layer = Layer.effect(
  ReviewHosts,
  Effect.gen(function* () {
    const { getSettings } = yield* ServerSettingsService;
    const drivers = yield* SourceControlDrivers;
    const env = yield* HostProcess.Environment;
    const platform = yield* HostProcess.Platform;
    return Effect.fn("ReviewHosts.configured")(
      function* ({ tracker, host }: Pick<AskPr, "tracker" | "host">) {
        if (!isNamedHost(host)) return false;
        const driver = drivers.find(({ driver }) => driver.kind === tracker);
        if (!driver) return false;
        const settings = (yield* getSettings).sourceControlHosts[tracker];
        const choices = record(settings?.hosts);
        const choice = record(
          Object.entries(choices ?? {}).find(([key]) => exactHost(host, key))?.[1],
        );
        if (choice?.enabled === false) return false;
        if (
          choice?.enabled === true ||
          ["tokens", "signIns"].some((key) =>
            Object.entries(record(settings?.[key]) ?? {}).some(
              ([name, value]) => typeof value === "string" && value !== "" && exactHost(host, name),
            ),
          )
        )
          return true;
        const cli = (driver.instance as { readonly banneretLocalHosts?: CliConfig })
          .banneretLocalHosts;
        return cli !== undefined && (yield* cliHasHost(cli, host, env, platform));
      },
      Effect.orElseSucceed(() => false),
    );
  }),
);
