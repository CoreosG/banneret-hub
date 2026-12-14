// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- git plumbing uses a temporary object database; the credential lookup pins GitHub and refuses redirects.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import {
  MEMORY_REMOTE_UNCONFIRMED,
  MEMORY_SYNCED,
  type MemoryCopyEnvelope,
} from "@t3tools/contracts";
import { formatNote, parseNote, scanMemory, isMemoryFileError, type MemoryScan } from "./files.ts";
import {
  GIT_COPY_MARKER,
  SEALED_NOTE_NAME,
  openNoteFile,
  opensMarker,
  parseMarker,
  sealMarker,
  sealNoteFile,
  sealedNotePath,
} from "./gitCopyCrypto.ts";
import type { CopyKey } from "./relayCopy.ts";
import { withNotes, type NoteStore } from "./store.ts";

const PLAIN_NOTE_NAME = /^note-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
/** The files the Hub itself writes: notes and indexes in a workspace, project or personal folder. */
const HUB_FILE = /^(personal|[^/]+\/workspace|[^/]+\/project\/[^/]+)\/(MEMORY\.md|note-[^/]+)$/;
const INDEX_MARK = "<!-- Banneret index -->";
export const COPY_LOCKED =
  "This copy is encrypted. Unlock it with its recovery phrase to sync on this machine.";
export const COPY_UNENCRYPTED =
  "This repository is not encrypted. Set up encryption for it, or clear the address and save to start again.";

const hash = (s: string | undefined) =>
  s === undefined ? "" : NodeCrypto.createHash("sha256").update(s).digest("hex");
function command(bin: string, args: string[], cwd?: string, input?: string): Promise<string> {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
  } as NodeJS.ProcessEnv;
  for (const name of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_WORK_TREE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ])
    delete env[name];
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      bin,
      args,
      {
        cwd,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        timeout: 60000,
        env,
      },
      (err, out) =>
        err
          ? reject(
              new Error(
                "Git copy failed. Check your login, repository access and connection, then retry.",
              ),
            )
          : resolve(out),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

export function allowsPersonalRepo(capabilities: unknown) {
  if (!capabilities || typeof capabilities !== "object") return false;
  if (!("memory" in capabilities)) return true;
  const memory = capabilities.memory;
  return Boolean(
    memory &&
    typeof memory === "object" &&
    (!("personalRepo" in memory) || memory.personalRepo === true),
  );
}

async function repositoryVisibility(repo: string) {
  const [owner, name] = repo.split("/");
  const query =
    "query($owner:String!,$name:String!){viewer{login} repository(owner:$owner,name:$name){visibility owner{login}}}";
  let response: string;
  try {
    response = await command("gh", [
      "api",
      "--hostname",
      "github.com",
      "graphql",
      "-f",
      "query=" + query,
      "-f",
      "owner=" + owner,
      "-f",
      "name=" + name,
    ]);
  } catch {
    const entry = await command(
      "git",
      ["credential", "fill"],
      undefined,
      "protocol=https\nhost=github.com\npath=" + repo + ".git\n\n",
    );
    const token = /^password=(.+)$/m.exec(entry)?.[1];
    if (!token) throw new Error("Sign in to GitHub with gh or a Git credential helper.");
    const result = await fetch("https://api.github.com/graphql", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { owner, name } }),
    });
    response = await result.text();
  }
  const data = JSON.parse(response)?.data;
  return {
    visibility: String(data?.repository?.visibility ?? ""),
    owner: String(data?.repository?.owner?.login ?? ""),
    login: String(data?.viewer?.login ?? ""),
  };
}
export async function verifyRepo(url: string, lookup = repositoryVisibility) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  if (!match || match[1]!.split("/").some((x) => x === "." || x === ".."))
    throw new Error("Enter the HTTPS URL of a private GitHub repository you own.");
  const { visibility, owner, login } = await lookup(match[1]!);
  if (visibility !== "PRIVATE" || !login || login !== owner)
    throw new Error("Git copy requires a private repository you own.");
}

