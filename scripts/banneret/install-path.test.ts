// oxlint-disable effecttsgo/node-builtin-import -- Runs the generated shell installer, with and without a terminal.
// install.sh offers to put the command's folder on PATH. These run the generated script against
// an already downloaded runtime, with `script` as the terminal.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, describe, expect, it } from "vite-plus/test";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const output = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bn-install-path-"));
const homes: Array<string> = [output];
afterAll(() => {
  for (const directory of homes) NodeFS.rmSync(directory, { recursive: true, force: true });
});

const hasScript =
  HostProcess.Platform.defaultValue() === "linux" &&
  NodeChildProcess.spawnSync("script", ["--version"]).status === 0;

describe.skipIf(!hasScript)("install.sh PATH offer", () => {
  NodeChildProcess.execFileSync(process.execPath, [
    NodePath.join(here, "make-install-scripts.mjs"),
    output,
  ]);
  const installer = NodePath.join(output, "install.sh");

  const setup = (platform?: "Darwin") => {
    const home = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bn-h-")));
    homes.push(home);
    const target = NodePath.join(home, ".banneret/runtime/versions/1.2.3");
    NodeFS.mkdirSync(target, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(target, ".install-complete"), "1.2.3\n");
    NodeFS.writeFileSync(NodePath.join(target, "t3"), "#!/bin/sh\necho 't3 v1.2.3'\n", {
      mode: 0o755,
    });
    const shims = NodePath.join(home, "shims");
    NodeFS.mkdirSync(shims);
    if (platform) {
      NodeFS.writeFileSync(
        NodePath.join(shims, "uname"),
        `#!/bin/sh\ncase "$1" in -s) echo ${platform} ;; -m) echo arm64 ;; *) echo ${platform} ;; esac\n`,
        { mode: 0o755 },
      );
    }
    const env = (shell: string) => ({
      HOME: home,
      SHELL: shell,
      PATH: `${shims}:/usr/bin:/bin`,
      TERM: "xterm",
      BANNERET_VERSION: "1.2.3",
    });
    const read = (name: string) => {
      try {
        return NodeFS.readFileSync(NodePath.join(home, name), "utf8");
      } catch {
        return undefined;
      }
    };
    /** `curl ... | sh` at a terminal: the script arrives on stdin, answers come from the tty. */
    const atTerminal = (shell: string, answer: string) => {
      const run = NodeChildProcess.spawnSync(
        "script",
        // `script` runs its command with SHELL; only the installer sees the person's shell.
        ["-qec", `cat '${installer}' | SHELL=${shell} sh`, "/dev/null"],
        { env: env("/bin/sh"), input: `${answer}\n`, encoding: "utf8", timeout: 30_000 },
      );
      expect(run.status, run.stdout + run.stderr).toBe(0);
      return run.stdout;
    };
    const piped = (shell: string) => {
      // `setsid` drops any controlling terminal the test runner has.
      const run = NodeChildProcess.spawnSync("setsid", ["-w", "sh", installer], {
        env: env(shell),
        input: "y\n",
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      return run.stdout + run.stderr;
    };
    /** At a terminal that stays open while nobody types. */
    const unanswered = (shell: string) => {
      // The wait is cut short here; the shim records how long the installer asked for.
      NodeFS.writeFileSync(
        NodePath.join(shims, "sleep"),
        `#!/bin/sh\necho "$1" >>'${home}/sleeps'\nexec /bin/sleep 1\n`,
        { mode: 0o755 },
      );
      const child = NodeChildProcess.spawn(
        "script",
        ["-qec", `cat '${installer}' | SHELL=${shell} sh`, "/dev/null"],
        { env: env("/bin/sh"), timeout: 20_000 },
      );
      let shown = "";
      child.stdout.on("data", (chunk) => (shown += String(chunk)));
      return new Promise<string>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (status) =>
          status === 0 ? resolve(shown) : reject(new Error(`exit ${status}: ${shown}`)),
        );
      });
    };
    return { home, read, atTerminal, unanswered, piped };
  };

  const added = '\n# Added by Banneret Hub\nexport PATH="$PATH:$HOME/.local/bin"\n';

  it("without a terminal, changes no startup file and prints the line", () => {
    const harness = setup();
    NodeFS.writeFileSync(NodePath.join(harness.home, ".zshrc"), "mine\n");
    const printed = harness.piped("/bin/zsh");
    expect(harness.read(".zshrc")).toBe("mine\n");
    expect(printed).toContain(
      `printf '\\n%s\\n' 'export PATH="$PATH:$HOME/.local/bin"' >> ~/.zshrc`,
    );
    expect(printed).not.toContain("[y/N]");
    // Nothing was asked, so the command asks at its first run at a terminal.
    expect(harness.read(".banneret/runtime/path-offer-asked")).toBeUndefined();
  });

  it("asks once, names the file, and on yes appends the folder last", () => {
    const harness = setup();
    NodeFS.writeFileSync(NodePath.join(harness.home, ".zshrc"), "mine\n");
    const shown = harness.atTerminal("/bin/zsh", "y");
    expect(shown.split("[y/N]")).toHaveLength(2);
    expect(shown).toContain("This appends one line to ~/.zshrc.");
    expect(harness.read(".zshrc")).toBe(`mine\n${added}`);
    // The command then does not ask again at its first run.
    expect(harness.read(".banneret/runtime/path-offer-asked")).toBe("");
    // A reinstall in the same terminal finds the line and does not ask again.
    expect(harness.atTerminal("/bin/zsh", "y")).toContain("~/.zshrc already adds");
    expect(harness.read(".zshrc")).toBe(`mine\n${added}`);
  });

  it.each(["n", ""])("on '%s', changes no startup file and prints the line", (answer) => {
    const harness = setup();
    const shown = harness.atTerminal("/bin/zsh", answer);
    expect(harness.read(".zshrc")).toBeUndefined();
    expect(shown).toContain(">> ~/.zshrc");
  });

  it("with no answer in 30 s, takes it as no", async () => {
    const harness = setup();
    NodeFS.writeFileSync(NodePath.join(harness.home, ".zshrc"), "mine\n");
    const shown = await harness.unanswered("/bin/zsh");
    expect(shown).toContain("[y/N]");
    expect(shown).toContain(">> ~/.zshrc");
    expect(harness.read("sleeps")).toBe("30\n");
    expect(harness.read(".zshrc")).toBe("mine\n");
  });

  it("uses ~/.bash_profile on macOS, and keeps loading the ~/.profile it would hide", () => {
    const harness = setup("Darwin");
    NodeFS.writeFileSync(NodePath.join(harness.home, ".profile"), "export MINE=1\n");
    const shown = harness.atTerminal("/bin/bash", "y");
    expect(shown).toContain("loads your ~/.profile");
    expect(harness.read(".bash_profile")).toBe(
      '\n# Added by Banneret Hub\n[ -r ~/.profile ] && . ~/.profile\nexport PATH="$PATH:$HOME/.local/bin"\n',
    );
    expect(harness.read(".profile")).toBe("export MINE=1\n");
  });

  it.each([
    ["never loads ~/.bashrc", "export MINE=1\n", ".profile"],
    ["loads ~/.bashrc", ". ~/.bashrc\n", ".bashrc"],
  ])("for Linux bash with a ~/.profile that %s, writes where login reads", (_, profile, file) => {
    const harness = setup();
    NodeFS.writeFileSync(NodePath.join(harness.home, ".profile"), profile);
    expect(harness.atTerminal("/bin/bash", "y")).toContain(`This appends one line to ~/${file}.`);
    expect(harness.read(file)).toContain(added);
    expect(harness.read(file === ".profile" ? ".bashrc" : ".profile")).toBe(
      file === ".profile" ? undefined : profile,
    );
  });

  it("writes fish's own command into config.fish", () => {
    const harness = setup();
    harness.atTerminal("/usr/bin/fish", "yes");
    expect(harness.read(".config/fish/config.fish")).toBe(
      "\n# Added by Banneret Hub\nfish_add_path --append --path $HOME/.local/bin\n",
    );
  });
});

