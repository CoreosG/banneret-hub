// Banneret Hub: an environment's settings list the threads, calling through a peer link, that the
// environment lets reach its threads by id in every workspace, each with Revoke. Only the CLI grants.
// Under it, how many paired devices still wait to be confirmed; confirming is done in the web app.
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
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
  makeOwnerDecision,
  personDeviceIdentityUrl,
  type PersonDeviceRequest,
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
      readonly grantsEnabled: boolean;
      readonly grants: ReadonlyArray<BanneretPeerGrant>;
      /** Whether this session is a person's: any other is sent no grant, only how many requests wait. */
      readonly person: boolean;
      /** Requests from the CLI that a person confirms in the web app. */
      readonly waiting: number;
      readonly unconfirmed: BanneretPeerGrantList["unconfirmed"];
      readonly revocations: BanneretPeerGrantList["requests"];
    };

const ask = async (environmentId: EnvironmentId): Promise<Loaded> => {
  const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.list, {
    environmentId,
    input: {},
  });
  return AsyncResult.isFailure(reply)
    ? { kind: "failed", message: failure(reply, "Could not load the grants.") }
    : {
        kind: "ready",
        grantsEnabled: reply.value.grantsEnabled ?? true,
        grants: reply.value.grants,
        person: reply.value.person,
        waiting: reply.value.waiting,
        unconfirmed: reply.value.unconfirmed,
        revocations: (reply.value.requests ?? []).filter((row) => row.action === "revoke"),
      };
};

const firstDeviceChanges = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "First paired device",
  tag: FIRST_DEVICE_CHANGES_WS_METHOD,
  idleTtlMs: 0,
});

async function signPairingIdentity(url: string) {
  const { runtime } = await import("../lib/runtime");
  return runtime.runPromise(
    Effect.gen(function* () {
      const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
      return yield* signer.createProof({ method: "POST", url });
    }).pipe(Effect.orElseSucceed(() => undefined)),
  );
}

const askDevices = (environmentId: EnvironmentId, input: PersonDeviceRequest) =>
  runAtomCommand(appAtomRegistry, peerGrantCommands.devices, { environmentId, input });

async function readOwnerDevices(environmentId: EnvironmentId) {
  let reply = await askDevices(environmentId, { action: "list" });
  if (!AsyncResult.isSuccess(reply)) return null;
  if (reply.value.identityChallenge) {
    const proof = await signPairingIdentity(
      personDeviceIdentityUrl(environmentId, reply.value.identityChallenge),
    );
    if (proof) {
      const bound = await askDevices(environmentId, { action: "identify", proof });
      if (AsyncResult.isSuccess(bound)) reply = bound;
    }
  }
  return reply.value;
}

