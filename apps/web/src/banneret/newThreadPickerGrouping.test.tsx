import { describe, expect, it, vi } from "vite-plus/test";

import type { CommandPaletteActionItem } from "../components/CommandPalette.logic";
import {
  groupByMachine,
  notHeardFromRow,
  notHeardFromRows,
  notHeardFromText,
  numberProjectRows,
  type PickerMachine,
} from "./newThreadPickerGrouping";

const queries = vi.hoisted(() => [] as Array<{ label: string; tag: string; staleTimeMs?: number }>);
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  return {
    ...original,
    createEnvironmentRpcQueryAtomFamily: ((runtime, options) => {
      queries.push(options);
      return original.createEnvironmentRpcQueryAtomFamily(runtime, options);
    }) as typeof original.createEnvironmentRpcQueryAtomFamily,
  };
});

const machine = (
  environmentId: string,
  label: string,
  extra: Partial<PickerMachine> = {},
): PickerMachine => ({ environmentId, label, primary: false, silentSince: null, ...extra });

const THIS = machine("pc", "Workstation", { primary: true });
const SERVER = machine("srv", "Dev server");
const ALPHA = machine("alpha", "Alpha box");
const SILENT = machine("lap", "Laptop", { silentSince: 0 });

const item = (value: string, title: string, shortcut?: "chat.newWithoutProject") =>
  ({
    kind: "action",
    value,
    title,
    searchTerms: [],
    icon: null,
    run: async () => undefined,
    ...(shortcut ? { shortcutCommand: shortcut } : {}),
  }) as CommandPaletteActionItem;

const title = (id: string) =>
  `No project · ${{ pc: "Workstation", srv: "Dev server", alpha: "Alpha box", lap: "Laptop" }[id]}`;

// The last row belongs to a machine that later goes silent: its project row must not show.
const flat = [
  item("new-thread-in:srv:api", "api"),
  item("new-thread-in:no-project", title("pc"), "chat.newWithoutProject"),
  item("new-thread-in:no-project-on:srv", title("srv")),
  item("new-thread-in:no-project-on:alpha", title("alpha")),
  item("new-thread-in:pc:web", "web"),
  item("new-thread-in:alpha:zed", "zed"),
  item("new-thread-in:pc:docs", "docs"),
  item("new-thread-in:lap:old", "old laptop project"),
];