/**
 * HTTPS and SSH only: other Git transports can run commands. Deliberately stricter than a URL
 * parser, so the host checked here is the host Git connects to.
 */
function remoteHost(url: string) {
  const match =
    /^(?:https|ssh):\/\/(?:\w[\w.-]*@)?([a-z0-9][a-z0-9.-]*)(?::\d{1,5})?\/[\w.~%/-]+$/i.exec(
      url,
    ) ?? /^\w[\w.-]*@([a-z0-9][a-z0-9.-]*):(?!\/\/)[\w.~%/-]+$/i.exec(url);
  return match?.[1]!.toLowerCase().replace(/\.+$/, "");
}

/** Whether a provider plugin says a remote is private; null when none can say. */
type PrivacyCheck = (url: string) => Promise<boolean | null>;

/**
 * A GitHub remote must pass GitHub's own check. Elsewhere a provider plugin answers, and when none
 * can, the person has to say the repository is private before anything is copied to it.
 */
export async function verifyRemote(
  url: string,
  confirmed: boolean,
  lookup = repositoryVisibility,
  plugin: PrivacyCheck = async () => null,
) {
  const host = remoteHost(url);
  if (!host) throw new Error("Enter the HTTPS or SSH address of a private Git repository.");
  if (host === "github.com" || host.endsWith(".github.com")) return verifyRepo(url, lookup);
  const isPrivate = await plugin(url);
  if (isPrivate === false) throw new Error("Git copy requires a private repository.");
  if (!isPrivate && !confirmed) throw new Error(MEMORY_REMOTE_UNCONFIRMED);
}
export type VerifyRemote = (url: string, confirmed: boolean) => Promise<void>;
/** `verifyRemote` with the copy's provider plugins. */
export const remoteVerifier =
  (ctx: Pick<CopyContext, "privacyCheck">): VerifyRemote =>
  (url, confirmed) =>
    verifyRemote(url, confirmed, undefined, ctx.privacyCheck);

/** Where this note store keeps encrypted copy keys, by salt. The recovery phrase is never kept. */
export interface CopyKeys {
  get: (salt: string) => Promise<Uint8Array | undefined>;
  set: (copyKey: CopyKey) => Promise<void>;
  remove: (salt: string) => Promise<void>;
}

export interface CopyContext {
  scan?: () => Promise<MemoryScan>;
  file: string;
  /** The person's own Personal store. It syncs through their own repository, never a company's copy. */
  personalFile?: string | undefined;
  now: () => number;
  project: string;
  workspace: string;
  projectFolder: string;
  enterprise: boolean;
  allowed: () => Promise<boolean>;
  /** Without it this Hub cannot read or write an encrypted copy. */
  keys?: CopyKeys | undefined;
  /** A company workspace's provider plugins, asked about a remote outside GitHub. */
  privacyCheck?: PrivacyCheck | undefined;
}

/** The saved destination, and a check that it is still saved, allowed and private. */
export function copyGate(ctx: CopyContext, verify: VerifyRemote = remoteVerifier(ctx)) {
  const open = <T>(f: (s: NoteStore) => T) => withNotes(ctx.file, ctx.project, ctx.now(), f);
  const { url, projects } = open((s) => s.repo.setting());
  const check = async () => {
    const current = open((s) => s.repo.setting());
    if (current.url !== url || current.projects !== projects || !(await ctx.allowed()))
      throw new Error("Git copy is disabled for this workspace.");
    await verify(
      url,
      open((s) => s.repo.confirmedPrivate(url)),
    );
  };
  return { url, projects, check };
}

interface Remote {
  /** Present when the repository is encrypted. */
  marker: MemoryCopyEnvelope | undefined;
  /** The entries of a folder or file; every file in the repository without a path. */
  list: (path?: string) => Promise<{ path: string; oid: string; file: boolean }[]>;
  read: (oid: string) => Promise<string>;
  write: (path: string, content: string) => Promise<void>;
  remove: (path: string) => Promise<void>;
  /** One commit on the default branch. Never forced: losing a race changes nothing. */
  publish: (message: string) => Promise<void>;
}