export function CrossWorkspaceAccess({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { connectedEnvironments } = useRemoteConnections();
  const environmentLabel = connectedEnvironments.find(
    (entry) => entry.environmentId === environmentId,
  )?.environmentLabel;
  const canRead = useAtomValue(peerGrantCommands.list.permissionAtom(environmentId));
  const canRevoke = useAtomValue(peerGrantCommands.act.permissionAtom(environmentId));
  const [loadedSnapshot, setLoadedSnapshot] = useState<{
    environmentId: EnvironmentId;
    confirmationKey: string | undefined;
    value: Loaded;
  } | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const canSeeDevices = useAtomValue(peerGrantCommands.devices.permissionAtom(environmentId));
  const [deviceState, setDeviceState] = useState<PersonDeviceStates | null>(null);
  const event = useAtomValue(firstDeviceChanges({ environmentId, input: {} }));
  const confirmation = AsyncResult.isSuccess(event) ? event.value : undefined;
  const confirmedAt = confirmation?.confirmedAt;
  const confirmationKey =
    confirmation && `${confirmation.confirmedAt}/${confirmation.confirmationRevision ?? ""}`;
  const waiting = deviceState?.unconfirmed ?? 0;
  const loaded: Loaded =
    loadedSnapshot?.environmentId === environmentId &&
    loadedSnapshot.confirmationKey === confirmationKey
      ? loadedSnapshot.value
      : { kind: "loading" };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine how many paired devices wait
  useEffect(() => {
    if (!canSeeDevices) return;
    let current = true;
    void readOwnerDevices(environmentId).then((devices) => {
      if (current && devices)
        setDeviceState(
          confirmation?.challenge === null ? { ...devices, firstDeviceCode: null } : devices,
        );
    });
    return () => {
      current = false;
    };
  }, [canSeeDevices, environmentId, confirmation]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine for its grants
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    void ask(environmentId).then((value) => {
      if (current) setLoadedSnapshot({ environmentId, confirmationKey, value });
    });
    return () => {
      current = false;
    };
  }, [canRead, environmentId, confirmationKey]);
  const answered =
    loadedSnapshot?.environmentId === environmentId ? loadedSnapshot.value : undefined;
  const grantsOff = answered?.kind === "ready" && !answered.grantsEnabled;
  // Device confirmation has its own policy, and the server reports none of these while it is off.
  const hasDeviceRows =
    confirmedAt != null ||
    (deviceState !== null &&
      (deviceState.firstDeviceAvailable ||
        waiting > 0 ||
        !!deviceState.firstDeviceCode ||
        deviceState.devices.some((device) => device.confirmedOn)));
  if (!canRead || !answered || (grantsOff && !hasDeviceRows)) return null;

  const revoke = async (grant: BanneretPeerGrant) => {
    const key = grantKey(grant);
    setRevoking(key);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.act, {
      environmentId,
      input: { kind: "revoke", linkId: grant.linkId, threadId: grant.threadId },
    });
    setRevoking(null);
    if (AsyncResult.isFailure(reply)) setProblem(failure(reply, "Could not revoke the grant."));
    setLoadedSnapshot({ environmentId, confirmationKey, value: await ask(environmentId) });
  };

  const removeConfirmation = async ({
    sessionId,
    confirmationIdentity,
    pairingKey,
  }: PersonDeviceStates["devices"][number]) => {
    setRevoking(sessionId);
    setProblem(null);
    const host = deviceState?.confirmationHost;
    const decision =
      confirmationIdentity && host
        ? await makeOwnerDecision(
            {
              origin: environmentId,
              host,
              identity: confirmationIdentity,
              confirmed: false,
            },
            signPairingIdentity,
          )
        : undefined;
    const reply = await askDevices(environmentId, {
      action: "confirm",
      sessionId,
      confirmed: false,
      ...(decision && { decision }),
    });
    if (AsyncResult.isSuccess(reply)) {
      setDeviceState(reply.value);
      let authorization = reply.value.shellAuthorization;
      if (decision && host && !authorization && reply.value.shellKey) {
        const enrollment = await makeOwnerDecision(
          {
            origin: environmentId,
            host,
            identity: reply.value.shellKey,
            confirmed: true,
          },
          signPairingIdentity,
        );
        if (enrollment) {
          const enrolled = await askDevices(environmentId, {
            action: "apply-confirmation",
            decision: enrollment,
          });
          if (AsyncResult.isSuccess(enrolled)) {
            setDeviceState(enrolled.value);
            authorization = enrolled.value.shellAuthorization;
          }
        }
      }
      if (decision && host)
        void Promise.all(
          connectedEnvironments.map(async (candidate) => {
            const other = candidate.environmentId;
            if (other === environmentId || candidate.connectionState !== "connected") return;
            const remote = await readOwnerDevices(other);
            if (!remote?.canConfirm) return;
            if (authorization)
              await askDevices(other, { action: "apply-confirmation", decision: authorization });
            if (remote.shellAuthorization)
              await askDevices(environmentId, {
                action: "apply-confirmation",
                decision: remote.shellAuthorization,
              });
            if (!pairingKey) {
              await askDevices(other, { action: "apply-confirmation", decision });
              return;
            }
            for (const match of remote.devices) {
              if (match.pairingKey !== pairingKey || !match.confirmationIdentity) continue;
              const applicable = await makeOwnerDecision(
                {
                  origin: environmentId,
                  host,
                  identity: match.confirmationIdentity,
                  confirmed: false,
                },
                signPairingIdentity,
              );
              if (applicable)
                await askDevices(other, { action: "apply-confirmation", decision: applicable });
            }
          }),
        );
    } else setProblem(failure(reply, "Could not remove confirmation."));
    setRevoking(null);
  };

  return (
    <SettingsSection title={grantsOff ? "Device confirmation" : "Cross-workspace access"}>
      {loaded.kind === "ready" && loaded.waiting > 0 ? (
        <Text className="px-4 pt-3 text-sm text-foreground-muted">
          {loaded.waiting} request{loaded.waiting === 1 ? "" : "s"} waiting for a confirmed device
          in the web app.
        </Text>
      ) : null}
      {!grantsOff && loaded.kind === "ready" && loaded.person ? (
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
                {row.appRevoke ? "Revoked" : "Revoked from the CLI"} ·{" "}
                {row.canRestore ? "confirm or restore" : "confirm"}
              </Text>
              <Text className="text-sm text-foreground-muted">
                {row.threadTitle ?? row.threadId} · Open Settings on the web app.
              </Text>
            </View>
          ))}
        </>
      ) : null}
      {grantsOff ? null : loaded.kind === "loading" ? (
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
                  {grant.environmentLabel ?? grant.linkLabel ?? "Host unavailable"}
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
        </View>
      ) : waiting === 0 ? null : (
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">
            {waiting === 1
              ? "1 paired device isn't confirmed."
              : `${waiting} paired devices aren't confirmed.`}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {deviceState?.confirmFrom
              ? `Open Sharing & access from ${deviceState.confirmFrom} for ${environmentLabel ?? "this machine"}.`
              : "Confirm them in the web app or run banneret device confirm on the host."}
          </Text>
        </View>
      )}
      {deviceState?.devices
        .filter((device) => device.confirmedOn)
        .map((device) => (
          <View className="gap-1 p-4" key={device.sessionId}>
            <Text className="text-base text-foreground">{device.label}</Text>
            <Text className="text-sm text-foreground-muted">
              Confirmed on {device.confirmedOn}, applied here
            </Text>
            <ListActionRow
              icon="xmark"
              label="Remove confirmation"
              tone="danger"
              disabled={revoking !== null}
              onPress={() => void removeConfirmation(device)}
            />
          </View>
        ))}
      {deviceState?.firstDeviceCode ? (
        <Text selectable className="p-4 text-base text-foreground">
          Device confirmation code {deviceState.firstDeviceCode}
        </Text>
      ) : null}
      {confirmedAt !== null && confirmedAt !== undefined ? (
        <Text className="p-4 text-sm text-foreground-muted">Device confirmed.</Text>
      ) : null}
      {problem === null ? null : (
        <Text selectable className="p-4 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </SettingsSection>
  );
}
