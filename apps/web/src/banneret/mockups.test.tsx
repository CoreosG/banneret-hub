// Renders every design mockup state in light and dark, so a change to the app cannot break one
// unnoticed. It is a server render in Node: it draws what each scene adds, not the page around it,
// and runs no effects. How a piece looks and where it lands is only checked by looking
// (apps/web/mockups/capture.ts).
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { GTProvider } from "gt-react";
import type { ComponentType, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vite-plus/test";

import { MOCKUP_SCREENS } from "../../mockups/manifest";
import type { Scene } from "../../mockups/scene";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { initializeI18n } from "../i18n/initializeI18n";

// A scene replaces a page by updating its route; keep the component it hands over.
const page = vi.hoisted(() => {
  const slot = { current: null as ComponentType | null };
  const Route = {
    update: ({ component }: { component: ComponentType }) => {
      slot.current = component;
    },
  };
  return { slot, module: { Route } };
});
vi.mock("~/routes/_chat.team", () => page.module);
vi.mock("~/routes/_chat.offer-machine", () => page.module);
vi.mock("~/routes/_chat.settings.memory", () => page.module);

// The real page is not here to inject into, so each new piece renders where it is declared.
vi.mock("../../mockups/Inject", () => ({
  Inject: ({ children }: { children?: ReactNode }) => children,
  byText: () => undefined,
  settingsSection: () => undefined,
}));
// A toast is raised by an effect, so draw its text instead.
vi.mock("../../mockups/ShowToast", () => ({
  ShowToast: ({ toast }: { toast: { title?: ReactNode } }) => toast.title,
}));
// A server render leaves portals out, so an open dialog or menu draws where it is declared.
const inline = vi.hoisted(() => {
  type Props = { readonly open?: boolean; readonly children?: unknown };
  const parts = {
    Root: ({ open, children }: Props) => (open === false ? null : (children ?? null)),
    createHandle: () => ({}),
  };
  const part = ({ children }: Props) => children ?? null;
  return new Proxy(parts, { get: (own, name) => Reflect.get(own, name) ?? part });
});
vi.mock("@base-ui/react/dialog", () => ({ Dialog: inline }));
vi.mock("@base-ui/react/alert-dialog", () => ({ AlertDialog: inline }));
vi.mock("@base-ui/react/menu", () => ({ Menu: inline }));

const theme = vi.hoisted(() => ({ current: "light" as "light" | "dark" }));
vi.mock("../hooks/useTheme", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useTheme")>();
  return {
    ...actual,
    useTheme: () => ({ ...actual.useTheme(), theme: theme.current, resolvedTheme: theme.current }),
  };
});

/**
 * States the scene adds nothing to: the app as it is today, as the "before" of its screen, or one
 * the real page draws from the scene's answers, which a render without effects cannot show.
 */
const ADDS_NOTHING = new Set([
  "01-company-pause/member",
  "04-project-orchestrator-offer/none",
  "11-machine-policy/current",
  "14-plugin-warning/normal",
  "14-plugin-warning/empty",
  "14-plugin-warning/warning",
  "14-plugin-warning/refused",
  "15-needs-you-strip/empty",
]);

const scenes = import.meta.glob<{ readonly default: Scene }>("../../mockups/scenes/*.tsx");

beforeAll(async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  initializeI18n();
  const { installWorld } = await import("../../mockups/world");
  installWorld();
});

/** The text one state draws; throws what rendering threw. */
async function draw(scene: Scene, state: string) {
  page.slot.current = null;
  await scene.setup?.(state);
  const Page = page.slot.current as ComponentType | null;
  // Router context for links and navigation.
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const markup = renderToStaticMarkup(
    // Tests load GT's server build, whose provider draws nothing unless handed the catalog.
    <GTProvider locale="en" translations={{}}>
      <RouterContextProvider router={router}>
        <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
          {Page && <Page />}
          {scene.Layer && <scene.Layer state={state} />}
        </SettingsScopeProvider>
      </RouterContextProvider>
    </GTProvider>,
  );
  return markup.replace(/<[^>]*>/g, "").trim();
}

it("has a scene file for every listed screen, and no other", () => {
  expect(Object.keys(scenes).toSorted()).toEqual(
    MOCKUP_SCREENS.map((screen) => `../../mockups/scenes/${screen.id}.tsx`),
  );
});

it.each(MOCKUP_SCREENS)("$id renders every state in light and dark", async ({ id, states }) => {
  const { default: scene } = await scenes[`../../mockups/scenes/${id}.tsx`]!();
  const broken: string[] = [];
  for (const [state] of states) {
    const name = `${id}/${state}`;
    for (const mode of ["light", "dark"] as const) {
      theme.current = mode;
      try {
        const text = await draw(scene, state);
        if (ADDS_NOTHING.has(name) !== (text === ""))
          broken.push(`${name} ${mode}: ${text ? "no longer adds nothing" : "renders empty"}`);
      } catch (error) {
        broken.push(`${name} ${mode}: ${String(error).slice(0, 300)}`);
      }
    }
  }
  expect(broken).toEqual([]);
});
