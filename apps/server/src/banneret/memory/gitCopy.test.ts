// oxlint-disable effecttsgo/node-builtin-import -- isolated local git and SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { MEMORY_REMOTE_UNCONFIRMED, ThreadId, type MemoryGitKeyView } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { allowsPersonalRepo, syncCopy, verifyRemote, verifyRepo } from "./gitCopy.ts";
import { repoCommands } from "./repoSync.ts";
import { makeMemoryScan } from "./files.ts";
import { compileSecretPatterns } from "../safety/secretScan.ts";
import { withNotes, type NoteStore } from "./store.ts";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});
function confirm(s: NoteStore, key: string) {
  s.review(key, s.list(true).find((row) => row.key === key)!.version, { kind: "confirm" });
}
function setup() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-memory-test-"));
  dirs.push(dir);
  const url = NodePath.join(dir, "remote.git");
  NodeChildProcess.execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", url]);
  const machine = (name: string) => {
    const file = NodePath.join(dir, name);
    const open = <T>(f: (s: NoteStore) => T) => withNotes(file, "project", 123, f);
    open((s) => s.repo.configure(url, false));
    const ctx = {
      file,
      now: () => 123,
      project: "project",
      workspace: "common",
      projectFolder: "repo",
      enterprise: true,
      allowed: async () => true,
    };
    return {
      ctx,
      open,
      sync: () => syncCopy(ctx, async () => {}),
      edit: (text: string) =>
        open((s) => {
          const note = s.list(false)[0]!;
          s.review(note.key, note.version, {
            kind: note.trust === "proposed" ? "editConfirm" : "edit",
            text,
          });
        }),
    };
  };
  const a = machine("a"),
    b = machine("b");
  a.open((s) =>
    s.propose({ scope: "workspace", key: "style", text: "first", kind: "user", source: "person" }),
  );
  a.open((s) => confirm(s, "style"));
  return { a, b, url };
}
it("pushes workspace notes, pulls and keeps two edits for review", async () => {
  const { a, b, url } = setup();
  a.open((s) =>
    s.propose({
      scope: "project",
      key: "work",
      text: "private project",
      kind: "project",
      source: "person",
    }),
  );
  a.open((s) => confirm(s, "work"));
  await a.sync();
  expect(
    NodeChildProcess.execFileSync(
      "git",
      ["--git-dir", url, "ls-tree", "-r", "--name-only", "HEAD"],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n"),
  ).toEqual(["common/workspace/MEMORY.md", "common/workspace/note-style.md"]);
  await b.sync();
  expect(b.open((s) => s.read("style").text)).toBe("first");
  a.open((s) =>
    s.review("style", s.list(false).find((n) => n.key === "style")!.version, {
      kind: "edit",
      text: "left",
    }),
  );
  await a.sync();
  b.edit("right");
  await b.sync();
  expect(b.open((s) => s.list(false)[0])).toMatchObject({
    text: "right",
    trust: "proposed",
    alternative: "left",
  });
  b.edit("chosen");
  await b.sync();
  await a.sync();
  expect(a.open((s) => s.read("style").text)).toBe("chosen");
});
it("keeps an unreviewed replacement local without deleting the confirmed copy", async () => {
  const { a, b, url } = setup();
  await a.sync();
  const head = gitOut(url, "rev-parse", "HEAD");
  a.open((s) => {
    s.review("style", s.list(false)[0]!.version, { kind: "remove" });
    s.propose({
      scope: "workspace",
      key: "style",
      text: "pending replacement",
      kind: "user",
      source: "person",
    });
  });
  await a.sync();
  expect(gitOut(url, "rev-parse", "HEAD")).toBe(head);
  expect(everyObject(url)).not.toContain("pending replacement");
  await b.sync();
  expect(b.open((s) => s.read("style").text)).toBe("first");
  a.open((s) => confirm(s, "style"));
  await a.sync();
  await b.sync();
  expect(b.open((s) => s.read("style").text)).toBe("pending replacement");
});

it("preserves a remote edit after local deletion", async () => {
  const { a, b } = setup();
  await a.sync();
  await b.sync();
  b.open((s) => s.review("style", s.list(false)[0]!.version, { kind: "remove" }));
  a.edit("edited");
  await a.sync();
  await b.sync();
  expect(b.open((s) => s.list(false)[0])).toMatchObject({ text: "edited", trust: "proposed" });
  b.open((s) => s.review("style", s.list(false)[0]!.version, { kind: "dismiss" }));
  await b.sync();
  await a.sync();
  expect(a.open((s) => s.list(false))).toEqual([]);
});
it("refuses a public repo and company opt-out before git access", async () => {
  await expect(
    verifyRepo("https://github.com/owner/memory", async () => ({
      visibility: "PUBLIC",
      owner: "owner",
      login: "owner",
    })),
  ).rejects.toThrow("private");
  const { a } = setup();
  expect(allowsPersonalRepo({})).toBe(true);
  await expect(
    syncCopy(
      { ...a.ctx, allowed: async () => allowsPersonalRepo({ memory: { personalRepo: false } }) },
      async () => {
        throw new Error("unexpected git access");
      },
    ),
  ).rejects.toThrow("disabled");
});

it("leaves a flagged secret local while copying other allowed notes", async () => {
  const { a, url } = setup();
  const fixture = ["fixture", "0000"].join("-");
  a.open((s) => {
    s.flag("style", fixture);
    s.propose({
      scope: "project",
      key: "safe",
      source: "person",
      text: "ordinary",
      kind: "reference",
    });
    confirm(s, "safe");
    s.repo.configure(url, true);
  });
  const scan = makeMemoryScan(
    compileSecretPatterns([{ id: "fixture", pattern: fixture, ignoreCase: false }]),
  );
  const status = await syncCopy({ ...a.ctx, scan: async () => scan }, async () => {});
  expect(status).toContain("token, password or private key");
  const files = NodeChildProcess.execFileSync(
    "git",
    ["--git-dir", url, "ls-tree", "-r", "--name-only", "HEAD"],
    { encoding: "utf8" },
  );
  expect(files).toContain("common/project/repo/note-safe.md");
  expect(files).not.toContain("common/workspace/note-style.md");
  expect(a.open((s) => s.read("style").trust)).toBe("disputed");
});

it("keeps a newly matched key out of the git copy status", async () => {
  const { a } = setup();
  const key = ["fixture", "0000"].join("-");
  a.open((s) =>
    s.propose({ scope: "workspace", key, text: "A note", kind: "user", source: "person" }),
  );
  const scan = makeMemoryScan(
    compileSecretPatterns([{ id: "fixture", pattern: key, ignoreCase: false }]),
  );
  const status = await syncCopy({ ...a.ctx, scan: async () => scan }, async () => {});
  expect(status).toContain("token, password or private key");
  expect(status).not.toContain(key);
});

it("syncs Personal notes between the person's own machines through their own repository", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-personal-test-"));
  dirs.push(dir);
  const url = NodePath.join(dir, "remote.git");
  NodeChildProcess.execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", url]);
  const machine = (name: string) => {
    const file = NodePath.join(dir, name);
    const personalFile = NodePath.join(dir, name + "-personal");
    const open = <T>(f: (s: NoteStore) => T) => withNotes(file, "project", 123, f);
    const own = <T>(f: (s: NoteStore) => T) =>
      withNotes(personalFile, "", 123, f, undefined, true, undefined, undefined, true);
    open((s) => s.repo.configure(url, false));
    const ctx = {
      file,
      personalFile,
      now: () => 123,
      project: "project",
      workspace: "common",
      projectFolder: "repo",
      enterprise: false,
      allowed: async () => true,
    };
    return { own, open, sync: () => syncCopy(ctx, async () => {}) };
  };
  const a = machine("a");
  const b = machine("b");
  a.own((s) => {
    s.propose({
      scope: "personal",
      key: "plain",
      text: "Plain language.",
      kind: "feedback",
      source: "me",
    });
  });
  await a.sync();
  expect(everyObject(url)).not.toContain("Plain language.");
  expect(everyObject(url)).not.toContain("note-plain.md");
  await b.sync();
  expect(b.own((s) => s.list(false))).toEqual([]);
  a.own((s) => {
    s.review("plain", s.list(true)[0]!.version, { kind: "confirm" });
  });
  await a.sync();
  const files = NodeChildProcess.execFileSync(
    "git",
    ["--git-dir", url, "ls-tree", "-r", "--name-only", "HEAD"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
  // Personal sits in a folder of its own, outside any workspace's.
  expect(files).toEqual(["personal/MEMORY.md", "personal/note-plain.md"]);
  await b.sync();
  // Confirmation is preserved, and neither workspace store contains the note.
  expect(b.own((s) => s.list(true))).toEqual([]);
  expect(a.open((s) => s.list(false))).toEqual([]);
  expect(b.own((s) => s.list(false).map((n) => [n.key, n.scope]))).toEqual([["plain", "personal"]]);
  expect(b.open((s) => s.list(false))).toEqual([]);
});

it("never copies a candidate or a queued proposal to the person's repository", async () => {
  const { a, url } = setup();
  a.open((s) => {
    s.raiseCandidate({
      holder: "orchestrator",
      proposal: {
        key: "held-idea",
        text: "A held candidate nobody confirmed.",
        kind: "feedback",
        scope: "workspace",
        source: "chat",
      },
      chain: [{ role: "chat", threadId: "chat-1", title: "A chat" }],
      projectId: "project",
    });
  });
  await a.sync();
  const files = NodeChildProcess.execFileSync(
    "git",
    ["--git-dir", url, "ls-tree", "-r", "--name-only", "HEAD"],
    { encoding: "utf8" },
  );
  expect(files).not.toContain("held-idea");
  const history = NodeChildProcess.execFileSync("git", ["--git-dir", url, "log", "-p", "--all"], {
    encoding: "utf8",
  });
  expect(history).not.toContain("held candidate");
});

const threadId = ThreadId.make("thread");
const idle = () => new Promise<void>(() => {});
const gitOut = (url: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["--git-dir", url, ...args], { encoding: "utf8" });
const files = (url: string) =>
  gitOut(url, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n");
/** Every object the remote holds, in any commit: file contents, file names and commit messages. */
const everyObject = (url: string) => gitOut(url, "cat-file", "--batch-all-objects", "--batch");

function hub(machine: { ctx: Parameters<typeof syncCopy>[0] }) {
  const keys = new Map<string, Uint8Array>();
  const repo = repoCommands(
    {
      ...machine.ctx,
      delay: idle,
      keys: {
        get: async (salt) => keys.get(salt),
        set: async ({ salt, key }) => void keys.set(salt, key),
        remove: async (salt) => void keys.delete(salt),
      },
    },
    async () => {},
  );
  const newKey = async (action: "setup" | "rotate") => {
    const view = await repo.key({ threadId, action });
    const done = await repo.key({
      threadId,
      action: "confirm",
      pendingId: view.pendingId!,
      acknowledged: true,
    });
    expect(done).toMatchObject({ state: "on", status: "Memory synced." });
    return Redacted.value(view.phrase!);
  };
  const unlock = (phrase: string): Promise<MemoryGitKeyView> =>
    repo.key({ threadId, action: "unlock", phrase: Redacted.make(phrase) });
  return { ...repo, keys, newKey, unlock };
}

it("never gives an encrypted copy's remote any plaintext, and restores it with the phrase", async () => {
  const { a, b, url } = setup();
  const personalFile = a.ctx.file + "-personal";
  withNotes(
    personalFile,
    "",
    123,
    (s) => {
      s.propose({
        scope: "personal",
        key: "umber-habit",
        text: "teal preference",
        kind: "feedback",
        source: "me",
      });
      confirm(s, "umber-habit");
    },
    undefined,
    true,
    undefined,
    undefined,
    true,
  );
  const A = hub({ ctx: { ...a.ctx, personalFile } });
  const B = hub(b);
  const phrase = await A.newKey("setup");
  a.open((s) => {
    s.repo.configure(url, true);
    s.propose({
      scope: "project",
      key: "quartz-plan",
      text: "violet launch notes",
      kind: "project",
      source: "person",
    });
    confirm(s, "quartz-plan");
  });
  await A.sync();
  a.open((s) =>
    s.review("style", s.list(false).find((n) => n.key === "style")!.version, {
      kind: "edit",
      text: "amber second draft",
    }),
  );
  await A.sync();

  const stored = everyObject(url);
  for (const secret of [
    "style",
    "first",
    "amber",
    "quartz-plan",
    "violet",
    "umber",
    "teal",
    phrase,
  ])
    expect(stored).not.toContain(secret);
  expect(files(url).filter((path) => path.endsWith(".md"))).toEqual([]);
  expect(files(url).some((path) => path.startsWith("personal/"))).toBe(true);

  const head = gitOut(url, "rev-parse", "HEAD");
  expect((await B.unlock("wrong-phrase")).error).toContain("does not open");
  expect(b.open((s) => s.list(false))).toEqual([]);
  b.open((s) => s.repo.configure(url, true));
  expect(await B.unlock(phrase)).toMatchObject({ state: "on", status: "Memory synced." });
  expect(b.open((s) => [s.read("style").text, s.read("quartz-plan").text])).toEqual([
    "amber second draft",
    "violet launch notes",
  ]);
  expect(gitOut(url, "rev-parse", "HEAD")).toBe(head);
});

it("encrypts an existing copy and keeps a machine without the phrase from writing to it", async () => {
  const { a, b, url } = setup();
  const A = hub(a);
  const B = hub(b);
  await A.sync();
  await B.sync();
  await A.newKey("setup");
  expect(files(url)).toEqual([
    "banneret-encryption.json",
    expect.stringMatching(/^common\/workspace\/note-[a-f0-9]{32}\.sealed$/),
  ]);

  const head = gitOut(url, "rev-parse", "HEAD");
  b.edit("typed on the other machine");
  expect(await B.sync()).toContain("Unlock it with its recovery phrase");
  expect(await B.key({ threadId, action: "read" })).toMatchObject({ state: "locked" });
  expect(b.open((s) => s.read("style").text)).toBe("typed on the other machine");
  expect(gitOut(url, "rev-parse", "HEAD")).toBe(head);

  // A repository that loses its marker is never taken as permission to write plaintext.
  gitOut(url, "update-ref", "HEAD", gitOut(url, "rev-parse", "HEAD~1").trim());
  expect(await B.sync()).toContain("not encrypted");
  expect(everyObject(url)).not.toContain("typed on the other machine");
  expect(await B.key({ threadId, action: "read" })).toMatchObject({ stopped: "missing" });
  // Setting up again is what starts copying again, encrypted.
  await B.newKey("setup");
  expect(await B.key({ threadId, action: "read" })).not.toHaveProperty("stopped");
  expect(everyObject(url)).not.toContain("typed on the other machine");
});

it("says copying stopped when a newer Hub encrypted the repository", async () => {
  const { a, url } = setup();
  const A = hub(a);
  await A.newKey("setup");
  const checkout = url + "-checkout";
  NodeChildProcess.execFileSync("git", ["clone", "--quiet", url, checkout]);
  NodeFS.writeFileSync(NodePath.join(checkout, "banneret-encryption.json"), '{"version":2}');
  for (const args of [
    ["commit", "--quiet", "-am", "newer"],
    ["push", "--quiet"],
  ])
    NodeChildProcess.execFileSync("git", [
      "-C",
      checkout,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@localhost",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]);
  const head = gitOut(url, "rev-parse", "HEAD");

  expect(await A.sync()).toContain("Update Banneret Hub");
  expect(await A.key({ threadId, action: "read" })).toMatchObject({ stopped: "newer" });
  expect(gitOut(url, "rev-parse", "HEAD")).toBe(head);
});

it("rotates the key: the old phrase stops working and other machines wait for the new one", async () => {
  const { a, b, url } = setup();
  const A = hub(a);
  const B = hub(b);
  const old = await A.newKey("setup");
  await B.unlock(old);
  const before = files(url);

  const next = await A.newKey("rotate");
  expect(files(url)).toHaveLength(before.length);
  expect(files(url)[1]).not.toBe(before[1]);
  const head = gitOut(url, "rev-parse", "HEAD");
  b.edit("written before unlocking again");
  expect(await B.sync()).toContain("Unlock it with its recovery phrase");
  expect((await B.unlock(old)).error).toContain("does not open");
  expect(gitOut(url, "rev-parse", "HEAD")).toBe(head);
  // Both machines have dropped the old key.
  expect([A.keys.size, B.keys.size]).toEqual([1, 0]);

  expect(await B.unlock(next)).toMatchObject({ state: "on", status: "Memory synced." });
  await A.sync();
  expect(a.open((s) => s.read("style").text)).toBe("written before unlocking again");
  expect(everyObject(url)).not.toContain("written before unlocking again");
});

it("changes nothing when an encrypted file was altered", async () => {
  const { a, b, url } = setup();
  const A = hub(a);
  const B = hub(b);
  await B.unlock(await A.newKey("setup"));
  a.edit("newer text");
  await A.sync();
  const checkout = url + "-checkout";
  NodeChildProcess.execFileSync("git", ["clone", "--quiet", url, checkout]);
  const path = NodePath.join(checkout, files(url)[1]!);
  const envelope = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  const swapped = envelope.ciphertext.startsWith("A") ? "B" : "A";
  NodeFS.writeFileSync(
    path,
    JSON.stringify({ ...envelope, ciphertext: swapped + envelope.ciphertext.slice(1) }),
  );
  const inCheckout = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", [
      "-C",
      checkout,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@localhost",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]);
  inCheckout("commit", "--quiet", "-am", "alter");
  inCheckout("push", "--quiet");

  expect(await B.sync()).toContain("changed or damaged");
  expect(await B.key({ threadId, action: "read" })).toMatchObject({ stopped: "altered" });
  expect(b.open((s) => s.read("style").text)).toBe("first");
});

it("asks the person before copying to a remote it cannot check", async () => {
  const { a, url } = setup();
  const repo = repoCommands({ ...a.ctx, delay: idle });
  const gitlab = "https://gitlab.com/someone/memory.git";
  await expect(repo.configure(gitlab, false)).rejects.toThrow(MEMORY_REMOTE_UNCONFIRMED);
  expect(a.open((s) => s.repo.setting().url)).toBe(url);
  // A saved address without the confirmation is refused before Git runs.
  a.open((s) => s.repo.configure(gitlab, false));
  await expect(syncCopy(a.ctx)).rejects.toThrow(MEMORY_REMOTE_UNCONFIRMED);
  await repo.configure(gitlab, false, true);
  await repo.configure(gitlab, true);
  await expect(repo.configure("git@gitlab.com:someone/other.git", false)).rejects.toThrow(
    MEMORY_REMOTE_UNCONFIRMED,
  );
});

it("accepts only HTTPS and SSH remotes, and a confirmation never skips the GitHub check", async () => {
  const lookup = async () => ({ visibility: "PUBLIC", owner: "owner", login: "owner" });
  for (const url of [
    "https://github.com/owner/memory",
    "https://GitHub.com./owner/memory",
    "git@github.com:owner/memory.git",
    "ssh://git@ssh.github.com:443/owner/memory.git",
  ])
    await expect(verifyRemote(url, true, lookup)).rejects.toThrow("private");
  for (const url of [
    "ext::sh -c id",
    "/srv/memory.git",
    "file:///srv/memory.git",
    "http://gitlab.com/someone/memory",
    "https://someone:password@gitlab.com/someone/memory",
    "https://github%2Ecom/owner/memory",
    "https://gitlab.com\\@github.com/owner/memory",
    "ssh://-oProxyCommand=id/memory",
  ])
    await expect(verifyRemote(url, true, lookup)).rejects.toThrow("HTTPS or SSH");
  for (const url of [
    "https://gitlab.com/someone/memory.git",
    "git@gitlab.com:group/memory.git",
    "ssh://git@git.example.org:2222/someone/memory.git",
  ])
    await expect(verifyRemote(url, true, lookup)).resolves.toBeUndefined();
});

/** The wait before a copy, which passes only when the test says so. */
function fakeWait() {
  const waiting: Array<() => void> = [];
  return {
    waiting,
    delay: () => new Promise<void>((resolve) => void waiting.push(resolve)),
    pass: () => waiting.splice(0).forEach((resolve) => resolve()),
  };
}
const owed = (machine: ReturnType<typeof setup>["a"]) =>
  machine.open((s) => s.repo.owed("project"));

it("makes a copy that was still waiting when the Hub stopped", async () => {
  const { a } = setup();
  // The Hub stops inside the wait, so this copy's timer never fires.
  repoCommands({ ...a.ctx, delay: idle }, async () => {}).schedule();
  expect(owed(a)).toBe(1);

  vi.resetModules();
  const restarted = await import("./repoSync.ts");
  const wait = fakeWait();
  const repo = restarted.repoCommands({ ...a.ctx, delay: wait.delay }, async () => {});
  repo.resume();
  repo.resume();
  expect(wait.waiting).toHaveLength(1);
  expect(a.open((s) => s.repo.setting().status)).toBe("");

  wait.pass();
  await expect.poll(() => owed(a), { timeout: 10_000 }).toBeUndefined();
  expect(a.open((s) => s.repo.setting().status)).toBe("Memory synced.");
});

it("still owes a change made while a copy ran, and not one whose copy failed", async () => {
  const { a } = setup();
  let changeAgain = true;
  const repo = repoCommands({ ...a.ctx, delay: idle }, async () => {
    if (!changeAgain) return;
    changeAgain = false;
    repo.schedule();
  });
  repo.schedule();
  await repo.sync();
  expect(owed(a)).toBe(2);

  await repoCommands({ ...a.ctx, delay: idle, allowed: async () => false }).sync();
  expect(owed(a)).toBeUndefined();
});

it.each(["local", "repository"])(
  "keeps the %s note's path and provider limits after a conflict",
  async (choice) => {
    const { a, b } = setup();
    const write = (machine: typeof a, provider: string) =>
      machine.open((s) => {
        const old = s.list(false)[0];
        if (old) s.review("style", old.version, { kind: "remove" });
        s.propose({
          scope: "workspace",
          key: "style",
          text: provider + " instructions",
          kind: "feedback",
          source: "person",
          providers: [provider],
          pathGlobs: [provider + "/**"],
        });
        s.review("style", s.list(true)[0]!.version, { kind: "confirm" });
      });
    write(a, "claudeAgent");
    write(b, "codex");
    await a.sync();
    await b.sync();
    const selected = choice === "local" ? "codex" : "claudeAgent";
    b.open((s) => {
      const note = s.list(true)[0]!;
      expect(note).toMatchObject({
        text: "codex instructions",
        alternative: "claudeAgent instructions",
      });
      s.review(
        "style",
        note.version,
        choice === "local" ? { kind: "confirm" } : { kind: "editConfirm", text: note.alternative! },
      );
    });
    await b.sync();
    await a.sync();
    for (const m of [a, b])
      m.open((s) => {
        expect(s.read("style").text).toBe(selected + " instructions");
        expect(s.scopeFor("style")).toEqual({
          providers: [selected],
          pathGlobs: [selected + "/**"],
        });
      });
  },
);
