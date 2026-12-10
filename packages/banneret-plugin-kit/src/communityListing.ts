// The community plugin listing: docs/banneret/plugins/community.json and the page rendered from it.
// Entries only point at a plugin; the project never fetches or runs one.
import { z } from "zod";

const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim() !== "" && !/[\n\r\u2028\u2029]/.test(value), {
      message: "Use one non-blank line.",
    });
const httpsUrl = z.url({ protocol: /^https$/ });

const entry = z
  .strictObject({
    name: line(80),
    description: line(300),
    repository: httpsUrl.optional(),
    installer: httpsUrl.optional(),
    publisher: line(80),
    version: line(80),
  })
  .refine(({ repository, installer }) => repository !== undefined || installer !== undefined, {
    message: "Give a repository, an installer, or both.",
  });

export const communityListingSchema = z.strictObject({ plugins: z.array(entry) });

/** An entry's words stay words: no Markdown or HTML of its own. */
const plain = (text: string) => text.trim().replace(/[\\`*_[\]<>#|~&]/g, "\\$&");
const link = (label: string, url: string) =>
  `- [${label}](${new URL(url).href.replaceAll("(", "%28").replaceAll(")", "%29")})`;

const section = (plugin: z.infer<typeof entry>) =>
  [
    `### ${plain(plugin.name)}`,
    "",
    plain(plugin.description),
    "",
    `- Publisher: ${plain(plugin.publisher)}`,
    `- Version checked: ${plain(plugin.version)}`,
    ...(plugin.repository ? [link("Repository", plugin.repository)] : []),
    ...(plugin.installer ? [link("Install instructions", plugin.installer)] : []),
  ].join("\n");

export function renderCommunityListing({ plugins }: z.infer<typeof communityListingSchema>) {
  const sorted = plugins.toSorted((a, b) => a.name.localeCompare(b.name, "en"));
  return `# Community plugins

<!-- Generated from community.json. Edit that file, not this page. -->

Plugins that others publish for Banneret Hub. They are third-party software, nobody here has reviewed them for security, and each runs under its publisher's own terms. The list is in alphabetical order. A listing is not an endorsement.

Banneret Hub does not host, build or run these plugins. Each link leaves this project. To write your own, see [Write a Banneret plugin](../plugins.md).

## Plugins

${sorted.length ? sorted.map(section).join("\n\n") : "No plugins are listed yet."}

## Add or change an entry

Open a pull request on this repository that adds or changes one entry in [community.json](community.json). An entry has \`name\`, \`description\`, \`publisher\`, \`version\` (the version you checked), and a \`repository\`, an \`installer\`, or both. Both links use HTTPS.

The repository or installer must be reachable and lead to a \`plugin.json\`. Link the released conformance checker's report for that version in the pull request. Then rewrite this page:

\`\`\`sh
pnpm exec vp test run packages/banneret-plugin-kit/src/communityListing.test.ts -u
\`\`\`

## Removal

An entry is removed by pull request when its repository or installer disappears, or when the plugin no longer fits the supported plugin contract.
`;
}
