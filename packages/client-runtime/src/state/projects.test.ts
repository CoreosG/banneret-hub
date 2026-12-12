import { describe, expect, it } from "vite-plus/test";

import { inferProjectTitleFromPath, resolveProjectPathForDispatch } from "./projects.ts";

describe("resolveProjectPathForDispatch", () => {
  it("collapses dot segments in a typed absolute path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("/home/me/code/app/..", null, "Linux");
    expect(path).toBe("/home/me/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("/home/me/./code/../app/", "/workspace", "Linux")).toBe(
      "/home/me/app",
    );
    expect(resolveProjectPathForDispatch("C:\\Users\\me\\app\\..", null, "Win32")).toBe(
      "C:\\Users\\me",
    );
    expect(resolveProjectPathForDispatch("//server/share/app/..", null, "win32")).toBe(
      "//server/share",
    );
    expect(inferProjectTitleFromPath("//server/share")).toBe("share");
    expect(resolveProjectPathForDispatch("///home/me/../other", null, "Linux")).toBe("/home/other");
  });

  it("starts again where a home, absolute, drive or UNC path is typed after the browsed folder", () => {
    // Absolute paths, typed after the browser's ~/ start or after a folder it browsed into.
    expect(resolveProjectPathForDispatch("~//Users/me/work/app", null, "MacIntel")).toBe(
      "/Users/me/work/app",
    );
    expect(resolveProjectPathForDispatch("~/work//Users/me/app/", null, "Linux")).toBe(
      "/Users/me/app",
    );
    // Home paths: the server expands ~, so no literal "~" folder is made.
    expect(resolveProjectPathForDispatch("~/~/work/app", null, "MacIntel")).toBe("~/work/app");
    expect(resolveProjectPathForDispatch("/Users/me/work/~/app", null, "MacIntel")).toBe("~/app");
    expect(resolveProjectPathForDispatch("~/work/~", null, "Linux")).toBe("~");
    // Windows drive and UNC paths.
    expect(resolveProjectPathForDispatch("~/C:\\Users\\me\\app", null, "Win32")).toBe(
      "C:\\Users\\me\\app",
    );
    expect(resolveProjectPathForDispatch("C:\\Users\\D:\\app", null, "Win32")).toBe("D:\\app");
    expect(resolveProjectPathForDispatch("~/\\\\server\\share\\app", null, "Win32")).toBe(
      "\\\\server\\share\\app",
    );
    // Plain relative input stays under the browsed folder.
    expect(resolveProjectPathForDispatch("~/work/app", null, "MacIntel")).toBe("~/work/app");
    expect(resolveProjectPathForDispatch("/Users/me/work/app", null, "MacIntel")).toBe(
      "/Users/me/work/app",
    );
  });
});
