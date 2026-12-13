// oxlint-disable effecttsgo/node-builtin-import -- reads source files to follow their imports.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { parseSync } from "vite-plus";
import { expect, it } from "vite-plus/test";

const serverSource = NodePath.resolve(import.meta.dirname, "..");
const repoRoot = NodePath.resolve(serverSource, "../../..");
const pluginKit = NodePath.join(repoRoot, "packages/banneret-plugin-kit") + NodePath.sep;

/** The specifiers a file still loads once its types are erased. */
function runtimeImports(file: string): string[] {
  const source = NodeFS.readFileSync(file, "utf8");
  const { module } = parseSync(file, source);
  return [
    ...module.staticImports
      .filter(({ entries }) => entries.length === 0 || entries.some((entry) => !entry.isType))
      .map((statement) => statement.moduleRequest.value),
    ...module.staticExports
      .flatMap((statement) => statement.entries)
      .flatMap((entry) =>
        entry.moduleRequest && !entry.isType ? [entry.moduleRequest.value] : [],
      ),
    ...module.dynamicImports.map(({ moduleRequest }) =>
      source.slice(moduleRequest.start + 1, moduleRequest.end - 1),
    ),
  ];
}

// The server reaches the plugin kit by path, and release builds do not install the kit's
// dependencies, so one package import there (zod) breaks the server's single executable.
// A full workspace install hides it, which is why this reads the source.
it("the plugin kit files the server bundles import no packages", () => {
  const queue = NodeFS.readdirSync(serverSource, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => NodePath.join(serverSource, name));
  const reached = new Set<string>();
  const packageImports: string[] = [];
  for (const file of queue) {
    for (const specifier of runtimeImports(file)) {
      const inKit = file.startsWith(pluginKit);
      if (!specifier.startsWith(".")) {
        if (inKit && !specifier.startsWith("node:")) {
          packageImports.push(`${NodePath.relative(repoRoot, file)} imports ${specifier}`);
        }
        continue;
      }
      const target = NodePath.resolve(NodePath.dirname(file), specifier);
      if (target.startsWith(pluginKit) && target.endsWith(".ts") && !reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }

  expect(reached.size).toBeGreaterThan(0);
  expect(packageImports).toEqual([]);
});
