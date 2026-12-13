// Build-time identity rewrite, so upstream files stay unedited: product name, T3CODE_* / T3_*
// variables, the t3code:// scheme, copy naming the `t3` command and (`cli: true`) the server's
// command and process title. Source and tests keep upstream's values; catalogs are re-keyed.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { brandEgress } from "./egress/brand.mjs";

export const OFFICIAL_NAME = "T3 Code";
export const BRAND_NAME = "Banneret Hub";
// Also Swedish genitive: "T3 Codes" becomes "Banneret Hubs".
const NAME_PATTERN = /\bT3 Code(?=s?\b)/g;
const CATALOG_PATTERN = /[\\/]i18n[\\/]translations[\\/]([A-Za-z-]+)\.json$/;
const SOURCE_PATTERN = /\.(?:[cm]?[jt]sx?)$/;
// The server bundles its own manifest, whose `repository` field names upstream.
const SERVER_MANIFEST = /[\\/]apps[\\/]server[\\/]package\.json$/;

/**
 * Official T3 Code variables that would point Banneret Hub at official state, and the names shipped
 * bundles use instead. Renamed on both sides of every handoff (service units, desktop shims, agent
 * shells, the WSL probe), since every producer and reader is in a rewritten bundle or installer.
 */
export const ENV_RENAMES = Object.freeze({
  T3CODE_RELAY_URL: "BANNERET_RELAY_URL",
  T3CODE_HOSTED_APP_URL: "BANNERET_HOSTED_APP_URL",
  T3CODE_CLERK_PUBLISHABLE_KEY: "BANNERET_CLERK_PUBLISHABLE_KEY",
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "BANNERET_CLERK_CLI_OAUTH_CLIENT_ID",
  T3CODE_HOME: "BANNERET_HOME",
  T3CODE_INSTALL_BIN_DIR: "BANNERET_INSTALL_BIN_DIR",
  T3CODE_CLI_PATH: "BANNERET_CLI_PATH",
  T3CODE_THREAD_ID: "BANNERET_THREAD_ID",
  T3CODE_LAN: "BANNERET_LAN",
  // The installer's knobs, which the server's hints and update path also name.
  T3CODE_RELEASE_BASE_URL: "BANNERET_RELEASE_BASE_URL",
  T3CODE_VERSION: "BANNERET_VERSION",
  T3CODE_CHANNEL: "BANNERET_CHANNEL",
  // The background service's own variables. Official T3's service sets them in its agent shells, so
  // a Banneret command run there would take T3's unit and launcher for its own.
  T3_BOOT_SERVICE_UNIT: "BANNERET_BOOT_SERVICE_UNIT",
  T3_SERVICE_LAUNCHER_CONTEXT: "BANNERET_SERVICE_LAUNCHER_CONTEXT",
});
const ENV_PATTERN = new RegExp(`\\b(?:${Object.keys(ENV_RENAMES).join("|")})\\b`, "g");

export const SCHEME = "banneret";
/**
 * The app-link scheme, so official T3 Code never opens our links, nor we its. Rules are anchored on
 * upstream's exact text, never a bare "t3code" (it also names attribution and user agents).
 * `[pattern, replacement, files]`: brand.test.ts fails when a rule stops matching one of `files`.
 */
export const SCHEME_RULES = [
  // Pair links, CORS origins: `t3code://pair`, "t3code-dev://app".
  [
    /\bt3code(-dev)?:\/\//g,
    `${SCHEME}$1://`,
    ["apps/server/src/httpCors.ts", "packages/shared/src/remote.ts"],
  ],
  // The desktop's registered scheme, and the prompt-link default.
  [
    /(_SCHEME = |scheme = )"t3code(-dev)?"/g,
    `$1"${SCHEME}$2"`,
    ["apps/desktop/src/electron/ElectronProtocol.ts", "packages/shared/src/promptLinks.ts"],
  ],
  // URL.protocol comparisons: "t3code:", "t3code-dev:".
  [
    /"t3code(-dev)?:"/g,
    `"${SCHEME}$1:"`,
    ["packages/shared/src/providerAuthReturnUrl.ts", "packages/shared/src/codexAuthHandoff.ts"],
  ],
  // Any-channel matchers: /^t3code(?:-[a-z]+)?:$/.
  [
    /\^t3code(?=\(\?:-\[a-z\]\+\)\?:\$)/g,
    `^${SCHEME}`,
    ["packages/shared/src/remote.ts", "packages/shared/src/promptLinks.ts"],
  ],
  // `${development ? "t3code-dev" : "t3code"}://auth/codex`.
  [
    /\? "t3code-dev" : "t3code"\}:\/\//g,
    `? "${SCHEME}-dev" : "${SCHEME}"}://`,
    ["packages/shared/src/codexAuthHandoff.ts"],
  ],
];

export const CLI_NAME = "banneret";
/**
 * Where upstream's server names its command `t3` to the user: the CLI definition (help, usage and
 * the `--version` banner), quoted commands in messages, the `t3@<version>` status line, and prose.
 * The runtime executable (`runtime/versions/<v>/t3`), the npm package `t3` (`npx t3@...`) and the
 * hidden `t3 checkpoint` commit messages keep upstream's name.
 */
