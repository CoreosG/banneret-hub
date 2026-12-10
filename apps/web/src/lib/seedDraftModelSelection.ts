import type { ScopedProjectRef } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import { resolveNewThreadModel } from "../banneret/newThreadModel";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(draftId: DraftId, projectRef: ScopedProjectRef): void {
  const store = useComposerDraftStore.getState();
  if (hasExplicitComposerModelSelection(store.getComposerDraft(draftId))) return;
  store.applyStickyState(draftId);
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = readEnvironmentProviders(projectRef.environmentId) ?? [];
  const defaultSelection = settings
    ? resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
        .defaultModelSelection
    : (project?.defaultModelSelection ?? null);
  // With no saved default, a sticky model wins over the automatic pick.
  const resolved =
    settings && (defaultSelection || useComposerDraftStore.getState().stickyActiveProvider === null)
      ? resolveNewThreadModel({
          providers,
          settings,
          projectId: projectRef.projectId,
          project: project ?? undefined,
          now: Date.now(),
        })
      : null;
  const selection = resolved ?? defaultSelection;
  if (selection) store.setModelSelection(draftId, selection, { replaceOptions: true });
}
