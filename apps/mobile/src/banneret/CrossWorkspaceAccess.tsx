// Banneret Hub: an environment's settings list the threads, calling through a peer link, that the
// environment lets reach its threads by id in every workspace, each with Revoke. Only the CLI grants.
// Under it, how many paired devices still wait to be confirmed; confirming is done in the web app.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BanneretPeerGrant,
  type BanneretPeerGrantList,
  CROSS_WORKSPACE_WS_METHODS,
  type EnvironmentId,
  PERSON_DEVICE_WS_METHOD,
  FIRST_DEVICE_CHANGES_WS_METHOD,
  type PersonDeviceStates,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ListActionRow } from "../components/ui/ListActionRow";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import { useRemoteConnections } from "../state/use-remote-environment-registry";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { SettingsSection } from "../features/settings/components/SettingsSection";

const peerGrantCommands = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grants",
    tag: CROSS_WORKSPACE_WS_METHODS.list,
  }),
  act: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grant-act",
    tag: CROSS_WORKSPACE_WS_METHODS.act,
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
  | {
      readonly kind: "ready";
      readonly grants: ReadonlyArray<BanneretPeerGrant>;
      /** Whether this session is a person's: any other is sent no grant, only how many requests wait. */
      readonly person: boolean;
      /** Requests from the CLI that a person confirms in the web app. */
      readonly waiting: number;
      readonly unconfirmed: BanneretPeerGrantList["unconfirmed"];
      readonly revocations: BanneretPeerGrantList["requests"];
    };

const firstDeviceChanges = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "First paired device",
  tag: FIRST_DEVICE_CHANGES_WS_METHOD,
  idleTtlMs: 0,
});