const CLI_RULES = [
  [/\b(Command\.make\(|commandPath: \[)"t3"/g, `$1"${CLI_NAME}"`],
  // The installed launcher, looked up on PATH and in the install bin dir.
  [/\bresolveCommandPath\("t3"\)/g, `resolveCommandPath("${CLI_NAME}")`],
  [/(path\.join\((?:installBinDir|directory \|\| cwd), )"t3"\)/g, `$1"${CLI_NAME}")`],
  // The Windows launcher shim, looked up on PATH, in the install bin dir and in the recorded shims.
  // The POSIX launcher beside the Windows shim, as uninstall looks for them.
  [/("t3\.cmd" : )"t3"\)/g, `$1"${CLI_NAME}")`],
  [/"t3\.cmd"/g, `"${CLI_NAME}.cmd"`],
  // The installer records the launchers it writes; the Hub's is named after the CLI.
  [/(path\.basename\(launcher\) === )"t3"/g, `$1"${CLI_NAME}"`],
  // The Linux process name `ps` and monitors show.
  [/(writeFileSync\("\/proc\/self\/comm", )"t3"/g, `$1"${CLI_NAME}"`],
  // The update command the server tells the person to run.
  [/\["t3", "update"\]/g, `["${CLI_NAME}", "update"]`],
  // `t3 ...` and `t3` in messages, also as \`t3 ...\` inside template literals.
  [/(\\?`)t3(?= |\\?`)(?! checkpoint|\\?` npm)/g, `$1${CLI_NAME}`],
  [/(["'])t3(?= [a-z./-])/g, `$1${CLI_NAME}`],
  // `t3@${version}` in messages; `t3@${spec}` alone is an npm package spec.
  [/(?<=[ (])(?<!npx )t3@(?=\$\{)|(?<=`)t3@(?=\$\{[^}]*\} )/g, `${CLI_NAME}@`],
  [/(?<=\.local[\\/]bin[\\/])t3(?=[\s`"'])/g, CLI_NAME],
  // Prose: "Another t3 at", "so t3 did not", "(t3 service protect)", "Installed t3 ${version}".
  [/(?<=[A-Za-z0-9:,] |\()(?<!npx |-g )t3(?= [a-zA-Z(]| \$\{|\\?`)(?! checkpoint)/g, CLI_NAME],
];

/**
 * Web and desktop copy that names the command: the About row "t3 command", its "`t3`", and the
 * desktop's launcher messages. Their launcher is `banneret` too (`DesktopCliShim.launcherPath`).
 * Applied to every bundle and catalog, so translations are re-keyed. A `$context` ("verb, installs
 * the t3 command") is part of General Translation's key but not of the catalog, so it is left alone.
 */
const COMMAND_COPY_RULES = [
  [/(?<!installs the )\bt3 command\b/g, `${CLI_NAME} command`],
  [/`t3`/g, `\`${CLI_NAME}\``],
  // A command the copy tells the person to type, such as the owner message's `t3 service uninstall`.
  [/`t3 (?=(?:service|serve|update|pair|auth|triage|doctor|up)\b)/g, `\`${CLI_NAME} `],
];

/**
 * The server entry names its process `banneret`, so `ps` and Activity Monitor stop listing a `t3`
 * process (Linux also takes it as the thread name; Windows as the console title). The runtime
 * executable keeps upstream's `t3` file name. Anchored on upstream's first line of entrypoint code.
 */
const SERVER_ENTRY = /(?:^|[\\/])apps[\\/]server[\\/]src[\\/]bin\.ts$/;
const SERVER_ENTRY_ANCHOR = /^([ \t]*)process\.stdout\.on\("error", ignoreOutputError\);$/m;

export function titleServerEntry(code, file) {
  if (!SERVER_ENTRY.test(file)) return code;
  if (!SERVER_ENTRY_ANCHOR.test(code)) {
    throw new Error(
      `Banneret brand: ${file} no longer has the line the process title goes before; ` +
        "update SERVER_ENTRY_ANCHOR in scripts/banneret/brand.mjs.",
    );
  }
  return code.replace(
    SERVER_ENTRY_ANCHOR,
    `$1process.title = "${CLI_NAME}";\n$1process.stdout.on("error", ignoreOutputError);`,
  );
}

export function rebrandText(text, { cli = false } = {}) {
  let result = text.replace(NAME_PATTERN, BRAND_NAME).replace(ENV_PATTERN, (n) => ENV_RENAMES[n]);
  for (const [pattern, replacement] of SCHEME_RULES) result = result.replace(pattern, replacement);
  for (const [pattern, replacement] of COMMAND_COPY_RULES)
    result = result.replace(pattern, replacement);
  if (cli)
    for (const [pattern, replacement] of CLI_RULES) result = result.replace(pattern, replacement);
  return result;
}

export function rebrandSource(text, file, options) {
  return rebrandText(brandEgress(text, file), options);
}

function rebrandValue(value) {
  if (typeof value === "string") return rebrandText(value);
  if (Array.isArray(value)) return value.map(rebrandValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rebrandValue(v)]));
  }
  return value;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value)
      .toSorted()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

