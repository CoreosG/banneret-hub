import type { ContextMenuItem } from "@t3tools/contracts";

export interface MoveMenuEntry<T extends string> extends ContextMenuItem<T> {
  readonly machine: string;
  readonly workspaceHeader?: true;
  readonly reason?: string;
}

const moveEntries = new WeakMap<object, readonly MoveMenuEntry<string>[]>();

export function moveSubmenu<T extends string>(entries: readonly MoveMenuEntry<T>[]) {
  moveEntries.set(entries, entries);
  return entries;
}

export function hasMoveMenu(items: readonly ContextMenuItem<string>[]) {
  return items.some((item) => item.children !== undefined && moveEntries.has(item.children));
}

export function isMoveMenuOpen() {
  return document.querySelector("[data-move-menu]") !== null;
}

function shortenMovePath(path: string) {
  const home = /^(?:[a-z]:[\\/]Users[\\/][^\\/]+|\/(?:home|Users)\/[^/]+)(?=[\\/]|$)/i;
  const display = path.replace(home, "~");
  const characters = Array.from(display);
  return characters.length <= 34
    ? display
    : `${characters.slice(0, 13).join("")}…${characters.slice(-20).join("")}`;
}

interface DestinationSection {
  element: HTMLDivElement;
  header?: Element;
  rows: { button: HTMLButtonElement; text: string }[];
}

export function presentMoveSubmenu(
  entries: readonly ContextMenuItem<string>[],
  menu: HTMLDivElement,
  inner: HTMLDivElement,
) {
  const destinations = moveEntries.get(entries);
  if (!destinations) {
    if (hasMoveMenu(entries)) menu.dataset.moveMenu = "";
    return;
  }
  menu.style.minWidth = "min(17rem, calc(100vw - 0.5rem))";
  const groups: { element: HTMLDivElement; sections: DestinationSection[] }[] = [];
  let rowCount = 0;
  const elements = [...inner.children];
  for (const [index, item] of destinations.entries()) {
    const element = elements[index]!;
    if (item.workspaceHeader) {
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", item.label);
      group.className = "ps-2";
      const machine = groups.at(-1)!;
      machine.sections.push({
        element: group,
        ...(item.header ? { header: element } : {}),
        rows: [],
      });
      machine.element.append(group);
      if (item.header) {
        group.append(element);
        continue;
      }
    } else if (item.header) {
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", item.label);
      group.className = "border-b border-border last:border-b-0";
      element.className = "px-2 py-1.5 text-xs font-semibold";
      const scratch = document.createElement("div");
      group.append(element, scratch);
      groups.push({ element: group, sections: [{ element: scratch, rows: [] }] });
      inner.append(group);
      continue;
    }

    const button = element as HTMLButtonElement;
    button.setAttribute("aria-label", `${item.label}, ${item.machine}`);
    const path = item.detail;
    if (path) button.lastElementChild!.remove();
    const label = button.lastElementChild!;
    if (item.workspaceHeader) label.classList.add("font-semibold");
    if (path || item.reason) {
      button.setAttribute("aria-description", [path, item.reason].filter(Boolean).join(". "));
    }
    if (path) {
      button.title = path;
      button.style.pointerEvents = "auto";
      if (item.disabled) button.style.cursor = "not-allowed";
    }
    const shortPath = path && shortenMovePath(path);
    for (const detail of [shortPath, item.reason]) {
      if (!detail) continue;
      const line = document.createElement("span");
      line.className = "block truncate text-xs leading-4 text-muted-foreground";
      line.textContent = detail;
      label.append(line);
    }
    const section = groups.at(-1)!.sections.at(-1)!;
    section.rows.push({
      button,
      text: [item.label, path, shortPath, item.machine, section.element.getAttribute("aria-label")]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    });
    section.element.append(button);
    rowCount++;
  }

  if (rowCount <= 8) {
    if (!inner.querySelector("button:not(:disabled)"))
      queueMicrotask(() => menu.focus({ preventScroll: true }));
    return;
  }
  const search = document.createElement("input");
  search.type = "search";
  search.tabIndex = -1;
  search.placeholder = "Search destinations";
  search.setAttribute("aria-label", search.placeholder);
  search.className =
    "mx-1 my-1 block w-[calc(100%-0.5rem)] rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground outline-none focus-visible:border-ring";
  menu.prepend(search);
  inner.style.maxHeight = "calc(100vh - 3.5rem)";
  const empty = document.createElement("div");
  empty.setAttribute("role", "status");
  empty.className = "px-2 py-1.5 text-sm text-muted-foreground";
  empty.textContent = "No matching destinations.";

  search.addEventListener("input", () => {
    const query = search.value.trim().toLowerCase();
    let hasMatches = false;
    for (const machine of groups) {
      let machineHasMatches = false;
      for (const { element, header, rows } of machine.sections) {
        const matching = rows
          .filter(({ text }) => text.includes(query))
          .map(({ button }) => button);
        machineHasMatches ||= matching.length > 0;
        const offset = header ? 1 : 0;
        // The menu's arrow-key handling skips rows that are out of the DOM.
        if (
          element.children.length !== matching.length + offset ||
          matching.some((button, index) => element.children[index + offset] !== button)
        ) {
          element.replaceChildren(...(header ? [header, ...matching] : matching));
        }
        element.hidden = matching.length === 0;
      }
      machine.element.hidden = !machineHasMatches;
      hasMatches ||= machineHasMatches;
    }
    if (hasMatches) empty.remove();
    else inner.append(empty);
    inner.scrollTop = 0;
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || event.key === "Tab") return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") return;
    event.stopPropagation();
  });
  inner.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" || event.target !== inner.querySelector("button:not(:disabled)"))
      return;
    event.preventDefault();
    event.stopPropagation();
    search.focus({ preventScroll: true });
  });
  // The shared menu sets its default focus after it mounts.
  queueMicrotask(() => search.focus({ preventScroll: true }));
}
