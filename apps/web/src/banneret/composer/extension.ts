import type { RefObject } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import type { ComposerPromptEditorHandle } from "~/components/ComposerPromptEditorTiptap";
import type { ChatComposerProps } from "~/components/chat/ChatComposer";
import type { ComposerBannerStackItem } from "~/components/chat/ComposerBannerStack";
import { isComposerSubmissionBlocked } from "~/components/chat/composerSubmission";

import { promptSync } from "../composerSubmitPrompt";
import { useComposerSendReadiness, useHeldProviderSend } from "../useHeldProviderSend";

type Submission = Parameters<typeof useHeldProviderSend>[3];
type Hold = ReturnType<typeof useHeldProviderSend>;
type Dictation = { readonly blocksSubmission: boolean; readonly preparing: boolean };

export function useComposerExtension(
  props: ChatComposerProps,
  form: RefObject<HTMLFormElement | null>,
  submission: Submission & {
    readonly access: ReturnType<typeof useComposerSendReadiness>["access"];
    readonly environmentUnavailable: boolean;
  },
) {
  const held = useHeldProviderSend(props, submission.access, form, submission);
  return {
    submissionBlocked: isComposerSubmissionBlocked(submission),
    bindEditor(
      editor: RefObject<ComposerPromptEditorHandle | null>,
      onPromptChange: Parameters<typeof promptSync>[2],
      dictation: Dictation,
    ) {
      return composerSubmissionHandlers(
        promptSync(editor, props.promptRef, onPromptChange),
        held,
        dictation,
      );
    },
    keepInDrawer: (banner: ComposerBannerStackItem) => banner.id === "thread-decisions",
    banners: held.banners,
    readFiles: () =>
      useComposerDraftStore.getState().getComposerDraft(submission.attachmentDraftTarget)?.files ??
      [],
  };
}

export function composerSubmissionHandlers(
  syncPrompt: ReturnType<typeof promptSync>,
  held: Pick<Hold, "blockedByDictation" | "offerIfBlocked">,
  dictation: Dictation,
) {
  return {
    beforeCommand: syncPrompt.beforeCommand,
    beforeSubmit(
      event: { preventDefault(): void } | undefined,
      options: Parameters<ReturnType<typeof promptSync>["beforeSubmit"]>[0],
      dictationDisabled: boolean,
    ) {
      syncPrompt.beforeSubmit(options);
      if (!dictation.blocksSubmission || options?.afterDictation) return false;
      event?.preventDefault();
      return held.blockedByDictation(dictation.preparing, dictationDisabled);
    },
    offerIfBlocked: held.offerIfBlocked,
  };
}

export { useComposerSendReadiness };
export type { HeldComposerSnapshot } from "../useHeldProviderSend";
