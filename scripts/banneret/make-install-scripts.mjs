#!/usr/bin/env node
// Banneret Hub: derives install.sh / install.ps1 from upstream's at release time. The command is
// `banneret` (the runtime inside ~/.banneret/runtime/versions/<v>/ keeps `t3`), and every T3CODE_*
// variable becomes BANNERET_*, so an inherited T3CODE_HOME=~/.t3 never selects official T3's home.
// Usage: node scripts/banneret/make-install-scripts.mjs <output-dir>
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { BRAND_NAME } from "./brand.mjs";

const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const outputDir = NodePath.resolve(process.argv[2] ?? "release-assets");
const REPO = "CoreosG/banneret-hub";
const INSTALL_BASE = `https://github.com/${REPO}/releases/latest/download`;

// PATH offer (PRD-MACH-service-stop-start-and-path R5, R6). These rules run last, so they match
// the already renamed text.
const SH_PRINT_PATH = String.raw`      if [ -n "$path_command" ]; then
        printf '  %s is not on your PATH yet. Add it with:\n\n    %s\n\n  Then open a new terminal and run %sbanneret%s.\n\n' "$bin_dir" "$path_command" "$bold" "$reset"
      else
        printf '  Add %s to your PATH, then run %sbanneret%s.\n\n' "$bin_dir" "$bold" "$reset"
      fi
`;
const SH_PATH_FUNCTIONS_ANCHOR =
  "# A t3 earlier on PATH runs instead; the PATH command adds this folder last.\n";
const shText = (name) =>
  NodeFS.readFileSync(NodePath.join(repoRoot, "scripts/banneret", name), "utf8");

// A mirror's checksums come from the mirror itself, so plain http would let anyone on the way
// replace both. The checks sit right after each script's own fail function.
const SH_AFTER_FAIL_ANCHOR = "# ANSI stays on stderr";
const SH_REQUIRE_HTTPS_MIRROR = `case "$base_url" in
  https://*) ;;
  *) fail "BANNERET_RELEASE_BASE_URL must be an https URL" ;;
esac

`;
const PS1_AFTER_FAIL_ANCHOR = "$terminal = -not [Console]::IsErrorRedirected";
const PS1_REQUIRE_HTTPS_MIRROR = `if (-not $baseUrl.StartsWith("https://", [StringComparison]::OrdinalIgnoreCase)) {
  Fail "BANNERET_RELEASE_BASE_URL must be an https URL"
}

`;

// A mirror also answers which version is newest, and its URL may carry a query. The snippets go
// right after each script reads the requested version, ahead of upstream's GitHub lookup.
const MIRROR_COMMENT = "mirror for releases/download (default: GitHub)";
const MIRROR_COMMENT_SHIPPED =
  "https mirror of releases/download and its latest*.yml feeds (default: GitHub)";
const SH_AFTER_VERSION_ANCHOR = 'version="${BANNERET_VERSION:-}"\n';
const PS1_AFTER_VERSION_ANCHOR = "$version = $env:BANNERET_VERSION\n";

