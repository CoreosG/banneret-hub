import type { ContextMenuItem } from "@t3tools/contracts";

export interface MoveMenuEntry<T extends string> extends ContextMenuItem<T> {
  readonly machine: string;
  readonly path?: string;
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
  const groups: { element: HTMLDivElement; rows: { button: HTMLButtonElement; text: string }[] }[] =
    [];
  const elements = [...inner.children];
  for (const [index, item] of destinations.entries()) {
    const element = elements[index]!;
    if (item.header) {
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", item.label);
      group.className = "border-b border-border last:border-b-0";
      group.append(element);
      groups.push({ element: group, rows: [] });
      inner.append(group);
      continue;
    }

    const button = element as HTMLButtonElement;
    button.setAttribute("aria-label", `${item.label}, ${item.machine}`);
    const label = button.lastElementChild!;
    if (item.path || item.reason) {
      button.setAttribute("aria-description", [item.path, item.reason].filter(Boolean).join(". "));
    }
    if (item.path) {
      button.title = item.path;
      button.style.pointerEvents = "auto";
      if (item.disabled) button.style.cursor = "not-allowed";
    }
    for (const detail of [item.path && shortenMovePath(item.path), item.reason]) {
      if (!detail) continue;
      const line = document.createElement("span");
      line.className = "block truncate text-xs leading-4 text-muted-foreground";
      line.textContent = detail;
      label.append(line);
    }
    const group = groups.at(-1)!;
    group.rows.push({
      button,
      text: [item.label, item.path, item.path && shortenMovePath(item.path), item.machine]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    });
    group.element.append(button);
  }

  if (destinations.length - groups.length <= 8) {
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
    for (const { element, rows } of groups) {
      const matching = rows.filter((row) => row.text.includes(query));
      hasMatches ||= matching.length > 0;
      // The menu's arrow-key handling skips rows that are out of the DOM.
      element.replaceChildren(element.firstElementChild!, ...matching.map(({ button }) => button));
      element.hidden = matching.length === 0;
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
