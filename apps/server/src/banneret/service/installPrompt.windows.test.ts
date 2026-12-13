// oxlint-disable effecttsgo/node-builtin-import -- Runs the generated Windows installer at a real console.
// The PATH question `install.ps1` asks, on Windows PowerShell 5.1 and PowerShell 7. The installer
// finds an already downloaded version, and its copy here reads and writes a throwaway registry
// key in place of `HKCU\Environment`, so the user's PATH is never touched.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vite-plus/test";

const windows = HostProcess.Platform.defaultValue() === "win32";
const scripts = NodeURL.fileURLToPath(new URL("../../../../../scripts/banneret/", import.meta.url));

/** Where PowerShell 7 is installed, when it is. */
const pwsh = windows
  ? NodeChildProcess.spawnSync("pwsh", ["-NoProfile", "-Command", "(Get-Process -Id $PID).Path"], {
      encoding: "utf8",
      windowsHide: true,
    }).stdout?.trim()
  : undefined;

const shells: ReadonlyArray<readonly [string, string]> = windows
  ? [
      ["Windows PowerShell 5.1", windowsPowerShellPath(process.env)],
      ...(pwsh ? [["PowerShell 7", pwsh] as const] : []),
    ]
  : [];

const ASKED = "[y/N]";
const SAVED = "%SystemRoot%\\mine;C:\\mine";

