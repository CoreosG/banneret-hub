import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { parseSync } from "vite-plus";

const rewritingHooks = new Set([
  "resolveId",
  "resolveDynamicImport",
  "load",
  "transform",
  "transformIndexHtml",
  "renderChunk",
  "renderDynamicImport",
  "generateBundle",
  "writeBundle",
  "banner",
  "footer",
  "intro",
  "outro",
]);

const allowedHooks = [
  // The existing brand plugin substitutes identity in source, catalogs and HTML.
  ["scripts/banneret/brand.mjs", "banneret:brand", ["load", "transform", "transformIndexHtml"]],
  // Upstream sets the initial web title before the app loads.
  ["apps/web/vite.config.ts", "t3code:bootstrap-title", ["transformIndexHtml"]],
  // The identity test adds a synthetic entry module without rewriting a source file.
  ["scripts/banneret/identity-bundle.test.ts", "banneret:identity-entry", ["resolveId", "load"]],
];
// make-install-scripts.mjs writes installer artifacts with a plain transform function.

const allowedImports = {
  // The desktop config wraps existing pack entries with the brand plugin.
  "apps/desktop/vite.config.ts": ["scripts/banneret/brand.mjs", "banneretDesktopPack"],
  // The server pack helper applies the brand plugin and sets dependency bundling.
  "apps/server/vite.config.ts": ["scripts/banneret/serverPack.ts", "banneretServerPack"],
  // The web config applies the brand plugin to the Vite build.
  "apps/web/vite.config.ts": ["scripts/banneret/brand.mjs", "banneretBrandPlugin"],
};

const viteConfig = /^apps\/[^/]+\/vite\.config\.ts$/;

function staticString(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
}

function keyName(key, computed) {
  return !computed && key?.type === "Identifier" ? key.name : staticString(key);
}

function collect(file, source) {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const hooks = [];
  const imports = [];

  function visit(node, plugin) {
    if (!node?.type) return;
    if (node.type === "ObjectExpression") {
      const nameProperty = node.properties.find(
        (property) => keyName(property.key, property.computed) === "name",
      );
      plugin = staticString(nameProperty?.value) ?? plugin;
      for (const property of node.properties) {
        const name = keyName(property.key, property.computed);
        if (rewritingHooks.has(name)) hooks.push({ node: property, name, plugin });
      }
    }
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression") {
      const name = keyName(node.left.property, node.left.computed);
      if (rewritingHooks.has(name)) hooks.push({ node, name, plugin });
    }
    if (node.type === "ImportDeclaration" && node.importKind !== "type") {
      const bindings = node.specifiers.filter((specifier) => specifier.importKind !== "type");
      if (bindings.length || node.specifiers.length === 0) {
        imports.push({ node, source: node.source, bindings });
      }
    }
    if (node.type === "ImportExpression") imports.push({ node, source: node.source });
    if (
      (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
      node.exportKind !== "type" &&
      node.source
    ) {
      imports.push({ node, source: node.source });
    }
    if (node.type === "CallExpression" && node.callee.name === "require") {
      imports.push({ node, source: node.arguments[0] });
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) visit(child, plugin);
      } else {
        visit(value, plugin);
      }
    }
  }

  visit(program);
  return { hooks, imports };
}

export function checkSource(file, source, upstream = "") {
  const { hooks, imports } = collect(file, source);
  const violations = [];
  const fingerprint = ({ plugin, node }, text) =>
    JSON.stringify([plugin, text.slice(node.start, node.end)]);
  const upstreamHooks = collect(file, upstream).hooks.map((hook) => fingerprint(hook, upstream));
  const report = (node, message) => {
    const line = source.slice(0, node.start).split("\n").length;
    violations.push(`${file}:${line}: ${message}`);
  };

  for (const hook of hooks) {
    const index = upstreamHooks.indexOf(fingerprint(hook, source));
    if (index >= 0) {
      upstreamHooks.splice(index, 1);
      continue;
    }
    if (
      allowedHooks.some(
        ([path, plugin, names]) =>
          path === file && plugin === hook.plugin && names.includes(hook.name),
      )
    ) {
      continue;
    }
    report(hook.node, `${hook.name} hook`);
  }

  if (viteConfig.test(file)) {
    for (const entry of imports) {
      const specifier = staticString(entry.source)?.split(/[?#]/)[0];
      if (!specifier) continue;
      const target = specifier.startsWith(".")
        ? NodePath.posix.join(NodePath.posix.dirname(file), specifier)
        : specifier.replace(/^\//, "");
      if (!target.startsWith("scripts/banneret/")) continue;
      const [path, name] = allowedImports[file] ?? [];
      if (
        target === path &&
        entry.bindings?.length &&
        entry.bindings.every(
          (binding) => (binding.imported?.name ?? binding.imported?.value) === name,
        )
      ) {
        continue;
      }
      report(entry.node, `fork plugin import from ${target}`);
    }
  }
  return violations;
}

if (import.meta.main) {
  const root = NodePath.resolve(import.meta.dirname, "../..");
  const read = (file) => NodeFS.readFileSync(NodePath.resolve(root, file), "utf8");
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const tag = `refs/upstream-tags/${read("scripts/banneret/UPSTREAM_TAG").trim()}`;
  const upstreamFiles = new Set(git("ls-tree", "-r", "--name-only", "-z", tag, "apps").split("\0"));
  const files = git(
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "scripts/banneret/",
    ":(glob)apps/*/vite/**",
    ":(glob)apps/*/vite.config.ts",
  ).split("\0");
  const violations = [...new Set(files)]
    .filter((file) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file))
    .flatMap((file) =>
      checkSource(file, read(file), upstreamFiles.has(file) ? git("show", `${tag}:${file}`) : ""),
    );

  if (violations.length) {
    console.error(violations.join("\n"));
    console.error(
      "Upstream source must not be patched at build or test time. Add a one-line call in the " +
        "upstream source file and put the implementation in a banneret/ file. The hook budget allows up to 900 lines.",
    );
    process.exitCode = 1;
  }
}
