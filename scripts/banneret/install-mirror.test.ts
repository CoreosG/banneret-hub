// oxlint-disable effecttsgo/node-builtin-import -- Runs the generated installers against a local HTTP mirror.
// install.sh runs here on Linux and macOS; install.ps1 on Windows, under PowerShell 5.1 and 7.
// A second local server stands in for GitHub, so a request to it shows up in the test.
import { updateFeedFileName } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const platform = HostProcess.Platform.defaultValue();
const arch = HostProcess.Architecture.defaultValue();
const windows = platform === "win32";

const stable = "1.2.3";
const nightly = "1.2.4-nightly.20261020.7";
const SECRET = "top-secret";
// A signed URL's query: more than one value, an encoded character and a bare "/".
const SIGNED = `?sig=${SECRET}%3D&path=a/b`;

const temporary: Array<string> = [];
const makeDirectory = () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bn-http-mirror-"));
  temporary.push(directory);
  return directory;
};

/** Serves the files in `root`, and records every path asked for. */
async function serve(root: string) {
  const requests: Array<string> = [];
  const state = { query: "" };
  const server = NodeHttp.createServer((request, response) => {
    const url = request.url ?? "/";
    requests.push(url);
    const queryStart = url.includes("?") ? url.indexOf("?") : url.length;
    const file = NodePath.join(root, url.slice(0, queryStart));
    // A signed mirror answers only to its own query.
    if (url.slice(queryStart) !== state.query) response.writeHead(403).end();
    else if (!NodeFS.existsSync(file)) response.writeHead(404).end();
    else response.end(NodeFS.readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    state,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A release folder laid out as GitHub's downloads: `v<version>/` with an archive and checksums. */
function publish(root: string, version: string) {
  const stem = `t3-${version}-${platform}-${arch}`;
  const archiveName = `${stem}.${windows ? "zip" : "tar.gz"}`;
  const source = makeDirectory();
  NodeFS.mkdirSync(NodePath.join(source, stem));
  const release = NodePath.join(root, `v${version}`);
  NodeFS.mkdirSync(release, { recursive: true });
  const archive = NodePath.join(release, archiveName);
  if (windows) {
    const system32 = NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    // Any program that exits 0 for --version stands in for t3.exe.
    NodeFS.copyFileSync(NodePath.join(system32, "curl.exe"), NodePath.join(source, stem, "t3.exe"));
    NodeChildProcess.execFileSync(NodePath.join(system32, "tar.exe"), [
      "-a",
      "-cf",
      archive,
      "-C",
      source,
      stem,
    ]);
  } else {
    NodeFS.writeFileSync(NodePath.join(source, stem, "t3"), `#!/bin/sh\necho 't3 v${version}'\n`, {
      mode: 0o755,
    });
    NodeChildProcess.execFileSync("tar", ["-czf", archive, "-C", source, stem]);
  }
  const digest = NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(archive)).digest("hex");
  NodeFS.writeFileSync(NodePath.join(release, "SHA256SUMS"), `${digest}  ${archiveName}\n`);
  return archiveName;
}

const shells = windows ? ["powershell.exe", "pwsh.exe"] : ["sh"];
const available = (shell: string) =>
  !windows ||
  NodeChildProcess.spawnSync(shell, ["-NoProfile", "-Command", "exit 0"], { windowsHide: true })
    .status === 0;

describe.each(shells.filter(available))("installer with a mirror, in %s", (shell) => {
  const script = windows ? "install.ps1" : "install.sh";
  const mirrorRoot = makeDirectory();
  const githubRoot = makeDirectory();
  const feed = (channel: "latest" | "nightly") => updateFeedFileName(channel, platform, arch);
  let mirror: Awaited<ReturnType<typeof serve>>;
  let github: Awaited<ReturnType<typeof serve>>;
  let installer: string;
  let stableArchive: string;
  let nightlyArchive: string;

  beforeAll(async () => {
    const hub = NodePath.join(mirrorRoot, "hub");
    stableArchive = publish(hub, stable);
    nightlyArchive = publish(hub, nightly);
    NodeFS.writeFileSync(NodePath.join(hub, feed("latest")), `version: ${stable}\nfiles: []\n`);
    // Quoted, with Windows line endings.
    NodeFS.writeFileSync(
      NodePath.join(hub, feed("nightly")),
      `version: '${nightly}'\r\nfiles: []\r\n`,
    );
    mirror = await serve(mirrorRoot);
    github = await serve(githubRoot);

    const scripts = makeDirectory();
    NodeChildProcess.execFileSync(
      process.execPath,
      [NodePath.join(here, "make-install-scripts.mjs"), scripts],
      { windowsHide: true },
    );
    installer = NodePath.join(scripts, script);
    const generated = NodeFS.readFileSync(installer, "utf8");
    // The shipped script takes an https mirror only; this copy may also reach the local one.
    const [httpsOnly, orLocal] = windows
      ? ['$baseUrl.StartsWith("https://",', '$baseUrl.StartsWith("http",']
      : ["  https://*) ;;\n", "  https://* | http://127.0.0.1:*) ;;\n"];
    expect(generated).toContain(httpsOnly);
    const local = generated
      .replace(httpsOnly, orLocal)
      .replace(/https:\/\/(api\.)?github\.com/g, github.origin);
    NodeFS.writeFileSync(installer, local);

    // What "GitHub" answers when no mirror is set.
    const repo = NodePath.join(githubRoot, "CoreosG/banneret-hub/releases");
    publish(NodePath.join(repo, "download"), stable);
    NodeFS.writeFileSync(NodePath.join(repo, "latest"), JSON.stringify({ tag_name: `v${stable}` }));
  });

  beforeEach(() => {
    mirror.requests.length = 0;
    github.requests.length = 0;
    mirror.state.query = "";
  });

  afterAll(async () => {
    await mirror?.close();
    await github?.close();
    for (const directory of temporary) NodeFS.rmSync(directory, { recursive: true, force: true });
  });

  const install = async (env: Record<string, string>) => {
    const home = NodeFS.realpathSync(makeDirectory());
    // Nothing of this machine's own install reaches the script.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(BANNERET|T3CODE|T3)_/i.test(key)),
    );
    const child = NodeChildProcess.spawn(
      shell,
      windows
        ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", installer]
        : [installer],
      {
        env: {
          ...inherited,
          HOME: home,
          CI: "1",
          BANNERET_HOME: NodePath.join(home, ".banneret"),
          BANNERET_INSTALL_BIN_DIR: NodePath.join(home, "bin"),
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    const installed = (version: string) =>
      NodeFS.existsSync(
        NodePath.join(home, ".banneret", "runtime", "versions", version, ".install-complete"),
      );
    return { code, output, installed };
  };

  const downloads = (version: string, archiveName: string, query: string) => [
    `/hub/v${version}/SHA256SUMS${query}`,
    `/hub/v${version}/${archiveName}${query}`,
  ];

  it.each([
    ["a plain URL", "/hub", ""],
    ["a trailing slash", "/hub/", ""],
    ["a signed URL", "/hub", SIGNED],
    ["a trailing slash and a signed URL", "/hub/", SIGNED],
  ])(
    "takes the newest version and its files from %s, never GitHub",

    async (_, path, query) => {
      mirror.state.query = query;
      const result = await install({
        BANNERET_RELEASE_BASE_URL: `${mirror.origin}${path}${query}`,
      });
      expect(result.code, result.output).toBe(0);
      expect(result.installed(stable)).toBe(true);
      expect(mirror.requests).toEqual([
        `/hub/${feed("latest")}${query}`,
        ...downloads(stable, stableArchive, query),
      ]);
      expect(github.requests).toEqual([]);
    },
  );

  it("takes a nightly from the mirror's nightly feed", async () => {
    const result = await install({
      BANNERET_RELEASE_BASE_URL: `${mirror.origin}/hub`,
      BANNERET_CHANNEL: "nightly",
    });
    expect(result.code, result.output).toBe(0);
    expect(result.installed(nightly)).toBe(true);
    expect(mirror.requests).toEqual([
      `/hub/${feed("nightly")}`,
      ...downloads(nightly, nightlyArchive, ""),
    ]);
    expect(github.requests).toEqual([]);
  });

  it("asks for no feed when the version is given", async () => {
    mirror.state.query = SIGNED;
    const result = await install({
      BANNERET_RELEASE_BASE_URL: `${mirror.origin}/hub${SIGNED}`,
      BANNERET_VERSION: stable,
    });
    expect(result.code, result.output).toBe(0);
    expect(mirror.requests).toEqual(downloads(stable, stableArchive, SIGNED));
    expect(github.requests).toEqual([]);
  });

  it.each([
    ["has no feed", "/empty", "could not read"],
    ["refuses the query", "/hub", "could not read"],
    ["names no release in its feed", "/broken", "names no stable release"],
  ])(
    "stops without turning to GitHub when the mirror %s",

    async (_, path, message) => {
      NodeFS.mkdirSync(NodePath.join(mirrorRoot, "broken"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(mirrorRoot, "broken", feed("latest")),
        "version: ../../elsewhere\n",
      );
      mirror.state.query = path === "/hub" ? "?sig=another" : SIGNED;
      const result = await install({
        BANNERET_RELEASE_BASE_URL: `${mirror.origin}${path}${SIGNED}`,
      });
      expect(result.code).not.toBe(0);
      // PowerShell wraps long error lines.
      expect(result.output.replace(/\s+/g, " ")).toContain(message);
      expect(result.output).not.toContain(SECRET);
      expect(mirror.requests).toEqual([`${path}/${feed("latest")}${SIGNED}`]);
      expect(github.requests).toEqual([]);
    },
  );

  it("refuses the preview channel, which a mirror does not have", async () => {
    const result = await install({
      BANNERET_RELEASE_BASE_URL: `${mirror.origin}/hub`,
      BANNERET_CHANNEL: "preview",
    });
    expect(result.code).not.toBe(0);
    expect(result.output.replace(/\s+/g, " ")).toContain("no preview builds");
    expect([...mirror.requests, ...github.requests]).toEqual([]);
  });

  it("asks GitHub as before when no mirror is set", async () => {
    const result = await install({});
    expect(result.code, result.output).toBe(0);
    expect(result.installed(stable)).toBe(true);
    expect(github.requests[0]).toBe("/CoreosG/banneret-hub/releases/latest");
    expect(github.requests).toHaveLength(3);
    expect(mirror.requests).toEqual([]);
  });
});
