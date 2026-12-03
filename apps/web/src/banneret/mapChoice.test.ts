import type { BanneretMapEntry } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { chooseMap, rememberMap } from "./mapChoice";

const plans: BanneretMapEntry[] = ["accounts", "reports", "help"].map((id) => ({
  id,
  title: id,
  location: { source: "file", path: `/plans/${id}.json` },
  map: null,
}));

it("restores selection per workspace with a URL override and falls back after removal", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  try {
    rememberMap("work", "reports");
    rememberMap("release", "help");
    expect(chooseMap(plans, "work", undefined)?.id).toBe("reports");
    expect(chooseMap(plans, "release", undefined)?.id).toBe("help");
    expect(chooseMap(plans, "work", "help")?.id).toBe("help");
    expect(chooseMap([plans[0]!, plans[2]!], "work", "reports")?.id).toBe("accounts");
    expect(chooseMap([], "work", undefined)).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("still picks a plan when storage is disabled", () => {
  const unavailable = () => {
    throw new Error("Storage is disabled.");
  };
  vi.stubGlobal("localStorage", { getItem: unavailable, setItem: unavailable });
  try {
    expect(() => rememberMap("work", "reports")).not.toThrow();
    expect(chooseMap(plans, "work", "help")?.id).toBe("help");
    expect(chooseMap(plans, "work", undefined)?.id).toBe("accounts");
  } finally {
    vi.unstubAllGlobals();
  }
});
