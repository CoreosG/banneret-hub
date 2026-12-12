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

  it("takes an absolute path typed after the browser's ~/ start as that path, not one under home", () => {
    expect(resolveProjectPathForDispatch("~//Users/me/work/app", null, "MacIntel")).toBe(
      "/Users/me/work/app",
    );
    expect(resolveProjectPathForDispatch("~//Users/me/work/app/", null, "Linux")).toBe(
      "/Users/me/work/app",
    );
    expect(resolveProjectPathForDispatch("~/C:\\Users\\me\\app", null, "Win32")).toBe(
      "C:\\Users\\me\\app",
    );
    // A folder under home stays home-relative.
    expect(resolveProjectPathForDispatch("~/work/app", null, "MacIntel")).toBe("~/work/app");
  });
});