describe.skipIf(!windows)("the PATH question install.ps1 asks", () => {
  const root = windows
    ? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bn-install-prompt-"))
    : "";
  const key = `Software\\BanneretInstallTest-${process.pid}`;
  const reg = (...args: string[]) =>
    NodeChildProcess.spawnSync("reg.exe", args, { encoding: "utf8", windowsHide: true });
  let installer = "";

  beforeAll(() => {
    NodeChildProcess.execFileSync(
      process.execPath,
      [NodePath.join(scripts, "make-install-scripts.mjs"), root],
      { windowsHide: true },
    );
    const generated = NodeFS.readFileSync(NodePath.join(root, "install.ps1"), "utf8");
    const redirected = generated.replaceAll("SubKey('Environment')", `SubKey('${key}')`);
    // The read, the write and the printed command. A copy that still named the real key must
    // never run.
    expect(generated.split("SubKey('Environment')")).toHaveLength(4);
    expect(redirected).not.toContain("SubKey('Environment')");
    expect(redirected).not.toContain("SetEnvironmentVariable");
    installer = NodePath.join(root, "install-under-test.ps1");
    NodeFS.writeFileSync(installer, redirected);
  });

  afterAll(() => {
    reg("delete", `HKCU\\${key}`, "/f");
    NodeFS.rmSync(root, { recursive: true, force: true });
  });

  /** A home that already holds the version, and a saved PATH with a `%VAR%` entry. */
  const setup = () => {
    const home = NodeFS.mkdtempSync(NodePath.join(root, "home-"));
    const version = NodePath.join(home, "runtime", "versions", "1.2.3");
    NodeFS.mkdirSync(version, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(version, ".install-complete"), "1.2.3");
    const bin = NodePath.join(home, "bin");
    reg("delete", `HKCU\\${key}`, "/f");
    expect(
      reg("add", `HKCU\\${key}`, "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", SAVED, "/f").status,
    ).toBe(0);

    const system = NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
      // CI turns the question off, and PowerShell 7's module path breaks 5.1.
      if (value !== undefined && !/^(path|psmodulepath|ci|banneret_.*)$/i.test(name)) {
        env[name] = value;
      }
    }
    Object.assign(env, {
      // Only Windows' own folders, so no other `banneret` is found first.
      PATH: `${system};${NodePath.join(system, "WindowsPowerShell", "v1.0")}`,
      BANNERET_VERSION: "1.2.3",
      BANNERET_HOME: home,
      BANNERET_INSTALL_BIN_DIR: bin,
    });
    const saved = () => {
      const line = reg("query", `HKCU\\${key}`, "/v", "Path")
        .stdout.split("\n")
        .find((text) => text.trim().startsWith("Path"))!;
      const [, kind, value] = line.trim().split(/ {4}/);
      return { kind, value };
    };
    const asked = () => NodeFS.existsSync(NodePath.join(home, "runtime", "path-offer-asked"));
    return { bin, env, saved, asked };
  };

  // As `irm ... | iex` runs it: the text, in the person's own session.
  const run = (extra: string[] = []) => [
    "-NoProfile",
    ...extra,
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    `Get-Content -Raw -LiteralPath '${installer}' | Invoke-Expression`,
  ];

  /** Runs the installer at a console, and types `answer` once it asks. */
  const atConsole = (
    shell: string,
    env: Record<string, string>,
    answer: string | undefined,
    extra: string[] = [],
  ) =>
    new Promise<string>((resolve, reject) => {
      const nodePty = NodeModule.createRequire(import.meta.url)(
        "node-pty",
      ) as typeof import("node-pty");
      // Wide, so no line the tests look for wraps.
      const terminal = nodePty.spawn(shell, run(extra), { env, cols: 2000, rows: 50 });
      let shown = "";
      let typed = false;
      // A test that times out must not leave the installer waiting.
      let running = true;
      onTestFinished(() => {
        if (running) terminal.kill();
      });
      terminal.onData((data) => {
        shown += data;
        if (!typed && answer !== undefined && shown.includes(ASKED)) {
          typed = true;
          terminal.write(`${answer}\r`);
        }
      });
      terminal.onExit(({ exitCode }) => {
        running = false;
        if (exitCode === 0) resolve(shown);
        else reject(new Error(`exit ${exitCode}: ${shown}`));
      });
    });

  describe.each(shells)("on %s", (_name, shell) => {
    it("adds the folder last on yes, keeping the value's kind and its %VAR% entry", async () => {
      const harness = setup();
      const shown = await atConsole(shell, harness.env, "y");
      expect(shown).toContain("Add ");
      expect(shown).toContain("to your user PATH");
      expect(harness.saved()).toEqual({ kind: "REG_EXPAND_SZ", value: `${SAVED};${harness.bin}` });
      expect(harness.asked()).toBe(true);
    });

    it.each(["n", ""])("changes nothing on '%s', and prints the command", async (answer) => {
      const harness = setup();
      const shown = await atConsole(shell, harness.env, answer);
      expect(shown).toContain(ASKED);
      expect(shown).toContain("add it to your user PATH with");
      expect(harness.saved().value).toBe(SAVED);
    });

    it("takes 30 s without an answer as no", async () => {
      const harness = setup();
      // Nothing is typed, so the run ends only because the installer stops waiting.
      const shown = await atConsole(shell, harness.env, undefined);
      expect(shown).toContain(ASKED);
      expect(shown).toContain("add it to your user PATH with");
      expect(harness.saved().value).toBe(SAVED);
    });

    it("does not ask under -NonInteractive", async () => {
      const harness = setup();
      const shown = await atConsole(shell, harness.env, undefined, ["-NonInteractive"]);
      expect(shown).not.toContain(ASKED);
      expect(shown).toContain("add it to your user PATH with");
      expect(harness.saved().value).toBe(SAVED);
      expect(harness.asked()).toBe(false);
    });

    it("does not ask when the answer would come from a pipe", () => {
      const harness = setup();
      const piped = NodeChildProcess.spawnSync(shell, run(), {
        env: harness.env,
        input: "y\n",
        encoding: "utf8",
        timeout: 90_000,
        windowsHide: true,
      });
      expect(piped.status, piped.stdout + piped.stderr).toBe(0);
      expect(piped.stdout).not.toContain(ASKED);
      expect(piped.stdout).toContain("add it to your user PATH with");
      expect(harness.saved().value).toBe(SAVED);
      expect(harness.asked()).toBe(false);
    });
  });
});