export function CrossWorkspaceAccess({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const environmentLabel = useRemoteConnections().connectedEnvironments.find(
    (entry) => entry.environmentId === environmentId,
  )?.environmentLabel;
  const canRead = useAtomValue(peerGrantCommands.list.permissionAtom(environmentId));
  const canRevoke = useAtomValue(peerGrantCommands.act.permissionAtom(environmentId));
  const [loadedSnapshot, setLoadedSnapshot] = useState<{
    environmentId: EnvironmentId;
    confirmedAt: number | null | undefined;
    value: Loaded;
  } | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const canSeeDevices = useAtomValue(peerGrantCommands.devices.permissionAtom(environmentId));
  const [deviceState, setDeviceState] = useState<PersonDeviceStates | null>(null);
  const event = useAtomValue(firstDeviceChanges({ environmentId, input: {} }));
  const challenge = AsyncResult.isSuccess(event) ? event.value.challenge : undefined;
  const confirmedAt = AsyncResult.isSuccess(event) ? event.value.confirmedAt : undefined;
  const firstDeviceAvailable = AsyncResult.isSuccess(event)
    ? event.value.firstDeviceAvailable
    : undefined;
  const waiting = deviceState?.unconfirmed ?? 0;
  const loaded: Loaded =
    loadedSnapshot?.environmentId === environmentId && loadedSnapshot.confirmedAt === confirmedAt
      ? loadedSnapshot.value
      : { kind: "loading" };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine how many paired devices wait
  useEffect(() => {
    if (!canSeeDevices) return;
    let current = true;
    void runAtomCommand(appAtomRegistry, peerGrantCommands.devices, {
      environmentId,
      input: { action: "list" },
    }).then((reply) => {
      // A count that cannot be read shows nothing: it is a hint, not a state.
      if (current && AsyncResult.isSuccess(reply))
        setDeviceState(
          challenge === null || firstDeviceAvailable === false || confirmedAt != null
            ? { ...reply.value, firstDeviceCode: null }
            : reply.value,
        );
    });
    return () => {
      current = false;
    };
  }, [canSeeDevices, environmentId, challenge, confirmedAt, firstDeviceAvailable]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine for its grants
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    const request = { environmentId, input: {} };
    void runAtomCommand(appAtomRegistry, peerGrantCommands.list, request).then((reply) => {
      if (!current) return;
      setLoadedSnapshot({
        environmentId,
        confirmedAt,
        value: AsyncResult.isFailure(reply)
          ? { kind: "failed", message: failure(reply, "Could not load the grants.") }
          : {
              kind: "ready",
              grants: reply.value.grants,
              person: reply.value.person,
              waiting: reply.value.waiting,
              unconfirmed: reply.value.unconfirmed,
              revocations: (reply.value.requests ?? []).filter((row) => row.action === "revoke"),
            },
      });
    });
    return () => {
      current = false;
    };
  }, [canRead, environmentId, confirmedAt]);
  if (!canRead) return null;

  const revoke = async (grant: BanneretPeerGrant) => {
    const key = grantKey(grant);
    setRevoking(key);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.act, {
      environmentId,
      input: { kind: "revoke", linkId: grant.linkId, threadId: grant.threadId },
    });
    setRevoking(null);
    if (AsyncResult.isFailure(reply)) {
      setProblem(failure(reply, "Could not revoke the grant."));
      return;
    }
    setLoadedSnapshot((previous) =>
      previous?.environmentId === environmentId &&
      previous.confirmedAt === confirmedAt &&
      previous.value.kind === "ready"
        ? {
            ...previous,
            value: {
              ...previous.value,
              grants: previous.value.grants.filter((row) => grantKey(row) !== key),
            },
          }
        : previous,
    );
  };

  return (
    <SettingsSection title="Cross-workspace access">
      {loaded.kind === "ready" && loaded.waiting > 0 ? (
        <Text className="px-4 pt-3 text-sm text-foreground-muted">
          {loaded.waiting} request{loaded.waiting === 1 ? "" : "s"} from a terminal wait for a
          person to confirm in the web app.
        </Text>
      ) : null}
      {loaded.kind === "ready" && loaded.person ? (
        <>
          {loaded.unconfirmed?.map((row) => (
            <Text
              className="px-4 py-2 text-sm text-foreground-muted"
              key={JSON.stringify([row.linkId, row.threadId])}
            >
              Unconfirmed · {row.threadId}
            </Text>
          ))}
          {loaded.revocations.map((row) => (
            <View className="gap-1 px-4 py-2" key={row.id}>
              <Text className="text-sm text-foreground">
                {row.appRevoke
                  ? "Revoked · confirm or restore"
                  : "Revoked from the CLI · confirm or restore"}
              </Text>
              <Text className="text-sm text-foreground-muted">
                {row.threadTitle ?? row.threadId} · Open Settings on the web app.
              </Text>
            </View>
          ))}
        </>
      ) : null}
      {loaded.kind === "loading" ? (
        <Text className="p-4 text-sm text-foreground-muted">Loading grants…</Text>
      ) : loaded.kind === "failed" ? (
        <Text selectable className="p-4 text-sm text-danger-foreground">
          {loaded.message}
        </Text>
      ) : !loaded.person ? (
        <Text className="p-4 text-sm text-foreground-muted">
          Grants and the names they carry show on a device the person has confirmed in Settings.
        </Text>
      ) : loaded.grants.length === 0 ? (
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">
            No thread on another machine has cross-workspace access here
          </Text>
          <Text className="text-sm text-foreground-muted">
            Ask for one with: t3 thread cross-workspace grant --link &lt;session&gt; &lt;thread&gt;,
            then confirm it in the web app. Without one, a linked thread reaches only its own link's
            work.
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
      {deviceState?.firstDeviceAvailable ? (
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">
            No confirmed device on {environmentLabel ?? "this machine"}.
          </Text>
          <Text className="text-sm text-foreground-muted">
            Run banneret device confirm-first on that machine.
          </Text>
          <ListActionRow
            icon="doc.on.doc"
            label="Copy command"
            onPress={() => void copyTextWithHaptic("banneret device confirm-first")}
          />
          {deviceState.firstDeviceCode === null ? null : (
            <Text selectable className="text-base text-foreground">
              First-device confirmation code {deviceState.firstDeviceCode}
            </Text>
          )}
        </View>
      ) : waiting === 0 ? null : (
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
      {confirmedAt !== null && confirmedAt !== undefined ? (
        <Text className="p-4 text-sm text-foreground-muted">First device confirmed.</Text>
      ) : null}
      {problem === null ? null : (
        <Text selectable className="p-4 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </SettingsSection>
  );
}
