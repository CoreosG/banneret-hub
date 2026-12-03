export const stripBom = (text: string) => text.replace(/^\uFEFF/, "");
const trailingNewlines = /(?:\r?\n)+$/;

export function requireUniformLineEndings(text: string | null) {
  if (text !== null && new Set(text.match(/\r\n|\r|\n/g)).size > 1)
    throw new Error("mixedLineEndings");
}

export function lineEnding(text: string) {
  requireUniformLineEndings(text);
  return text.includes("\r\n") ? "\r\n" : "\n";
}

export function preserveTextEdges(original: string, edited: string) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  return (
    bom +
    stripBom(edited).replace(trailingNewlines, "") +
    (original.match(trailingNewlines)?.[0] ?? "")
  );
}

export function preserveTextStyle(original: string | null, edited: string) {
  requireUniformLineEndings(edited);
  return original === null
    ? edited
    : preserveTextEdges(original, edited.replace(/\r?\n/g, lineEnding(original)));
}

export function comparableText(text: string) {
  return stripBom(text).replace(/\r\n/g, "\n").replace(trailingNewlines, "");
}
