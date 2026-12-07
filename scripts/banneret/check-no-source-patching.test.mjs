import * as NodeAssert from "node:assert/strict";
import { test } from "vite-plus/test";

import { checkSource } from "./check-no-source-patching.mjs";

test("rejects a fork plugin even when its hook uses a quoted key and a handler", () => {
  const source = `export default {
    name: "source-patch",
    ["transform"]: { handler: (code) => code.replace("before", "after") },
  };`;
  NodeAssert.match(checkSource("scripts/banneret/fixture.mjs", source).join("\n"), /transform/);
});

test("rejects extra hooks in the brand module and permits its existing hooks", () => {
  const source = `export default {
    name: "banneret:brand",
    load() {},
    transform() {},
    transformIndexHtml() {},
    renderChunk() {},
  };`;
  NodeAssert.deepEqual(checkSource("scripts/banneret/brand.mjs", source), [
    "scripts/banneret/brand.mjs:6: renderChunk hook",
  ]);
});

test("permits unchanged upstream hooks and rejects edits and duplicate hooks", () => {
  const file = "apps/mobile/vite.config.ts";
  const upstream = 'const plugin = { name: "upstream", load() { return "before"; } };';
  NodeAssert.deepEqual(checkSource(file, upstream, upstream), []);
  NodeAssert.match(
    checkSource(file, upstream.replace("before", "after"), upstream)[0],
    /load hook/,
  );
  NodeAssert.match(
    checkSource(
      file,
      upstream + "\n" + upstream.replace("const plugin", "const other"),
      upstream,
    )[0],
    /load hook/,
  );
});

test("checks which fork exports a Vite config wires into the build", () => {
  const file = "apps/web/vite.config.ts";
  const config = 'import { defineConfig } from "../../scripts/banneret/webVite.mjs";';
  NodeAssert.deepEqual(
    checkSource(file, config + "\nexport default defineConfig(() => ({}));"),
    [],
  );
  NodeAssert.match(
    checkSource(file, config.replace("defineConfig", "banneretBrandPlugin"))[0],
    /webVite\.mjs/,
  );
  const plugin = 'export default { plugins: [import("../../scripts/banneret/fixture.mjs")] };';
  NodeAssert.match(checkSource(file, plugin)[0], /fixture\.mjs/);
});

test("ignores plain functions, comments and string contents", () => {
  const source = `// transform() {}
    const sample = "load() {}";
    function transform(file) { return file; }`;
  NodeAssert.deepEqual(checkSource("scripts/banneret/make-install-scripts.mjs", source), []);
});
