# Plugin contract versions

Your plugin's manifest declares the version of the plugin contract it was written for:

```json
{ "contractVersion": 1 }
```

The version covers the [plugin contract](plugins.md): the manifest, the tool shapes, the `skill://` resource, the
ways people sign in to a source and the conformance checker. It does not cover the relay API or provider
profiles. There is no negotiation. Unknown fields are still ignored, so a new optional field needs no new version.

[Setup translation adapters](plugins.md#setup-translation) declare `contractVersion` too. Each machine checks
theirs separately, and today accepts 1.

## Versions

| Version | Status  | Removal date |
| ------- | ------- | ------------ |
| 1       | Current |              |

## What is accepted

The Hub and the conformance checker each accept a range of versions, today 1 to 1. A manifest without
`contractVersion`, or with a version outside the range, is refused with a message that names the accepted range.

A Solo plugin you added earlier keeps working if it declared no version. If its version leaves the range, new
chats stop getting it until you remove it and add a newer one.

For managed company sources the relay checks the publisher manifest and sends the result with the
workspace reference. Version 1 is current. A retiring version works through its final UTC date.
After that day the Hub withholds the tools. An unsupported version stays visible in Manage
workspaces with the accepted range. Sources published without a workspace plugin keep the legacy
source checks. See [the enrolled example](relay-v1/examples/capabilities-workspace-plugins.json).

## Deprecation

A version is announced as deprecated on this page with a removal date at least **6 months** ahead. Until then:

- the conformance checker passes the plugin and prints a warning with the date (`warnings` in `--json`);
- the Hub accepts the plugin, and its Solo plugin list marks it **Update needed** with the date.

After the removal date the version leaves the accepted range.

Before Banneret Hub's public launch, a version can change without the 6 months' notice.