/** [from, to, minimum count]: a count of 0 found means upstream changed the script; fail loudly. */
const shRules = [
  ["T3CODE_", "BANNERET_", 15],
  ["(default: ~/.t3)", "(default: ~/.banneret)", 1],
  // A mirror is reached over https only, and error text never repeats its URL, which can hold a token.
  [SH_AFTER_FAIL_ANCHOR, `${SH_REQUIRE_HTTPS_MIRROR}${SH_AFTER_FAIL_ANCHOR}`, 1],
  [
    String.raw`printf 'GET %s returned HTTP %s\n' "$1"`,
    // The file name alone: the query is dropped first, since it may hold a "/" of its own.
    'shown="${1%%\\?*}"; printf \'GET %s returned HTTP %s\\n\' "${shown##*/}"',
    1,
  ],
  [SH_AFTER_VERSION_ANCHOR, `${SH_AFTER_VERSION_ANCHOR}${shText("install-mirror.sh")}`, 1],
  ['"${base_url}/v${version}/SHA256SUMS"', '"$(release_url "v${version}/SHA256SUMS")"', 1],
  ['"${base_url}/v${version}/${archive}"', '"$(release_url "v${version}/${archive}")"', 1],
  [MIRROR_COMMENT, MIRROR_COMMENT_SHIPPED, 1],
  [`repo="pingdotgg/t3code"`, `repo="${REPO}"`, 1],
  [`$HOME/.t3}`, `$HOME/.banneret}`, 1],
  ["https://t3.codes/install.sh", `${INSTALL_BASE}/install.sh`, 1],
  ["${bin_dir}/t3", "${bin_dir}/banneret", 5],
  ["${bin_dir}/.t3.", "${bin_dir}/.banneret.", 1],
  ["${t3_home}/bin/t3", "${t3_home}/bin/banneret", 1],
  [`pwd)/t3"`, `pwd)/banneret"`, 1],
  ["command -v t3 ", "command -v banneret ", 1],
  ["Setting up the t3 command", "Setting up the banneret command", 1],
  // What the installer prints: the product name and the command to run.
  ["T3 Code", BRAND_NAME, 6],
  ["t3 install: ", "banneret install: ", 1],
  ["there is no t3 CLI", "there is no banneret CLI", 1],
  ["https://t3.codes/download", `https://github.com/${REPO}/releases`, 1],
  [`"t3 \${version}`, `"banneret \${version}`, 3],
  ["another t3 is already at", "another banneret is already at", 1],
  // The quoted path after it is "${bin_dir}/t3", renamed with the others above.
  ["Another t3 at %s runs first", "Another banneret at %s runs first", 1],
  ["Run %st3%s", "Run %sbanneret%s", 1],
  ["%st3 up%s", "%sbanneret up%s", 1],
  ["run %st3%s", "run %sbanneret%s", 2],
  [SH_PATH_FUNCTIONS_ANCHOR, `${shText("install-path.sh")}${SH_PATH_FUNCTIONS_ANCHOR}`, 1],
  [SH_PRINT_PATH, "      banneret_offer_path\n", 1],
];
const ps1Rules = [
  ["T3CODE_", "BANNERET_", 15],
  ["(default: ~\\.t3)", "(default: ~\\.banneret)", 1],
  [PS1_AFTER_FAIL_ANCHOR, `${PS1_REQUIRE_HTTPS_MIRROR}${PS1_AFTER_FAIL_ANCHOR}`, 1],
  // Get-ReleaseUrl trims the path; trimming the whole value would cut into a query.
  ['$env:BANNERET_RELEASE_BASE_URL.TrimEnd("/")', "$env:BANNERET_RELEASE_BASE_URL", 1],
  [PS1_AFTER_VERSION_ANCHOR, `${PS1_AFTER_VERSION_ANCHOR}${shText("install-mirror.ps1")}`, 1],
  ['"$baseUrl/v$version/SHA256SUMS"', '(Get-ReleaseUrl "v$version/SHA256SUMS")', 1],
  ['"$baseUrl/v$version/$archive"', '(Get-ReleaseUrl "v$version/$archive")', 1],
  [MIRROR_COMMENT, MIRROR_COMMENT_SHIPPED, 1],
  [`$repo = "pingdotgg/t3code"`, `$repo = "${REPO}"`, 1],
  [`Join-Path $HOME ".t3"`, `Join-Path $HOME ".banneret"`, 1],
  ["https://t3.codes/install.ps1", `${INSTALL_BASE}/install.ps1`, 1],
  [`Join-Path $binDir "t3.cmd"`, `Join-Path $binDir "banneret.cmd"`, 1],
  ["Get-Command t3 ", "Get-Command banneret ", 1],
  ["Run ${bold}t3$reset", "Run ${bold}banneret$reset", 2],
  ["${bold}t3 up$reset", "${bold}banneret up$reset", 1],
  ["Setting up the t3 command", "Setting up the banneret command", 1],
  // What the installer prints: the product name and the command to run.
  ["T3 Code", BRAND_NAME, 6],
  ["t3 install: ", "banneret install: ", 1],
  [`"t3 $version`, `"banneret $version`, 2],
  ["another t3 is already at", "another banneret is already at", 1],
  ["Another t3 at", "Another banneret at", 1],
  [
    '    Write-Host "  Run ${bold}banneret$reset to get started. For new windows, add $binDir to your PATH.`n"\n',
    shText("install-path.ps1"),
    1,
  ],
];

function transform(file, rules) {
  let text = NodeFS.readFileSync(NodePath.join(repoRoot, "scripts", file), "utf8");
  for (const [from, to, minimum] of rules) {
    const count = text.split(from).length - 1;
    if (count < minimum) {
      throw new Error(
        `${file}: expected at least ${minimum} of ${JSON.stringify(from)}, found ${count}`,
      );
    }
    text = text.split(from).join(to);
  }
  const header =
    file === "install.sh"
      ? "# Banneret Hub installer (unofficial T3 Code fork), generated from upstream's install.sh.\n"
      : "# Banneret Hub installer (unofficial T3 Code fork), generated from upstream's install.ps1.\n";
  const lines = text.split("\n");
  const insertAt = lines[0].startsWith("#!") ? 1 : 0;
  lines.splice(insertAt, 0, header.trimEnd());
  NodeFS.mkdirSync(outputDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(outputDir, file), lines.join("\n"));
  console.log(`wrote ${NodePath.join(outputDir, file)}`);
}

transform("install.sh", shRules);
transform("install.ps1", ps1Rules);