const hasPwsh =
  NodeChildProcess.spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

describe.skipIf(!hasPwsh)("the PowerShell line install.ps1 prints", () => {
  const source = NodeFS.readFileSync(NodePath.join(here, "install-path.ps1"), "utf8");
  const line = source.split("\n").find((text) => text.startsWith("$k = "))!;

  /** Runs the line `times` times against a stand-in for HKCU\\Environment. */
  const paste = (saved: { value: string; kind: string } | undefined, times: number) => {
    const initial = saved ? `@{ Path = @('${saved.value}', '${saved.kind}') }` : "@{}";
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$store = ${initial}; $writes = [System.Collections.ArrayList]@()`,
      "$key = New-Object psobject",
      "$key | Add-Member ScriptMethod GetValue { param($n, $d, $o) if ($store.ContainsKey($n)) { $store[$n][0] } else { $d } }",
      "$key | Add-Member ScriptMethod GetValueNames { @($store.Keys) }",
      "$key | Add-Member ScriptMethod GetValueKind { param($n) $store[$n][1] }",
      '$key | Add-Member ScriptMethod SetValue { param($n, $v, $t) $store[$n] = @($v, "$t"); [void]$writes.Add($n) }',
      "$registry = New-Object psobject",
      "$registry | Add-Member ScriptMethod CreateSubKey { param($n) $key }",
      ...Array.from({ length: times }, () =>
        line
          .replace("[Microsoft.Win32.Registry]::CurrentUser", "$registry")
          .replace("__DIR__", "C:\\bn\\bin"),
      ),
      "'{0}|{1}|{2}' -f $store.Path[0], $store.Path[1], $writes.Count",
    ].join("\n");
    const run = NodeChildProcess.spawnSync(
      "pwsh",
      ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(run.status, run.stdout + run.stderr).toBe(0);
    return run.stdout.trim();
  };

  it.each(["String", "ExpandString"])(
    "keeps a %s value's kind, and adds the folder once",
    (kind) => {
      expect(paste({ value: "C:\\mine;", kind }, 2)).toBe(`C:\\mine;C:\\bn\\bin|${kind}|1`);
    },
  );

  it("creates a missing value as ExpandString", () => {
    expect(paste(undefined, 2)).toBe("C:\\bn\\bin|ExpandString|1");
  });

  it("changes nothing when the folder is there with a trailing slash", () => {
    const value = "C:\\BN\\bin\\;C:\\mine";
    expect(paste({ value, kind: "String" }, 1)).toBe(`${value}|String|0`);
  });
});
