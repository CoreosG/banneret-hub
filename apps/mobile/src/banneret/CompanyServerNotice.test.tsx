import { EnvironmentId, ThreadId, type SourceSignIn } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ permitted: true, subscribe: vi.fn() }));

vi.mock("@effect/atom-react", () => ({ useAtomValue: (value: unknown) => value }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcSubscriptionAtomFamily: () => state.subscribe,
}));
vi.mock("../state/session", () => ({ useEnvironmentScope: () => state.permitted }));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { CompanyServerNotice } from "./CompanyServerNotice";

it.each(["Claude", "Codex", "Cursor"] as const)(
  "reports each copy using the chat's %s settings",
  (settings) => {
    const thread = { environmentId: EnvironmentId.make("fixture"), id: ThreadId.make("chat") };
    const separateTitle = "Company display title";
    const off = "fixture-off";
    const stillOn = "fixture-on";
    const row: SourceSignIn = {
      relayOrigin: "https://relay.example.test",
      company: "Example workspace",
      sourceId: "source-id",
      title: separateTitle,
      address: "example.test",
      auth: "none",
      state: "network",
      ownCopy: {
        settings,
        off: false,
        servers: [
          { name: off, off: true },
          { name: stillOn, off: false },
        ],
      },
    };
    state.subscribe.mockReset().mockReturnValue(AsyncResult.success([row]));
    state.permitted = true;
    const rendered = renderToStaticMarkup(<CompanyServerNotice thread={thread} />).replaceAll(
      "&#x27;",
      "'",
    );
    expect(state.subscribe).toHaveBeenCalledWith({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    });
    expect(rendered).toContain(
      `Your personal ${off} server (from your ${settings} settings) is off in this chat.`,
    );
    expect(rendered).toContain(
      `Your personal ${stillOn} server (from your ${settings} settings) is still on in this chat. It bypasses the company's tool access and approvals. Remove it in ${settings}'s settings, then start a new chat.`,
    );
    expect(rendered).not.toContain(separateTitle);

    state.subscribe.mockClear();
    state.permitted = false;
    expect(renderToStaticMarkup(<CompanyServerNotice thread={thread} />)).toBe("");
    expect(state.subscribe).not.toHaveBeenCalled();
  },
);
