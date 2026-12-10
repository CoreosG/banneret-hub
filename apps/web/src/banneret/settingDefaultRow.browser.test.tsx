import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ManagedPolicySummary,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerConfig,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import "../index.css";
import type { EnvironmentPresentation } from "../state/environments";

const environmentId = EnvironmentId.make("default-row");
const decodeConfig = Schema.decodeSync(ServerConfig);
const configFor = (settings: object, managedPolicy?: ManagedPolicySummary) =>
  decodeConfig({
    environment: {
      environmentId,
      label: "Desk",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: {},
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    cwd: "/workspace/reset",
    keybindingsConfigPath: "/workspace/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings,
    ...(managedPolicy ? { managedPolicy } : {}),
  });
const environmentsFor = (config: ReturnType<typeof configFor>): EnvironmentPresentation[] => [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    pinned: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  },
];
let config = configFor({});
let environments = environmentsFor(config);
const serve = (settings: object, managedPolicy?: ManagedPolicySummary) => {
  config = configFor(settings, managedPolicy);
  environments = environmentsFor(config);
};

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments,
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => environments[0]!,
  readEnvironment: () => environments[0]!,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
  readEnvironmentScope: () => true,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [],
  useServerConfigs: () => new Map([[environmentId, config]]),
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => () => new Promise(() => {})) as never,
}));

import { SettingsRow } from "../components/settings/settingsLayout";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";

const builtInModel = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model;
const codexOff = { codex: { driver: "codex", enabled: false, config: {} } };
const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-5-5" };

/** The Default row of the popover that says where the text generation model comes from. */
async function defaultRow() {
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <SettingsRow
          serverScoped
          settingKeys={["textGenerationModelSelection"]}
          title="Text generation model"
          control={<span />}
        />
      </SettingsScopeProvider>
    </AppAtomRegistryProvider>,
  );
  await userEvent.click(page.getByRole("button", { name: /Show where this value comes from/ }));
  const row = page.getByRole("listitem").filter({ hasText: "Default" });
  await expect.element(row).toBeInTheDocument();
  return row.element().textContent ?? "";
}

it("names the model the fallback really uses when the built-in one cannot run", async () => {
  serve({ providerInstances: codexOff, textGenerationModelSelection: claude });
  const text = await defaultRow();
  expect(text).toContain(claude.model);
  expect(text).not.toContain(builtInModel);
});

it("names the built-in model while its provider can run", async () => {
  serve({});
  const text = await defaultRow();
  expect(text).toContain(builtInModel);
});

it("counts the administrator's driver limits as the server does", async () => {
  // Codex is enabled but not allowed, so the server hands out the Claude fallback it picked.
  serve(
    { textGenerationModelSelection: claude },
    {
      organization: "Example",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: [ProviderDriverKind.make("claudeAgent")] } },
    },
  );
  const text = await defaultRow();
  expect(text).toContain("claude");
  expect(text).not.toContain(builtInModel);
});
