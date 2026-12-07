import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  AuthEnvironmentMaintainScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { ScrollView, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { SymbolView } from "../components/ui/AppSymbol";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentScope } from "../state/session";

const signIns = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Company sign-ins",
  tag: "plugins.signIns",
});

type NoticeThread = { readonly environmentId: EnvironmentId; readonly id: ThreadId };

export function CompanyServerNotice({ thread }: { readonly thread: NoticeThread }) {
  const permitted = useEnvironmentScope(thread.environmentId, AuthEnvironmentMaintainScope);
  return permitted ? <ThreadCompanyServers thread={thread} /> : null;
}

function ThreadCompanyServers({ thread }: { readonly thread: NoticeThread }) {
  const result = useAtomValue(
    signIns({ environmentId: thread.environmentId, input: { threadId: thread.id } }),
  );
  const rows = result._tag === "Success" ? result.value : [];
  const copies = rows.flatMap(
    ({ relayOrigin, sourceId, ownCopy }) =>
      ownCopy?.servers.map((server) => ({
        ...server,
        provider: ownCopy.settings,
        key: JSON.stringify([relayOrigin, sourceId, server.name]),
      })) ?? [],
  );
  if (!copies.length) return null;

  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-card-alt p-3">
      <View className="flex-row items-center gap-2">
        <SymbolView name="server.rack" size={15} tintColorClassName="accent-foreground" />
        <Text accessibilityRole="header" className="font-t3-bold text-sm text-foreground">
          Company servers
        </Text>
      </View>
      <ScrollView className="max-h-44" contentContainerClassName="gap-2" nestedScrollEnabled>
        {copies.map(({ key, name, off, provider }) => (
          <View key={key} className="flex-row items-start gap-2">
            {off ? null : (
              <SymbolView
                name="exclamationmark.triangle"
                size={14}
                tintColorClassName="accent-warning-foreground"
              />
            )}
            <Text className="min-w-0 flex-1 text-sm leading-snug text-foreground-muted">
              {off
                ? `Your personal ${name} server (from your ${provider} settings) is off in this chat. The Hub runs the company server, and your ${provider} settings stay as they are.`
                : `Your personal ${name} server (from your ${provider} settings) is still on in this chat. It bypasses the company's tool access and approvals. Remove it in ${provider}'s settings, then start a new chat.`}
            </Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