/** A temporary bare clone: files are read from and staged into its object database only. */
async function withClone<T>(url: string, run: (remote: Remote) => Promise<T>) {
  const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-memory-"));
  const git = (args: string[], input?: string) =>
    command(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "http.followRedirects=false",
        "-c",
        "user.name=Banneret Hub",
        "-c",
        "user.email=memory@localhost",
        ...(url.startsWith("https://github.com/")
          ? ["-c", "credential.https://github.com.helper=!gh auth git-credential"]
          : []),
        ...args,
      ],
      tmp,
      input,
    );
  try {
    await git(["clone", "--bare", "--single-branch", "--depth=1", "--", url, "."]);
    const ref = (await git(["symbolic-ref", "HEAD"])).trim();
    const head = (await git(["for-each-ref", "--format=%(objectname)", ref])).trim();
    if (head) await git(["read-tree", head]);
    const list: Remote["list"] = async (path) => {
      if (!head) return [];
      const out = await git(["ls-tree", "-z", ...(path ? [head, "--", path] : ["-r", head])]);
      return out
        .split("\0")
        .filter(Boolean)
        .map((entry) => {
          const [info = "", name = ""] = entry.split("\t");
          const [mode, type, oid = ""] = info.split(" ");
          return { path: name, oid, file: mode === "100644" && type === "blob" };
        });
    };
    const read = (oid: string) => git(["cat-file", "blob", oid]);
    const [marker] = await list(GIT_COPY_MARKER);
    return await run({
      marker: marker ? parseMarker(await read(marker.oid)) : undefined,
      list,
      read,
      write: async (path, content) => {
        const oid = (await git(["hash-object", "-w", "--stdin"], content)).trim();
        await git(["update-index", "--add", "--cacheinfo", "100644", oid, path]);
      },
      remove: async (path) => {
        await git(["update-index", "--index-info"], "0 " + "0".repeat(40) + "\t" + path + "\n");
      },
      publish: async (message) => {
        const tree = (await git(["write-tree"])).trim();
        const commit = (
          await git(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message])
        ).trim();
        await git(["push", "origin", commit + ":" + ref]);
      },
    });
  } finally {
    await NodeFSP.rm(tmp, { recursive: true, force: true });
  }
}

export const readCopyMarker = (url: string) => withClone(url, async (remote) => remote.marker);

export async function heldCopyKey(ctx: CopyContext, marker: MemoryCopyEnvelope) {
  const key = await ctx.keys?.get(marker.salt);
  const copyKey = key && { salt: marker.salt, key };
  return copyKey && opensMarker(copyKey, marker) ? copyKey : undefined;
}

/** A folder's notes as plaintext by key. Throws before returning anything it cannot authenticate. */
async function readFolder(remote: Remote, folder: string, copyKey: CopyKey | undefined) {
  const notes = new Map<string, string>();
  for (const entry of await remote.list(folder + "/")) {
    const name = entry.path.slice(folder.length + 1);
    if (!name.startsWith("note-")) continue;
    if (copyKey && PLAIN_NOTE_NAME.test(name))
      throw new Error(
        "The encrypted copy holds an unencrypted note. Change the recovery phrase to encrypt it, then sync again.",
      );
    if (!entry.file || !(copyKey ? SEALED_NOTE_NAME : PLAIN_NOTE_NAME).test(name))
      throw new Error("Invalid file in the memory folder.");
    const content = await remote.read(entry.oid);
    if (!copyKey) notes.set(name.slice(5, -3), content);
    else {
      const { key, plaintext } = openNoteFile(copyKey, folder, name, content);
      notes.set(key, plaintext);
    }
  }
  return notes;
}

/**
 * Encrypt every note in the repository under `to`, in one commit. `from` is the key the repository
 * holds now; undefined for a plaintext one. Earlier commits keep what they already held.
 */
