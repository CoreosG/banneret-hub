import { EnvironmentId, type PauseStatus } from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const run = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: (_registry: unknown, command: { label: string }, value: unknown) =>
    run(command.label, value),
}));

import { changeCompanyPause, dismissCompanyNotice, pauseKey, usePause } from "./Pause";

const id = EnvironmentId.make("machine");
const origin = "https://relay.example.test";
const key = pauseKey(id, origin);

const status = (paused: boolean): PauseStatus => ({
  paused: false,
  held: 0,
  running: [],
  company: { relayOrigin: origin, name: "Example Company", paused, canChange: true },
});
const ok = (paused: boolean) => ({ _tag: "Success", value: status(paused) });
const failed = { _tag: "Failure" };

beforeEach(() => {
  run.mockReset();
  usePause.setState({ [key]: { status: status(false) } }, true);
});

it("shows what the relay answered", async () => {
  run.mockResolvedValueOnce(ok(true));
  await changeCompanyPause(id, origin, true);
  expect(usePause.getState()[key]).toMatchObject({
    status: { company: { paused: true } },
    companyFailed: false,
    busy: false,
  });
});

it("says a change failed only when the company is still as it was", async () => {
  run.mockResolvedValueOnce(failed).mockResolvedValueOnce(ok(false));
  await changeCompanyPause(id, origin, true);
  expect(usePause.getState()[key]).toMatchObject({ companyFailed: true, busy: false });
});

it("does not say nothing changed when the relay took the change before the failure", async () => {
  usePause.setState({ [key]: { status: status(true) } }, true);
  run.mockResolvedValueOnce(failed).mockResolvedValueOnce(ok(false));
  await changeCompanyPause(id, origin, false);
  expect(usePause.getState()[key]).toMatchObject({
    status: { company: { paused: false } },
    companyFailed: false,
    error: "Could not send held messages.",
  });
});

it("keeps a dismissed notice away until the company resumes", async () => {
  usePause.setState({ [key]: { status: status(true) } }, true);
  dismissCompanyNotice(key);
  run.mockResolvedValueOnce(ok(true));
  await changeCompanyPause(id, origin, true);
  expect(usePause.getState()[key]?.companyNoticeDismissed).toBe(true);
  run.mockResolvedValueOnce(ok(false));
  await changeCompanyPause(id, origin, false);
  expect(usePause.getState()[key]?.companyNoticeDismissed).toBeUndefined();
});