// An element never has a `v`; generaltranslation's `isVariable` is exactly that.
function isVariable(child) {
  return typeof child.v === "string";
}

// Mirrors generaltranslation's sanitizeJsxChildren: elements hash by content and branches only.
function sanitizeJsx(children) {
  if (Array.isArray(children)) return children.map(sanitizeJsx);
  if (!children || typeof children !== "object") return children;
  if (isVariable(children)) return { ...(children.k && { k: children.k }), v: children.v };
  const sanitized = {};
  if (children.c) sanitized.c = sanitizeJsx(children.c);
  if (children.d?.b) {
    sanitized.b = Object.fromEntries(
      Object.entries(children.d.b).map(([key, value]) => [key, sanitizeJsx(value)]),
    );
  }
  if (children.d?.t) sanitized.t = children.d.t;
  return sanitized;
}

/** General Translation's source hash (generaltranslation `hashSource`, no context or id). */
export function hashCatalogSource(source, dataFormat) {
  const hashed = dataFormat === "JSX" ? sanitizeJsx(source) : source;
  return NodeCrypto.createHash("sha256")
    .update(stableStringify({ source: hashed, dataFormat }))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Maps each English catalog key whose source names the product to the key the rewritten source
 * hashes to. Throws when an affected key cannot be reproduced, so a change to GT's hashing fails
 * the build instead of silently dropping translations.
 */
export function catalogKeyRenames(englishCatalog) {
  const renames = new Map();
  for (const [key, source] of Object.entries(englishCatalog)) {
    if (JSON.stringify(rebrandValue(source)) === JSON.stringify(source)) continue;
    const format = ["ICU", "JSX", "MESSAGE_TREE"].find((f) => hashCatalogSource(source, f) === key);
    if (format === undefined) {
      throw new Error(
        `Banneret brand: cannot reproduce translation key ${key} for ${JSON.stringify(source)}; ` +
          "General Translation hashing changed, update scripts/banneret/brand.mjs.",
      );
    }
    renames.set(key, hashCatalogSource(rebrandValue(source), format));
  }
  return renames;
}

export function rebrandCatalog(catalog, renames) {
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [renames.get(key) ?? key, rebrandValue(value)]),
  );
}

/**
 * Vite / Rolldown plugin. Rewrites the product name, environment variables and scheme in first-party
 * sources and re-keys the translation catalogs next to them. Pass `vite: true` from Vite configs so
 * it only runs in builds (tests keep asserting upstream's copy), and `cli: true` from the server
 * build to also rename the command.
 */
export function banneretBrandPlugin({ vite = false, cli = false } = {}) {
  const renamesByDir = new Map();
  const renamesFor = (dir) => {
    let renames = renamesByDir.get(dir);
    if (!renames) {
      const english = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "en.json"), "utf8"));
      renames = catalogKeyRenames(english);
      renamesByDir.set(dir, renames);
    }
    return renames;
  };
  return {
    name: "banneret:brand",
    ...(vite
      ? {
          apply: "build",
          enforce: "pre",
          transformIndexHtml: { order: "post", handler: rebrandText },
        }
      : {}),
    load(id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      if (cli && file.endsWith("/banneret/skills/defaults.ts")) {
        const dir = NodePath.join(NodePath.dirname(file), "defaults");
        const texts = NodeFS.readdirSync(dir)
          .sort()
          .map((name) => NodeFS.readFileSync(NodePath.join(dir, name, "SKILL.md"), "utf8"));
        return { code: "export const defaultText = " + JSON.stringify(texts), moduleType: "js" };
      }
      if (!CATALOG_PATTERN.test(file) || file.includes("node_modules")) return null;
      const catalog = JSON.parse(NodeFS.readFileSync(file, "utf8"));
      const code = JSON.stringify(rebrandCatalog(catalog, renamesFor(NodePath.dirname(file))));
      return vite ? code : { code, moduleType: "json" };
    },
    // Ahead of the General Translation compiler, whose own hook is "pre": it hashes each message from
    // the text it is given, so the hashes must come from the rewritten text the renamed keys match.
    transform: {
      order: "pre",
      handler(code, id) {
        const file = id.split("?")[0];
        if (SERVER_MANIFEST.test(file)) return { code: brandEgress(code, file), map: null };
        if (!SOURCE_PATTERN.test(file) || file.includes("node_modules")) return null;
        const text = rebrandSource(code, file, { cli });
        const rebranded = cli ? titleServerEntry(text, file) : text;
        return rebranded === code ? null : { code: rebranded, map: null };
      },
    },
  };
}

/** Every desktop bundle gets the identity rewrite, ahead of its own plugins. */
export const banneretDesktopPack = (entries) =>
  entries.map((entry) => ({ ...entry, plugins: [banneretBrandPlugin(), entry.plugins] }));
