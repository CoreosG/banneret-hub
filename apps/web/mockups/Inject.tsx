import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";

type Place = "before" | "after" | "first" | "last" | "replace";

/**
 * Renders `children` inside the real page, next to the element `anchor` finds, so a new piece is
 * seen where it will live without wiring it into the product page. `replace` hides the anchor.
 */
export function Inject({
  anchor,
  place,
  children,
}: {
  readonly anchor: () => Element | null | undefined;
  readonly place: Place;
  readonly children?: ReactNode;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  // The anchor is a fresh closure on every render; it only matters when attaching.
  const find = useEffectEvent(() => anchor());
  useEffect(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    let hidden: HTMLElement | null = null;
    const attach = () => {
      if (element.isConnected) return;
      const target = find();
      if (!target) return;
      if (hidden) hidden.style.display = "";
      hidden = null;
      if (place === "before") target.before(element);
      else if (place === "first") target.prepend(element);
      else if (place === "last") target.append(element);
      else target.after(element);
      if (place === "replace") {
        hidden = target as HTMLElement;
        hidden.style.display = "none";
      }
      setHost(element);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      element.remove();
      if (hidden) hidden.style.display = "";
    };
  }, [place]);
  // The capture script waits for every pending slot to find its anchor.
  return host ? createPortal(children, host) : <span data-mockup-pending hidden />;
}

/** The first element matching `selector` whose own text is exactly `text`. */
export function byText(selector: string, text: string, root: ParentNode = document) {
  return [...root.querySelectorAll(selector)].find(
    (element) => element.textContent?.trim() === text,
  );
}

/** The Settings section under this heading. */
export function settingsSection(title: string) {
  return byText("h2", title)?.closest("section");
}
