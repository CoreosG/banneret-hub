import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { settingInheritanceLayers } from "../components/settings/SettingInheritance";
import { withDefaultStandIn } from "./settingDefaultStandIn";

const key = "textGenerationModelSelection";
const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const codexOff = {
  codex: { driver: ProviderDriverKind.make("codex"), enabled: false, config: {} },
} as unknown as ServerSettings["providerInstances"];
const claude = (model: string) => ({ instanceId: ProviderInstanceId.make("claudeAgent"), model });

/** Where the text generation model's value comes from, as the row's label and its popover say. */
const source = (raw: ServerSettings) => {
  const settings = withDefaultStandIn(raw);
  const layers = settingInheritanceLayers(
    {
      environmentId: EnvironmentId.make("laptop"),
      label: "Laptop",
      projectId: null,
      ...resolveProjectSettings(settings, null),
    },
    settings,
    key,
  );
  const environmentSet = layers.find((layer) => layer.key === "environment")?.set;
  return [environmentSet, layers.find((layer) => layer.effective)?.key] as const;
};

describe("text generation model source", () => {
  it("is the built-in default when nothing is set", () => {
    expect(source(DEFAULT_SERVER_SETTINGS)).toEqual([false, "built-in"]);
  });

  it("is the built-in default when the server stands in another model for an unusable one", () => {
    // What the server hands out when the built-in Codex model cannot run: the first usable default.
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: codexOff,
      [key]: claude("claude-haiku-5-5"),
    };
    expect(source(settings)).toEqual([false, "built-in"]);
    // As the client receives it: decoded from the server's JSON, defaults filled in.
    const decoded = decodeSettings({
      providerInstances: { codex: { driver: "codex", enabled: false, config: {} } },
      [key]: claude("claude-haiku-5-5"),
    });
    expect(source(decoded)).toEqual([false, "built-in"]);
  });

  it("is the environment when a model was chosen there", () => {
    expect(source({ ...DEFAULT_SERVER_SETTINGS, [key]: claude("claude-haiku-5-5") })).toEqual([
      true,
      "environment",
    ]);
    expect(
      source({
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: codexOff,
        [key]: claude("claude-opus-5-5"),
      }),
    ).toEqual([true, "environment"]);
  });
});
