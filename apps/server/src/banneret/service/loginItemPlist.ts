// Banneret Hub: the launch agent's first argument is a script named for the product, because
// macOS lists a background item under the name of the file its launch agent starts.
const BUNDLE_ID = "com.coreosg.banneret-hub";

/** Outside the version folders, so an update never moves it. */
export const loginItemPath = (baseDir: string) => `${baseDir}/runtime/Banneret Hub`;

export const loginItemBundleLines = () => [
  `  <key>AssociatedBundleIdentifiers</key>`,
  `  <string>${BUNDLE_ID}</string>`,
];

export const loginItemArgument = (baseDir: string, escapeXml: (text: string) => string) =>
  `    <string>${escapeXml(loginItemPath(baseDir))}</string>`;

/** The plist without that script, which only starts the runtime that follows it. */
export const withoutLoginItem = (contents: string) =>
  contents.replace(/<string>[^<]*\/runtime\/Banneret Hub<\/string>\s*/, "");
