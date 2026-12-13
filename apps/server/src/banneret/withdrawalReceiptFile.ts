// oxlint-disable effecttsgo/node-builtin-import -- Receipt reads need non-blocking descriptor opens and lstat identity checks.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

class WithdrawalReceiptFileError extends Schema.TaggedError<WithdrawalReceiptFileError>()(
  "WithdrawalReceiptFileError",
  { cause: Schema.Defect() },
) {}

export const MAX_WITHDRAWAL_INPUT = 16_384;
const receiptFilename = /^cross-workspace-receipt-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const withdrawalReceiptFilename = (id: string) => {
  const name = `cross-workspace-receipt-${id}`;
  if (!receiptFilename.test(name)) throw new Error("Invalid withdrawal request id.");
  return name;
};

// .NET calls only: `Get-Acl` does not load when PowerShell 7 started the server. Only the access
// rules are written. `Set-Acl` also writes parts left unchanged, which fails on a second run, and
// writing the owner needs a permission that a drive granting "Modify" does not give.
const privateWindowsAcl = `
$ErrorActionPreference = 'Stop'
$path = $env:BANNERET_RECEIPTS_DIR
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$current = [System.IO.Directory]::GetAccessControl($path)
$owner = $current.GetOwner([System.Security.Principal.SecurityIdentifier])
if ($owner -ne $user) { throw 'Incorrect receipts directory owner.' }
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
  $user, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
[System.IO.Directory]::SetAccessControl($path, $acl)
`;

export const privateHostStateDirectory = Effect.fn("Banneret.privateHostStateDirectory")(function* (
  stateDir: string,
  create: boolean,
  name: "receipts" | "desktop",
) {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const userId = yield* HostProcess.UserId;
  const directory = yield* Effect.tryPromise({
    try: async () => {
      const state = await NodeFSP.lstat(stateDir);
      if (!state.isDirectory()) throw new Error("Invalid Hub state directory.");
      const statePath = await NodeFSP.realpath(stateDir);
      if (platform === "win32") {
        const profile = await NodeFSP.realpath(home);
        const relative = path.relative(profile, statePath);
        if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
          throw new Error("The Hub state directory must be under the user's profile.");
      } else {
        if (state.uid !== userId || (state.mode & 0o077) !== 0)
          throw new Error("The Hub state directory is not private.");
        // A shared non-sticky ancestor could let another account replace the private directory.
        let parent = path.dirname(statePath);
        let untrusted = false;
        for (;;) {
          const info = await NodeFSP.lstat(parent);
          if (!info.isDirectory()) throw new Error("Invalid Hub state directory parent.");
          if (info.uid === userId && (info.mode & 0o077) === 0) {
            // Other accounts cannot reach any of the descendants checked so far.
            untrusted = false;
          } else if (
            (info.uid !== 0 && info.uid !== userId) ||
            ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)
          ) {
            untrusted = true;
          }
          const next = path.dirname(parent);
          if (next === parent) break;
          parent = next;
        }
        if (untrusted) throw new Error("The Hub state directory has an untrusted parent.");
      }
      const directory = path.join(statePath, name);
      if (create) {
        try {
          await NodeFSP.mkdir(directory, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
      const info = await NodeFSP.lstat(directory);
      if (
        !info.isDirectory() ||
        (platform !== "win32" && (info.uid !== userId || (info.mode & 0o777) !== 0o700))
      ) {
        throw new Error("The receipts directory is not private.");
      }
      return directory;
    },
    catch: (cause) => new WithdrawalReceiptFileError({ cause }),
  });

  if (platform === "win32" && create) {
    const environment = yield* HostProcess.Environment;
    const root = environment.SystemRoot ?? environment.windir;
    if (!root)
      return yield* new WithdrawalReceiptFileError({
        cause: "Could not locate Windows PowerShell.",
      });
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const script = ChildProcess.make(
      path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", privateWindowsAcl],
      {
        env: { BANNERET_RECEIPTS_DIR: directory },
        extendEnv: true,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    const exit = yield* Effect.scoped(
      Effect.flatMap(spawner.spawn(script), (handle) => handle.exitCode),
    ).pipe(Effect.timeout("10 seconds"));
    if (exit !== 0)
      return yield* new WithdrawalReceiptFileError({
        cause: "Could not restrict receipt permissions.",
      });
  }

  return directory;
});

export const privateWithdrawalReceiptDirectory = (stateDir: string, create: boolean) =>
  privateHostStateDirectory(stateDir, create, "receipts");

type FileIdentity = Pick<NodeFS.BigIntStats, "dev" | "ino">;
type ReceiptSource = FileIdentity & { readonly path: string };

const sameFile = (info: NodeFS.BigIntStats, expected: FileIdentity) =>
  info.isFile() && info.ino !== 0n && info.dev === expected.dev && info.ino === expected.ino;

export async function readWithdrawalReceiptFile(path: string) {
  const before = await NodeFSP.lstat(path, { bigint: true });
  if (!before.isFile() || before.size > MAX_WITHDRAWAL_INPUT)
    throw new Error("Invalid withdrawal receipt file.");
  const handle = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat({ bigint: true });
    if (
      !sameFile(info, before) ||
      info.size > MAX_WITHDRAWAL_INPUT ||
      !sameFile(await NodeFSP.lstat(path, { bigint: true }), info)
    ) {
      throw new Error("Invalid withdrawal receipt file.");
    }
    const buffer = new Uint8Array(MAX_WITHDRAWAL_INPUT + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > MAX_WITHDRAWAL_INPUT) throw new Error("Invalid withdrawal receipt file.");
    return {
      value: new TextDecoder().decode(buffer.subarray(0, offset)).trim(),
      source: { path, dev: info.dev, ino: info.ino } satisfies ReceiptSource,
    };
  } finally {
    await handle.close();
  }
}

/** Removes the stored receipt of a deleted request, if there is one. A failure is only logged. */
export const removeDeletedRequestReceipt = (stateDir: string, id: string) =>
  Effect.tryPromise({
    try: () =>
      NodeFSP.rm(NodePath.join(stateDir, "receipts", withdrawalReceiptFilename(id)), {
        force: true,
      }),
    catch: (cause) => new WithdrawalReceiptFileError({ cause }),
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Could not remove a withdrawal receipt.", cause)),
  );

export const removeReadWithdrawalReceipt = (source: ReceiptSource) =>
  Effect.tryPromise({
    try: async () => {
      const info = await NodeFSP.lstat(source.path, { bigint: true });
      if (sameFile(info, source)) await NodeFSP.unlink(source.path);
    },
    catch: (cause) => new WithdrawalReceiptFileError({ cause }),
  });
