# Community plugins

<!-- Generated from community.json. Edit that file, not this page. -->

Plugins that others publish for Banneret Hub. They are third-party software, nobody here has reviewed them for security, and each runs under its publisher's own terms. The list is in alphabetical order. A listing is not an endorsement.

Banneret Hub does not host, build or run these plugins. Each link leaves this project. To write your own, see [Write a Banneret plugin](../plugins.md).

## Plugins

No plugins are listed yet.

## Add or change an entry

Open a pull request on this repository that adds or changes one entry in [community.json](community.json). An entry has `name`, `description`, `publisher`, `version` (the version you checked), and a `repository`, an `installer`, or both. Both links use HTTPS.

The repository or installer must be reachable and lead to a `plugin.json`. Link the released conformance checker's report for that version in the pull request. Then rewrite this page:

```sh
pnpm exec vp test run packages/banneret-plugin-kit/src/communityListing.test.ts -u
```

## Removal

An entry is removed by pull request when its repository or installer disappears, or when the plugin no longer fits the supported plugin contract.
