// Banneret Hub: an environment's settings list the threads, calling through a peer link, that the
// environment lets reach its threads by id in every workspace, each with Revoke. Only the CLI grants.
// Under it, how many paired devices still wait to be confirmed; confirming is done in the web app.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BanneretPeerGrant,
  CROSS_WORKSPACE_WS_METHODS,
  type EnvironmentId,
  PERSON_DEVICE_WS_METHOD,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ListActionRow } from "../components/ui/ListActionRow";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import { SettingsSection } from "../features/settings/components/SettingsSection";

const peerGrantCommands = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grants",
    tag: CROSS_WORKSPACE_WS_METHODS.list,
  }),
  revoke: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grant-revoke",
    tag: CROSS_WORKSPACE_WS_METHODS.revoke,
  }),
  devices: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:person-devices",
    tag: PERSON_DEVICE_WS_METHOD,
  }),
};

const failure = (result: Parameters<typeof squashAtomCommandFailure>[0], fallback: string) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
};

const grantKey = (grant: BanneretPeerGrant) => `${grant.linkId}/${grant.threadId}`;

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "ready"; readonly grants: ReadonlyArray<BanneretPeerGrant> };

export function CrossWorkspaceAccess({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canRead = useAtomValue(peerGrantCommands.list.permissionAtom(environmentId));
  const canRevoke = useAtomValue(peerGrantCommands.revoke.permissionAtom(environmentId));
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [revoking, setRevoking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const canSeeDevices = useAtomValue(peerGrantCommands.devices.permissionAtom(environmentId));
  const [waiting, setWaiting] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine how many paired devices wait
  useEffect(() => {
    if (!canSeeDevices) return;
    let current = true;
    void runAtomCommand(appAtomRegistry, peerGrantCommands.devices, {
      environmentId,
      input: { action: "list" },
    }).then((reply) => {
      // A count that cannot be read shows nothing: it is a hint, not a state.
      if (current && AsyncResult.isSuccess(reply)) setWaiting(reply.value.unconfirmed);
    });
    return () => {
      current = false;
    };
  }, [canSeeDevices, environmentId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine for its grants
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    const request = { environmentId, input: {} };
    void runAtomCommand(appAtomRegistry, peerGrantCommands.list, request).then((reply) => {
      if (!current) return;
      setLoaded(
        AsyncResult.isFailure(reply)
          ? { kind: "failed", message: failure(reply, "Could not load the grants.") }
          : { kind: "ready", grants: reply.value },
      );
    });
    return () => {
      current = false;
    };
  }, [canRead, environmentId]);
  if (!canRead) return null;

  const revoke = async (grant: BanneretPeerGrant) => {
    const key = grantKey(grant);
    setRevoking(key);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.revoke, {
      environmentId,
      input: { linkId: grant.linkId, threadId: grant.threadId },
    });
    setRevoking(null);
    if (AsyncResult.isFailure(reply)) {
      setProblem(failure(reply, "Could not revoke the grant."));
      return;
    }
    setLoaded((previous) =>
      previous.kind === "ready"
        ? { kind: "ready", grants: previous.grants.filter((row) => grantKey(row) !== key) }
        : previous,
    );
  };

  return (
    <SettingsSection title="Cross-workspace access">
      {loaded.kind === "loading" ? (
        <Text className="p-4 text-sm text-foreground-muted">Loading grants…</Text>
      ) : loaded.kind === "failed" ? (
        <Text selectable className="p-4 text-sm text-danger-foreground">
          {loaded.message}
        </Text>
      ) : loaded.grants.length === 0 ? (
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">
            No thread on another machine has cross-workspace access here
          </Text>
          <Text className="text-sm text-foreground-muted">
            Grant one with: t3 thread cross-workspace grant --from &lt;environment&gt;
            &lt;thread&gt;. Without one, a linked thread reaches only its own link's work.
          </Text>
        </View>
      ) : (
        loaded.grants.map((grant) => {
          const key = grantKey(grant);
          return (
            <View key={key}>
              <View className="gap-1 px-4 pt-3">
                <Text numberOfLines={1} className="text-base text-foreground">
                  {grant.title ?? grant.threadId}
                </Text>
                <Text numberOfLines={2} className="text-sm text-foreground-muted">
                  {[
                    grant.linkLabel ?? "Ended link",
                    grant.environmentLabel ?? grant.environmentId,
                    `link ${grant.linkId}`,
                    grant.title && grant.threadId,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
              {canRevoke ? (
                <ListActionRow
                  icon="xmark"
                  label={revoking === key ? "Revoking…" : "Revoke"}
                  tone="danger"
                  disabled={revoking !== null}
                  loading={revoking === key}
                  onPress={() => void revoke(grant)}
                />
              ) : null}
            </View>
          );
        })
      )}
      {waiting === 0 ? null : (
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">
            {waiting === 1
              ? "1 paired device isn't confirmed."
              : `${waiting} paired devices aren't confirmed.`}
          </Text>
          <Text className="text-sm text-foreground-muted">
            Until you confirm them in the web app, they can't approve or change settings.
          </Text>
        </View>
      )}
      {problem === null ? null : (
        <Text selectable className="p-4 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </SettingsSection>
  );
}
