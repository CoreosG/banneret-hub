#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a plain Node CLI for manual runs of the fake relay.
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

import { startFakeRelay, type FakeRelayOptions } from "./fake.ts";

// node packages/banneret-relay-fake/src/bin.ts --port 0 [--manual-approval] [--network-identity-header <name>] [--public-origin <url>]
const { values } = NodeUtil.parseArgs({
  options: {
    port: { type: "string", default: "0" },
    host: { type: "string", default: "127.0.0.1" },
    "manual-approval": { type: "boolean", default: false },
    "network-identity-header": { type: "string" },
    "public-origin": { type: "string" },
    config: { type: "string" },
    chat: { type: "boolean", default: false },
    quiet: { type: "boolean", default: false },
  },
});

const settings: { chat?: Extract<FakeRelayOptions["chat"], object> } & Pick<
  FakeRelayOptions,
  | "owners"
  | "sources"
  | "workflow"
  | "officeFixture"
  | "teamFeatures"
  | "pool"
  | "healthSources"
  | "dashboards"
  | "board"
  | "stuckFoldSeconds"
  | "criticalRecipients"
  | "alarmDatabase"
  | "approvalRequests"
  | "memory"
  | "memoryCopyCap"
> = values.config === undefined ? {} : JSON.parse(NodeFS.readFileSync(values.config, "utf8"));
const relay = await startFakeRelay({
  ...(settings.owners !== undefined && { owners: settings.owners }),
  ...(settings.sources !== undefined && { sources: settings.sources }),
  ...(settings.workflow !== undefined && { workflow: settings.workflow }),
  ...(settings.officeFixture && { officeFixture: settings.officeFixture }),
  ...(settings.teamFeatures && { teamFeatures: settings.teamFeatures }),
  ...(settings.pool && { pool: settings.pool }),
  ...(settings.healthSources && { healthSources: settings.healthSources }),
  ...(settings.dashboards && { dashboards: settings.dashboards }),
  ...(settings.board && { board: settings.board }),
  ...(settings.stuckFoldSeconds !== undefined && { stuckFoldSeconds: settings.stuckFoldSeconds }),
  ...(settings.criticalRecipients && { criticalRecipients: settings.criticalRecipients }),
  ...(settings.alarmDatabase && { alarmDatabase: settings.alarmDatabase }),
  ...(settings.approvalRequests && { approvalRequests: settings.approvalRequests }),
  ...(settings.memory && { memory: settings.memory }),
  ...(settings.memoryCopyCap && { memoryCopyCap: settings.memoryCopyCap }),
  chat: {
    ...settings.chat,
    enabled: values.chat || settings.chat?.enabled === true,
  },
  port: Number(values.port),
  host: values.host,
  autoApprove: !values["manual-approval"],
  ...(values["network-identity-header"] === undefined
    ? {}
    : { networkIdentityHeader: values["network-identity-header"] }),
  ...(values["public-origin"] === undefined ? {} : { publicOrigin: values["public-origin"] }),
  ...(values.quiet ? {} : { log: (line: string) => console.error(line) }),
});

console.log(relay.url);
const stop = () => {
  void relay.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
