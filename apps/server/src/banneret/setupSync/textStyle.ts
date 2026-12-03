export const stripBom = (text: string) => text.replace(/^\uFEFF/, "");
export const lineEnding = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
const trailingNewlines = /(?:\r?\n)+$/;

export function preserveTextEdges(original: string, edited: string) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  return (
    bom +
    stripBom(edited).replace(trailingNewlines, "") +
    (original.match(trailingNewlines)?.[0] ?? "")
  );
}

export function preserveTextStyle(original: string | null, edited: string) {
  return original === null
    ? edited
    : preserveTextEdges(original, edited.replace(/\r?\n/g, lineEnding(original)));
}

export function comparableText(text: string) {
  return stripBom(text).replace(/\r\n/g, "\n").replace(trailingNewlines, "");
}