export async function resealCopy(
  ctx: CopyContext,
  to: CopyKey,
  from: CopyKey | undefined,
  verify?: VerifyRemote,
) {
  const { url, check } = copyGate(ctx, verify);
  await check();
  await withClone(url, async (remote) => {
    if (remote.marker?.salt !== from?.salt || (from && !opensMarker(from, remote.marker!)))
      throw new Error("The repository changed. Start again.");
    const notes = new Map<string, { folder: string; key: string; plaintext: string }>();
    const replaced: string[] = [];
    for (const entry of await remote.list()) {
      const [, folder, name] = HUB_FILE.exec(entry.path) ?? [];
      if (!folder || !name || !entry.file) continue;
      const content = await remote.read(entry.oid);
      if (name === "MEMORY.md") {
        // The index names every note, so an encrypted copy has none.
        if (content.includes(INDEX_MARK)) replaced.push(entry.path);
        continue;
      }
      if (from && SEALED_NOTE_NAME.test(name)) {
        const note = openNoteFile(from, folder, name, content);
        notes.set(JSON.stringify([folder, note.key]), { folder, ...note });
      } else if (PLAIN_NOTE_NAME.test(name)) {
        const key = name.slice(5, -3);
        const id = JSON.stringify([folder, key]);
        if (!notes.has(id)) notes.set(id, { folder, key, plaintext: content });
      } else throw new Error("Invalid file in the memory folder.");
      replaced.push(entry.path);
    }
    for (const path of replaced) await remote.remove(path);
    for (const { folder, key, plaintext } of notes.values()) {
      const sealed = sealNoteFile(to, folder, key, plaintext);
      await remote.write(sealed.path, sealed.content);
    }
    await remote.write(GIT_COPY_MARKER, sealMarker(to));
    await check();
    await remote.publish(from ? "memory: change copy key" : "memory: encrypt copy");
  });
}

