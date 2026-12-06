import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import type { ComposerPromptEditorHandle } from "~/components/ComposerPromptEditorTiptap";
import { useStableCallback } from "~/hooks/useStableCallback";

type Snapshot = ReturnType<ComposerPromptEditorHandle["readSnapshot"]>;

export function flushComposerDomInput(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  const view = editor.view;
  if (view.composing) return;
  // ProseMirror batches DOM mutations. Flush them before reading the document so
  // a direct contenteditable write uses the same parser and preserves rich text.
  const { domObserver } = view as EditorView & {
    domObserver: { forceFlush: () => void; flush: () => void };
  };
  domObserver.forceFlush();
  domObserver.flush();
}

function syncComposerPromptForSubmit(
  editor: ComposerPromptEditorHandle | null,
  prompt: Readonly<{ current: string }>,
  onChange: (
    value: string,
    cursor: number,
    expandedCursor: number,
    suppressTrigger: boolean,
    contextIds: Snapshot["contextIds"],
    textChanged: boolean,
  ) => void,
): void {
  editor?.flushPendingInput?.();
  const snapshot = editor?.readSnapshot();
  if (snapshot && snapshot.value !== prompt.current) {
    onChange(
      snapshot.value,
      snapshot.cursor,
      snapshot.expandedCursor,
      true,
      snapshot.contextIds,
      true,
    );
  }
}

export function usePromptSync(
  editor: Readonly<{ current: ComposerPromptEditorHandle | null }>,
  prompt: Parameters<typeof syncComposerPromptForSubmit>[1],
  onChange: Parameters<typeof syncComposerPromptForSubmit>[2],
) {
  // Reads the refs only when a submit or command runs, never during render.
  const sync = useStableCallback(() =>
    syncComposerPromptForSubmit(editor.current, prompt, onChange),
  );
  return {
    beforeSubmit(options?: { readonly afterDictation?: boolean }) {
      if (!options?.afterDictation) sync();
    },
    beforeCommand(key: string, event: KeyboardEvent) {
      if (key === "Enter" && !event.isComposing && event.keyCode !== 229) sync();
    },
  };
}
