// @effect-diagnostics nodeBuiltinImport:off - the Linux Pool kit runs as this Hub's OS owner.
import * as NodeChildProcess from "node:child_process";
import {
  BANNERET_RELAY_WS_METHODS,
  BanneretRelayError,
  PersonalHostRuntime,
  PersonalPoolStatus,
  SandboxReceipt,
  type PersonalPoolSettingsAction,
  type SandboxAction,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { bookingControl, isSandboxRuntime } from "./control.ts";

const kit = "/opt/banneret-pool/banneret";
const unavailable = {
  configured: false,
  registered: false,
  allowlist: [],
  signInsUnavailable: false,
  pool: null,
};

const fail = (message: string) => new BanneretRelayError({ message });

const run = Effect.fn("PersonalPool.run")(function* <A>(
  action: string,
  input: unknown,
  decode: (data: unknown) => A,
  onMissing?: A,
) {
  const linuxOwner =
    (yield* HostProcess.Platform) === "linux" &&
    !!process.getuid?.() &&
    process.getuid?.() === process.geteuid?.() &&
    !isSandboxRuntime;
  if (!linuxOwner)
    return onMissing === undefined
      ? yield* fail("Use the Linux account that owns this machine.")
      : onMissing;
  return yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<A>((resolve, reject) => {
        const child = NodeChildProcess.execFile(
          kit,
          ["pool", "local", action, "--apply"],
          { signal, timeout: 5000, maxBuffer: 256 * 1024 },
          (error, stdout) => {
            if (error) {
              if (onMissing !== undefined && error.code === "ENOENT") resolve(onMissing);
              else reject(error);
              return;
            }
            try {
              resolve(decode(JSON.parse(stdout)));
            } catch (error) {
              reject(error);
            }
          },
        );
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(input === undefined ? undefined : JSON.stringify(input));
      }),
    catch: () => fail("The personal Pool runner could not complete the request."),
  });
});

const decodeStatus = Schema.decodeUnknownSync(PersonalPoolStatus);
const decodeRuntime = Schema.decodeUnknownSync(Schema.NullOr(PersonalHostRuntime));
const decodeBooking = Schema.decodeUnknownSync(SandboxReceipt);

function requirePerson(person: Effect.Effect<boolean>) {
  return Effect.flatMap(person, (allowed) =>
    allowed
      ? Effect.void
      : Effect.fail(fail("Use your confirmed Hub session to manage Personal Pool.")),
  );
}

export const personalPoolHandlers = (person: Effect.Effect<boolean>) => ({
  [BANNERET_RELAY_WS_METHODS.personalPoolSettings]: Effect.fn("PersonalPool.settings")(function* (
    action: typeof PersonalPoolSettingsAction.Type,
  ) {
    yield* requirePerson(person);
    switch (action.kind) {
      case "read":
        return yield* run("status", undefined, decodeStatus, unavailable);
      case "enable":
        if (action.workspaceId !== null)
          return yield* new BanneretRelayError({
            code: "workspace_mismatch",
            message: "Open the Default workspace to change this host's registration.",
          });
        return yield* run("enable", action.enabled, decodeStatus);
      case "network":
        return yield* run("network", action.allowlist, decodeStatus);
    }
  }),
  [BANNERET_RELAY_WS_METHODS.personalPoolBooking]: Effect.fn("PersonalPool.booking")(function* (
    action: typeof SandboxAction.Type,
  ) {
    yield* requirePerson(person);
    const request =
      action.kind === "launch"
        ? { ...action, control: (yield* bookingControl(action.control, person)) ?? "inside" }
        : action;
    return yield* run("booking", request, decodeBooking);
  }),
  [BANNERET_RELAY_WS_METHODS.personalHostRuntime]: Effect.fn("PersonalPool.runtime")(
    function* (input: { relayOrigin: string }) {
      yield* requirePerson(person);
      return yield* run("company", input.relayOrigin, decodeRuntime, null);
    },
  ),
});