describe("groupByMachine", () => {
  const group = (machines: ReadonlyArray<PickerMachine>, items = flat) =>
    groupByMachine({ items, machines, noProjectTitle: title });

  it("orders this machine, then connected machines A to Z, then machines not heard from", () => {
    const groups = group(
      [SERVER, SILENT, ALPHA, THIS],
      [...flat, notHeardFromRow(SILENT, 7_200_000)],
    )!;
    expect(groups.map((g) => g.label)).toEqual([
      "Workstation",
      "Alpha box",
      "Dev server",
      "Laptop",
    ]);
  });

  it("starts each group with its No project row, then its projects in the shown order", () => {
    const groups = group([THIS, SERVER, ALPHA], flat.slice(0, -1))!;
    expect(groups.map((g) => g.items.map((i) => i.title))).toEqual([
      ["No project · Workstation", "web", "docs"],
      ["No project · Alpha box", "zed"],
      ["No project · Dev server", "api"],
    ]);
  });

  it("lists pinned machines first, then keeps the usual order", () => {
    const groups = group(
      [THIS, { ...SERVER, pinned: true }, ALPHA, SILENT],
      [...flat, notHeardFromRow(SILENT, 7_200_000)],
    )!;
    expect(groups.map((g) => g.label)).toEqual([
      "Dev server",
      "Workstation",
      "Alpha box",
      "Laptop",
    ]);
  });

  it("orders pinned machines among themselves the same way, silent ones last", () => {
    const groups = group(
      [{ ...SILENT, pinned: true }, { ...SERVER, pinned: true }, { ...ALPHA, pinned: true }, THIS],
      [...flat, notHeardFromRow(SILENT, 7_200_000)],
    )!;
    expect(groups.map((g) => g.label)).toEqual([
      "Alpha box",
      "Dev server",
      "Laptop",
      "Workstation",
    ]);
  });

  it("numbers project rows from the pinned machine down", () => {
    const groups = group([THIS, { ...SERVER, pinned: true }, ALPHA], flat.slice(0, -1))!;
    expect(groups[0]!.items.map((i) => [i.title, i.shortcutCommand])).toEqual([
      ["No project · Dev server", undefined],
      ["api", "thread.jump.1"],
    ]);
  });

  it("leaves out a machine that is expected to be silent: no line and no rows", () => {
    const expected = { ...SILENT, expectedSilent: true };
    const machines = [THIS, SERVER, ALPHA, expected];
    const groups = group(machines, [...flat, ...notHeardFromRows(machines, 7_200_000)])!;
    expect(groups.map((g) => g.label)).toEqual(["Workstation", "Alpha box", "Dev server"]);
    expect(groups.flatMap((g) => g.items.map((i) => i.title))).not.toContain("old laptop project");
  });

  it("gives a machine not heard from one line and no rows", () => {
    const silent = [...flat, notHeardFromRow(SILENT, 7_200_000)];
    const last = group([THIS, SERVER, ALPHA, SILENT], silent)!.at(-1)!;
    expect(last.label).toBe("Laptop");
    expect(last.items).toHaveLength(1);
    expect(last.items[0]).toMatchObject({ title: "Not heard from for 2 hours", disabled: true });
  });

  it("says a link-only machine is not answering instead of promising its projects", () => {
    const linked = machine("far", "Far box", { silentSince: 0, via: "Workstation" });
    expect(notHeardFromRow(linked, 60_000).description).toBe(
      "Linked through Workstation; not answering.",
    );
    expect(notHeardFromRow(SILENT, 60_000).description).toBe(
      "Its projects show here again when it reconnects.",
    );
  });

  it("numbers project rows across groups and skips No project rows", () => {
    const groups = group([THIS, SERVER, ALPHA], flat.slice(0, -1))!;
    const shortcuts = groups.flatMap((g) =>
      g.items.map((i) => [String(i.title), i.shortcutCommand] as const),
    );
    expect(shortcuts).toEqual([
      ["No project · Workstation", "chat.newWithoutProject"],
      ["web", "thread.jump.1"],
      ["docs", "thread.jump.2"],
      ["No project · Alpha box", undefined],
      ["zed", "thread.jump.3"],
      ["No project · Dev server", undefined],
      ["api", "thread.jump.4"],
    ]);
  });

  it("leaves the list alone when a row belongs to no known machine", () => {
    expect(group([THIS], flat)).toBeNull();
  });

  it("drops a machine's group when search leaves it nothing", () => {
    const groups = group([THIS, SERVER, ALPHA], [item("new-thread-in:alpha:zed", "zed")])!;
    expect(groups.map((g) => g.label)).toEqual(["Alpha box"]);
  });
});

describe("notHeardFromRows", () => {
  it("reports each silent machine except the ones expected to be silent", () => {
    const often = machine("often", "Travel laptop", { silentSince: 0, expectedSilent: true });
    expect(notHeardFromRows([THIS, SILENT, often], 60_000).map((row) => row.value)).toEqual([
      notHeardFromRow(SILENT, 60_000).value,
    ]);
  });
});

describe("numberProjectRows", () => {
  it("stops numbering after nine rows", () => {
    const rows = Array.from({ length: 11 }, (_, i) => item(`new-thread-in:pc:p${i}`, `p${i}`));
    const numbered = numberProjectRows(rows);
    expect(numbered[8]!.shortcutCommand).toBe("thread.jump.9");
    expect(numbered[9]!.shortcutCommand).toBeUndefined();
  });
});

describe("notHeardFromText", () => {
  it("uses the machine status words, never offline", () => {
    expect(notHeardFromText(0, 30_000)).toBe("Not heard from for less than a minute");
    expect(notHeardFromText(0, 60_000)).toBe("Not heard from for 1 minute");
    expect(notHeardFromText(0, 7_200_000)).toBe("Not heard from for 2 hours");
    expect(notHeardFromText(0, 3 * 86_400_000)).toBe("Not heard from for 3 days");
  });
});

describe("link health probe", () => {
  it("reuses one probe of the linked machines for 30 seconds across palette opens", async () => {
    await import("./pickerLinkHealth");
    const probe = queries.find((query) => query.label === "banneret:new-thread-picker:link-health");
    expect(probe).toMatchObject({ tag: "peerLinks.list", staleTimeMs: 30_000 });
  });
});
