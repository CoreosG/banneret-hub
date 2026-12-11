import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { UsageSection } from "./PersonControls";

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("UsageSection", () => {
  it("shows each window's percentage and nothing about when it resets", () => {
    const markup = renderToStaticMarkup(
      <UsageSection
        usage={[
          { provider: "claude", window: "5h", usedPercent: 41.6, resetsAt: "2031-01-02T03:04:05Z" },
          { provider: "other", window: "daily", usedPercent: 7, resetsAt: null },
        ]}
      />,
    );
    expect(text(markup)).toBe("Usage Claude · 5-hour 42% other · daily 7%");
    expect(markup).not.toContain("2031");
  });

  it("draws nothing when no usage is shared", () => {
    expect(renderToStaticMarkup(<UsageSection usage={[]} />)).toBe("");
  });
});
