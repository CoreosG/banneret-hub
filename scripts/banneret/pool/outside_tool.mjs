import * as NodeCrypto from "node:crypto";
// Runs under the booking's isolated Podman account. The host passes a signed operation as data.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const workspace = process.argv[1] ?? "/tmp/banneret-workspace";
const outputLimit = 12_000;
const operation = JSON.parse(NodeFS.readFileSync(0, "utf8"));
NodeFS.mkdirSync(workspace, { mode: 0o700, recursive: true });
if (NodeFS.realpathSync(workspace) !== workspace) throw new Error("Workspace moved");

function requestedPath(relative, create = false) {
  if (
    typeof relative !== "string" ||
    relative.startsWith("/") ||
    relative.split("/").includes("..")
  ) {
    throw new Error("Use a relative workspace path.");
  }
  const absolute = NodePath.resolve(workspace, relative);
  const target = create
    ? NodeFS.realpathSync(NodePath.dirname(absolute))
    : NodeFS.realpathSync(absolute);
  if (target !== workspace && !target.startsWith(workspace + NodePath.sep)) {
    throw new Error("Path leaves the workspace.");
  }
  return absolute;
}

function read(path) {
  const stat = NodeFS.lstatSync(path);
  if (!stat.isFile() || stat.size > outputLimit)
    throw new Error("File cannot be read within the tool limit.");
  const fd = NodeFS.openSync(
    path,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const data = Buffer.alloc(outputLimit + 1);
    // NodeFS.readFileSync would allow a concurrent writer to grow the file without bound.
    const count = NodeFS.readSync(fd, data, 0, data.length, 0);
    if (count > outputLimit) throw new Error("File exceeds the tool limit.");
    return data.subarray(0, count).toString("utf8");
  } finally {
    NodeFS.closeSync(fd);
  }
}

function write(path, content) {
  if (typeof content !== "string" || Buffer.byteLength(content) > outputLimit) {
    throw new Error("File exceeds the tool limit.");
  }
  let mode = 0o600;
  try {
    const current = NodeFS.lstatSync(path);
    if (!current.isFile()) throw new Error("Only regular files can be written.");
    mode = current.mode & 0o777;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = NodePath.join(NodePath.dirname(path), ".banneret-" + NodeCrypto.randomUUID());
  try {
    NodeFS.writeFileSync(temporary, content, { flag: "wx", mode });
    NodeFS.renameSync(temporary, path);
  } finally {
    NodeFS.rmSync(temporary, { force: true });
  }
  return "Saved.";
}

function tool(args) {
  switch (args.kind) {
    case "command": {
      if (typeof args.command !== "string" || args.command.length === 0)
        throw new Error("A command is required.");
      const result = NodeChildProcess.spawnSync("/bin/sh", ["-c", args.command], {
        cwd: workspace,
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: workspace, LANG: "C.UTF-8" },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 3500,
        killSignal: "SIGKILL",
        maxBuffer: outputLimit,
        encoding: "utf8",
      });
      if (result.error) throw new Error("The command exceeded its time or output limit.");
      return [result.stdout, result.stderr, `Exit status: ${result.status ?? result.signal}`]
        .filter(Boolean)
        .join("\n");
    }
    case "read":
      return read(requestedPath(args.path));
    case "write":
      return write(requestedPath(args.path, true), args.content);
    case "edit": {
      const file = requestedPath(args.path);
      const old = read(file);
      if (typeof args.find !== "string" || !args.find || typeof args.replace !== "string") {
        throw new Error("Supply the text to find and replace.");
      }
      const index = old.indexOf(args.find);
      if (index < 0 || old.indexOf(args.find, index + 1) >= 0) {
        throw new Error("The text to replace must occur once.");
      }
      return write(file, old.slice(0, index) + args.replace + old.slice(index + args.find.length));
    }
    case "list": {
      const dir = NodeFS.opendirSync(requestedPath(args.path));
      try {
        const names = [];
        for (let count = 0; count < 256; count++) {
          const entry = dir.readSync();
          if (!entry) break;
          names.push(entry.name + (entry.isDirectory() ? "/" : ""));
        }
        return names.join("\n");
      } finally {
        dir.closeSync();
      }
    }
    case "search": {
      if (typeof args.query !== "string" || !args.query)
        throw new Error("Search text is required.");
      const result = NodeChildProcess.spawnSync(
        "grep",
        ["-rIFn", "-m", "20", "--", args.query, requestedPath(args.path)],
        {
          timeout: 2500,
          killSignal: "SIGKILL",
          maxBuffer: outputLimit,
          encoding: "utf8",
        },
      );
      if (result.error || (result.status !== 0 && result.status !== 1)) {
        throw new Error("Could not search within the tool limit.");
      }
      return result.stdout.replaceAll(workspace + NodePath.sep, "");
    }
    default:
      throw new Error("Unknown sandbox tool.");
  }
}

try {
  const output = tool(operation);
  process.stdout.write(JSON.stringify({ ok: true, output: output.slice(0, outputLimit) }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, output: error.message }));
}
