import type { EditorView } from "@tiptap/pm/view";
import type { ComposerPromptEditorHandle } from "~/components/ComposerPromptEditorTiptap";

type Snapshot = ReturnType<ComposerPromptEditorHandle["readSnapshot"]>;

export function flushComposerDomInput(view: EditorView): void {
  if (view.composing) return;
  // ProseMirror batches DOM mutations. Flush them before reading the document so
  // a direct contenteditable write uses the same parser and preserves rich text.
  const { domObserver } = view as EditorView & {
    domObserver: { forceFlush: () => void; flush: () => void };
  };
  domObserver.forceFlush();
  domObserver.flush();
}

export function syncComposerPromptForSubmit(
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
  const snapshot = editor?.readSnapshot({ flushPendingInput: true });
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