export async function syncCopy(ctx: CopyContext, verify?: VerifyRemote) {
  const scan = (await ctx.scan?.()) ?? scanMemory;
  const open = <T>(f: (s: NoteStore) => T) =>
    withNotes(ctx.file, ctx.project, ctx.now(), f, undefined, true, scan);
  const openPersonal = <T>(f: (s: NoteStore) => T) =>
    withNotes(ctx.personalFile!, "", ctx.now(), f, undefined, true, scan, undefined, true);
  const { url, projects, check } = copyGate(ctx, verify);
  if (!url) return "Choose a private repository in Memory settings.";
  await check();
  return withClone(url, async (repository) => {
    const { marker } = repository;
    const required = open((s) => s.repo.encryption());
    // Plaintext goes only to a repository with no marker that this store never saw encrypted.
    if (!marker && required) throw new Error(COPY_UNENCRYPTED);
    if (marker) open((s) => s.repo.encrypt(marker.salt));
    const copyKey = marker && (await heldCopyKey(ctx, marker));
    if (marker && !copyKey) {
      // The key changed elsewhere. Forget the old one so a rolled-back repository is not accepted.
      if (required && required !== marker.salt) await ctx.keys?.remove(required);
      throw new Error(COPY_LOCKED);
    }
    const issues = new Set<string>();
    let dirty = false;
    const records: { folder: string; key: string; digest: string; personal: boolean }[] = [];
    const scopes = ctx.personalFile
      ? (["workspace", "project", "personal"] as const)
      : (["workspace", "project"] as const);
    // Every remote file is read and authenticated before any local note changes.
    const folders = [];
    for (const scope of scopes) {
      if (scope === "project" && ctx.enterprise && !projects) continue;
      // Personal notes sit in a folder of their own, outside any workspace's.
      const folder =
        scope === "personal"
          ? "personal"
          : ctx.workspace + "/" + (scope === "workspace" ? scope : "project/" + ctx.projectFolder);
      folders.push({ scope, folder, blobs: await readFolder(repository, folder, copyKey) });
    }
    for (const { scope, folder, blobs } of folders) {
      const store = scope === "personal" ? openPersonal : open;
      const updates = store((s) => {
        const base = s.repo.baseline(url, folder);
        const notes = new Map(
          s
            .list(false)
            .filter((n) => n.scope === scope)
            .map((n) => [n.key, n]),
        );
        const changes = new Map<string, string | undefined>();
        for (const key of new Set([...notes.keys(), ...blobs.keys(), ...base.keys()])) {
          const row = notes.get(key);
          const stored = row ? s.read(key) : undefined;
          const local = stored ? formatNote({ ...stored, ...s.scopeFor(key) }) : undefined;
          const remote = blobs.get(key);
          try {
            scan(key);
            if (local) scan(local);
            if (remote) scan(remote);
          } catch (e) {
            if (!isMemoryFileError(e)) throw e;
            issues.add(e.message);
            continue;
          }
          const prior = base.get(key);
          if (s.repo.pending(key)) {
            issues.add("Review the proposal for " + key + ".");
            continue;
          }
          // A local proposal is neither a publishable note nor a deletion of a previous copy.
          // Leave both sides and the baseline alone until the person reviews it.
          if (stored && stored.confirmedAt === null) continue;
          const l = hash(local),
            r = hash(remote);
          if (l === r) {
            s.repo.remember(url, folder, key, l, r);
            continue;
          }
          if (r === (prior?.remote ?? "")) {
            if (l !== (prior?.local ?? "")) changes.set(key, local);
            continue;
          }
          const parsed = remote ? parseNote("note-" + key + ".md", remote, scan) : undefined;
          const incoming = parsed?.note;
          if (incoming && (incoming.key !== key || incoming.scope !== scope))
            throw new Error("A remote note has an invalid key or scope.");
          const conflict = l !== (prior?.local ?? "");
          if (row) s.review(key, row.version, { kind: "remove" });
          if (conflict || incoming) {
            const note =
              incoming ?? (local ? parseNote("note-" + key + ".md", local, scan).note : undefined);
            if (!note) throw new Error("Missing conflict text.");
            s.propose({
              ...note,
              text: conflict ? (row?.text ?? note.text) : note.text,
              why: conflict
                ? row && incoming
                  ? "Both copies changed. Choose the text to keep."
                  : "Git conflict. One copy was deleted. Confirm to keep the edited text or dismiss to delete."
                : "Copied from your private repository.",
            });
            if (conflict) {
              s.repo.conflict(key, row && incoming ? incoming.text : null);
              issues.add("Review the proposal for " + key + ".");
            }
            if (!conflict && parsed) s.repo.restore(key, parsed.meta);
            s.repo.remember(
              url,
              folder,
              key,
              conflict ? "unresolved" : hash(formatNote({ ...s.read(key), ...s.scopeFor(key) })),
              r,
            );
          } else s.repo.remember(url, folder, key, "", "");
        }
        return changes;
      });
      for (const [key, value] of updates) {
        if (value !== undefined) scan(value);
        if (copyKey) {
          if (value === undefined) await repository.remove(sealedNotePath(copyKey, folder, key));
          else {
            const sealed = sealNoteFile(copyKey, folder, key, value);
            await repository.write(sealed.path, sealed.content);
          }
        } else {
          const path = folder + "/note-" + key + ".md";
          if (value === undefined) await repository.remove(path);
          else await repository.write(path, value);
        }
        if (value === undefined) blobs.delete(key);
        else blobs.set(key, value);
        records.push({ folder, key, digest: hash(value), personal: scope === "personal" });
      }
      if (updates.size) {
        dirty = true;
        if (!copyKey) {
          const names = [...blobs.keys()].sort().map((k) => "note-" + k + ".md");
          const index =
            "# Memory\n\n" + INDEX_MARK + "\n" + names.map((n) => `- [${n}](${n})`).join("\n");
          scan(index);
          await repository.write(folder + "/MEMORY.md", index);
        }
      }
    }
    if (dirty) {
      await check();
      await repository.publish("memory: update notes");
      for (const [personal, run] of [
        [false, open],
        [true, openPersonal],
      ] as const)
        if (records.some((r) => r.personal === personal))
          run((s) => {
            for (const r of records)
              if (r.personal === personal)
                s.repo.remember(url, r.folder, r.key, r.digest, r.digest);
          });
    }
    return [...issues].join(" ") || MEMORY_SYNCED;
  });
}
