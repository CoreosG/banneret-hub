// oxlint-disable effecttsgo/node-builtin-import -- reads the raw SQLite files the test wrote.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import { scanMemory } from "./files.ts";
import { COPY_FULL, isCopyCallError } from "./relayCopy.ts";
import { relayCopyCommands } from "./relayCopyService.ts";
import { machine, memoryRelay, tempDir } from "./relayCopy.testkit.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

function hub(offered = true) {
  const dir = tempDir(dirs);
  const relay = memoryRelay();
  const targets: string[] = [];
  /** One entry for each sync the Hub scheduled on its own. */
  const delays: AbortSignal[] = [];
  const enrolment = {
    signedGet: (target: string) => {
      targets.push(target);
      return Effect.succeed({
        status: 200,
        body: offered ? { memory: { relayCopy: true, envelopeVersions: [1] } } : {},
      });
    },
    signedMemoryCopy: (call: Parameters<typeof relay.call>[0]) =>
      Effect.tryPromise({
        try: () => relay.call(call),
        catch: (error) =>
          new RelayCallError({
            status: isCopyCallError(error) ? error.status : 0,
            code: isCopyCallError(error) ? error.code : "network",
            message: "refused",
            retryable: false,
          }),
      }),
  } as unknown as RelayEnrolment;
  const secrets = new Map<string, Uint8Array>();
  const writes: Uint8Array[] = [];
  const store = {
    get: (name: string) => Effect.succeed(Option.fromNullishOr(secrets.get(name))),
    set: (name: string, value: Uint8Array) =>
      Effect.sync(() => {
        writes.push(Uint8Array.from(value));
        secrets.set(name, Uint8Array.from(value));
      }),
    remove: (name: string) => Effect.sync(() => void secrets.delete(name)),
  } as never;
  const commands = (name: string) => {
    const notes = machine(dir, name, relay.call);
    return {
      ...notes,
      copy: relayCopyCommands({
        file: notes.file,
        project: "project",
        now: () => 123,
        scan: async () => scanMemory,
        origin: "https://relay.example",
        // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- the copy service schedules its Promise work through this runner, as the server does.
        run: (effect) => Effect.runPromise(effect),
        relay: () => Effect.succeed(enrolment),
        secrets: Option.some(store),
        delay: (signal) => {
          delays.push(signal);
          return new Promise(() => {});
        },
        enabled: async () => true,
      }),
    };
  };
  return { dir, relay, secrets, writes, targets, delays, a: commands("a"), b: commands("b") };
}

function captureOutput() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const)
    vi.spyOn(console, method).mockImplementation(record);
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
      record(chunk);
      return true;
    });
  return lines;
}

it("never stores, logs or sends the recovery phrase through setup, sync and restore", async () => {
  const output = captureOutput();
  const { dir, relay, secrets, writes, targets, a, b } = hub();
  a.add("style", "Prefer short answers.");
  expect(await a.copy.view()).toEqual({ state: "off", status: "" });

  const setup = await a.copy.setup();
  const phrase = Redacted.value(setup.phrase!);
  expect(JSON.stringify(setup)).not.toContain(phrase);
  expect(String(setup.phrase)).not.toContain(phrase);
  expect(await a.copy.confirm(setup.pendingId!)).toEqual({
    state: "active",
    status: "Up to date.",
  });
  expect(relay.notes.size).toBe(1);

  expect((await b.copy.setup()).error).toMatch(/Restore it with your recovery phrase/);
  expect((await b.copy.unlock(Redacted.make("not the phrase"))).error).toBe(
    "This recovery phrase does not open the relay copy.",
  );
  const cancelled = await b.copy.unlock(Redacted.make(phrase));
  await b.copy.cancel(cancelled.pendingId!);
  expect((await b.copy.restore(cancelled.pendingId!)).error).toBe(
    "This step expired. Start again.",
  );
  expect((await b.copy.view()).state).toBe("off");
  expect(b.notes()).toEqual([]);
  const unlocked = await b.copy.unlock(Redacted.make(phrase));
  expect(unlocked.preview).toEqual({ restore: 1, same: 0, review: 0, upload: 0, unreadable: 0 });
  expect(b.notes()).toEqual([]);
  expect((await b.copy.restore(unlocked.pendingId!)).state).toBe("active");
  expect(b.notes()).toEqual([{ key: "style", text: "Prefer short answers.", trust: "confirmed" }]);
  b.add("tools", "Use the targeted checks.");
  await b.copy.sync();
  expect(relay.notes.size).toBe(2);

  expect(writes.length).toBeGreaterThan(0);
  for (const value of [...writes, ...secrets.values()]) {
    expect(value.length).toBe(32);
    expect(Buffer.from(value).includes(phrase)).toBe(false);
  }
  for (const file of NodeFS.readdirSync(dir))
    expect(NodeFS.readFileSync(NodePath.join(dir, file)).includes(phrase)).toBe(false);
  expect(JSON.stringify([relay.requests, targets])).not.toContain(phrase);
  expect(output.join("\n")).not.toContain(phrase);
});

it("says a full copy is full, stops writing and waits for the person to sync again", async () => {
  const { relay, delays, a } = hub();
  relay.holdAtMost(1);
  a.add("style", "One.");
  await a.copy.confirm((await a.copy.setup()).pendingId!);
  a.add("tools", "Two.");
  a.add("tone", "Three.");
  relay.requests.length = 0;
  await a.copy.sync();
  expect(await a.copy.view()).toEqual({ state: "active", status: COPY_FULL });
  expect(COPY_FULL).toBe(
    "Your private memory copy is full. Remove notes or ask an admin, then sync again.",
  );
  // The second new note is not sent once the first is refused.
  expect(relay.requests.filter(({ method }) => method === "PUT")).toHaveLength(1);
  a.copy.schedule();
  expect(delays).toEqual([]);

  // The delete is sent first, so the note that is left fits in the same sync.
  a.remove("style");
  a.remove("tone");
  await a.copy.sync();
  expect(await a.copy.view()).toEqual({ state: "active", status: "Up to date." });
  expect(relay.notes.size).toBe(1);
  a.copy.schedule();
  expect(delays).toHaveLength(1);
});

it("pauses without touching the relay and removes the copy, its key and its baseline", async () => {
  const { relay, secrets, a } = hub();
  a.add("style", "One.");
  await a.copy.confirm((await a.copy.setup()).pendingId!);
  expect(await a.copy.pause()).toMatchObject({ state: "paused" });
  relay.requests.length = 0;
  a.add("tools", "Two.");
  await a.copy.sync();
  expect(relay.requests).toEqual([]);
  expect(await a.copy.remove()).toEqual({ state: "off", status: "" });
  expect(relay.notes.size).toBe(0);
  expect(secrets.size).toBe(0);
  expect(
    a
      .notes()
      .map((n) => n.key)
      .sort(),
  ).toEqual(["style", "tools"]);
});

it("is unavailable when the relay does not offer it, and a setup step expires once used", async () => {
  const { a } = hub(false);
  expect(await a.copy.view()).toEqual({ state: "unavailable", status: "" });
  expect((await a.copy.setup()).error).toBe("This company does not offer an encrypted relay copy.");
  const other = hub();
  const setup = await other.a.copy.setup();
  await other.a.copy.cancel(setup.pendingId!);
  expect((await other.a.copy.confirm(setup.pendingId!)).error).toBe(
    "This step expired. Start again.",
  );
});
