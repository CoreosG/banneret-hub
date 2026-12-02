// Match the retired default scratch root in saved metadata, including Windows paths.
const retiredScratchRoot =
  /^(?:~|\/root|\/(?:Users|home)\/[^/]+|[a-z]:\/Users\/[^/]+)\/\.t3\/scratch\/?$/i;

export function isRetiredScratchRoot(root: string) {
  return retiredScratchRoot.test(root.replaceAll("\\", "/"));
}
