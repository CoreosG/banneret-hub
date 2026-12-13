// oxlint-disable effecttsgo/node-builtin-import -- Runs the generated shell installer against a fake mirror.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { rebrandSource } from "./brand.mjs";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const root = NodePath.resolve(here, "../..");
const temporary: Array<string> = [];
afterAll(() => {
  for (const directory of temporary) NodeFS.rmSync(directory, { recursive: true, force: true });
});
const makeDirectory = () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bn-mirror-"));
  temporary.push(directory);
  return directory;
};

describe("update mirror in the shipped build", () => {
  const shipped = (file: string) =>
    rebrandSource(
      NodeFS.readFileSync(NodePath.join(root, file), "utf8"),
      NodePath.join(root, file),
    );

  it("keeps the managed policy's feed URL", () => {
    expect(shipped("apps/server/src/policy/managedUpdates.ts")).toContain(
      "const feedUrl = document?.limits?.updates?.feedUrl;",
    );
    expect(shipped("apps/desktop/src/updates/DesktopUpdatePolicy.ts")).toContain(
      "feedUrl: updates.feedUrl",
    );
  });

  it("leaves BANNERET_RELEASE_BASE_URL to the installers", () => {
    const release = shipped("packages/shared/src/cliRelease.ts");
    expect(release).toContain('CLI_RELEASE_BASE_URL_ENV = "BANNERET_APP_RELEASE_BASE_URL_UNUSED"');
    expect(release).not.toContain("pingdotgg/t3code");
  });
});

const platform = HostProcess.Platform.defaultValue();

describe.skipIf(platform === "win32")("install.sh from a mirror", () => {
  const version = "1.2.3";
  const stem = `t3-${version}-${platform}-${HostProcess.Architecture.defaultValue()}`;

  const install = (options: { tamper?: boolean; baseUrl?: string } = {}) => {
    const scripts = makeDirectory();
    NodeChildProcess.execFileSync(process.execPath, [
      NodePath.join(here, "make-install-scripts.mjs"),
      scripts,
    ]);
    const mirror = makeDirectory();
    const release = NodePath.join(mirror, `v${version}`);
    const source = makeDirectory();
    NodeFS.mkdirSync(release);
    NodeFS.mkdirSync(NodePath.join(source, stem));
    NodeFS.writeFileSync(NodePath.join(source, stem, "t3"), `#!/bin/sh\necho 't3 v${version}'\n`, {
      mode: 0o755,
    });
    const archive = NodePath.join(release, `${stem}.tar.gz`);
    NodeChildProcess.execFileSync("tar", ["-czf", archive, "-C", source, stem]);
    const digest = NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(archive))
      .digest("hex");
    NodeFS.writeFileSync(NodePath.join(release, "SHA256SUMS"), `${digest}  ${stem}.tar.gz\n`);
    if (options.tamper) NodeFS.appendFileSync(archive, "tampered");

    const home = NodeFS.realpathSync(makeDirectory());
    const shims = makeDirectory();
    const log = NodePath.join(shims, "requests");
    // Stands in for curl: serves the mirror folder and records every URL asked for.
    NodeFS.writeFileSync(
      NodePath.join(shims, "curl"),
      `#!/bin/sh
url= out=
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; -H | -w | -D) shift ;; http*://*) url="$1" ;; esac
  shift
done
printf '%s\\n' "$url" >> '${log}'
file='${mirror}'/"\${url#https://mirror.example.com/hub/}"
if [ -f "$file" ]; then cp "$file" "$out"; printf 200; else printf 404; fi
`,
      { mode: 0o755 },
    );
    const result = NodeChildProcess.spawnSync("sh", [NodePath.join(scripts, "install.sh")], {
      encoding: "utf8",
      env: {
        HOME: home,
        SHELL: "/bin/sh",
        PATH: `${shims}:/usr/bin:/bin`,
        BANNERET_VERSION: version,
        BANNERET_RELEASE_BASE_URL: options.baseUrl ?? "https://mirror.example.com/hub",
      },
    });
    const requests = NodeFS.existsSync(log)
      ? NodeFS.readFileSync(log, "utf8").trim().split("\n")
      : [];
    const installed = NodeFS.existsSync(
      NodePath.join(home, ".banneret/runtime/versions", version, ".install-complete"),
    );
    return { ...result, requests, installed };
  };

  it("downloads only from the mirror", () => {
    const result = install();
    expect(result.stderr).not.toContain("banneret install:");
    expect(result.status).toBe(0);
    expect(result.installed).toBe(true);
    expect(result.requests).toEqual([
      `https://mirror.example.com/hub/v${version}/SHA256SUMS`,
      `https://mirror.example.com/hub/v${version}/${stem}.tar.gz`,
    ]);
  });

  it("refuses an archive that does not match the mirror's checksums", () => {
    const result = install({ tamper: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("checksum mismatch");
    expect(result.installed).toBe(false);
  });

  it("refuses a mirror without https before asking it for anything", () => {
    const result = install({ baseUrl: "http://mirror.example.com/hub" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("must be an https URL");
    expect(result.requests).toEqual([]);
  });
});
