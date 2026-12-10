import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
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

const environmentId = EnvironmentId.make("reset-label");
const config = Schema.decodeSync(ServerConfig)({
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
  settings: {},
});
const environments: EnvironmentPresentation[] = [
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
// The server has not answered yet, so its pushed settings still hold the previous model.
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => () => new Promise(() => {})) as never,
}));

import { SettingResetButton, SettingsRow } from "../components/settings/settingsLayout";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { useUpdateScopedSettings } from "../components/settings/useScopedSettings";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";

function TextGenerationRow() {
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["textGenerationModelSelection"]}
      title="Text generation model"
      resetAction={
        <SettingResetButton
          ariaLabel="Reset text generation model to default"
          onClick={() =>
            updateSettings({
              textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
            })
          }
        />
      }
      control={
        <button
          type="button"
          onClick={() =>
            updateSettings({
              textGenerationModelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-haiku-5-5",
              },
            })
          }
        >
          Claude Haiku
        </button>
      }
    />
  );
}

it("names the text generation model's source as soon as it is chosen or reset", async () => {
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <TextGenerationRow />
      </SettingsScopeProvider>
    </AppAtomRegistryProvider>,
  );
  const source = (summary: string) =>
    page.getByRole("button", { name: `${summary}. Show where this value comes from` });

  await expect.element(source("Built-in default")).toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Claude Haiku" }));
  await expect.element(source("Set on the environment")).toBeInTheDocument();
  await userEvent.click(
    page.getByRole("button", { name: "Reset text generation model to default" }),
  );

  await expect.element(source("Built-in default")).toBeInTheDocument();
  await expect.element(source("Set on the environment")).not.toBeInTheDocument();
  await userEvent.click(source("Built-in default"));
  const environmentLayer = page.getByRole("listitem").filter({ hasText: "Environment" });
  await expect.element(environmentLayer.getByText("Inherits", { exact: true })).toBeInTheDocument();
});
