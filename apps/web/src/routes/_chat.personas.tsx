import { createFileRoute } from "@tanstack/react-router";

import { PersonasPage, type PersonaTab } from "../banneret/personas/PersonasPage";

const TABS: ReadonlyArray<unknown> = ["overview", "queue", "reports", "settings"];

export const Route = createFileRoute("/_chat/personas")({
  validateSearch: (search: Record<string, unknown>): { persona?: string; tab?: PersonaTab } => ({
    ...(typeof search.persona === "string" &&
      /^[a-z][a-z0-9-]{0,39}$/.test(search.persona) && { persona: search.persona }),
    ...(TABS.includes(search.tab) && { tab: search.tab as PersonaTab }),
  }),
  component: function PersonasRoute() {
    const { persona, tab } = Route.useSearch();
    return <PersonasPage {...(persona && { personaId: persona })} {...(tab && { tab })} />;
  },
});
