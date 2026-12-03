import { useFeature, useThreadWorkspaceId } from "./featuresStore";
import { memo } from "react";
import type { ScopedThreadRef, ServerProvider } from "@t3tools/contracts";
import { ChatComposer as Composer, type ChatComposerProps } from "../components/chat/ChatComposer";
import { useRightPanelStore } from "../rightPanelStore";
import type { ProviderInstanceEntry } from "../providerInstances";
import { memoryThreadKey, useMemoryAvailability, openMemoryCommand } from "./memoryCommand";
import { isWorkflowPhrase } from "./WorkflowReview";
import { useSwitchBanner } from "./ProviderSwitchNotice";
import { useProviderNotices } from "./UnsupportedProviderNotice";
import { useDecisionBanner } from "./ThreadCards";
export type { ChatComposerHandle } from "../components/chat/ChatComposer";

const memory = { name: "memory", description: "Search and review private Banneret notes" };
const commands = (list: ServerProvider["slashCommands"]) => [
  ...list.filter((c) => c.name !== "memory"),
  memory,
];
export const ChatComposer = memo(function ChatComposer({
  providerNotice,
  ...props
}: ChatComposerProps & {
  readonly providerNotice: {
    readonly selectedProviderEntry: ProviderInstanceEntry | undefined;
    readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  };
}) {
  const decision = useDecisionBanner();
  const switching = useSwitchBanner(props);
  const notices = useProviderNotices(
    props,
    providerNotice.selectedProviderEntry,
    providerNotice.providerInstanceEntries,
  );
  const bannerItems =
    switching || notices.length > 0 || decision
      ? [
          ...props.bannerItems,
          ...(switching ? [switching] : []),
          ...notices,
          ...(decision ? [decision] : []),
        ]
      : props.bannerItems;
  const ref = props.routeThreadRef;
  const memoryOn = useFeature(ref.environmentId, useThreadWorkspaceId(ref), "memory");
  const enabled = useMemoryAvailability((s) => s.threads[memoryThreadKey(ref)]);
  const providers = enabled
    ? props.providerStatuses.map((provider) => ({
        ...provider,
        slashCommands: commands(provider.slashCommands),
        ...(provider.workspaceSnapshots
          ? {
              workspaceSnapshots: provider.workspaceSnapshots.map((s) => ({
                ...s,
                slashCommands: commands(s.slashCommands),
              })),
            }
          : {}),
      }))
    : props.providerStatuses;
  // The workflow phrase is read in every chat, new ones too, to run it or point to it.
  const intercept = (prompt: string, detached = false) =>
    memoryOn && (enabled || isWorkflowPhrase(prompt)) && openMemoryCommand(props, prompt, detached);
  const capture = props.captureDetachedSend;
  return (
    <Composer
      {...props}
      bannerItems={bannerItems}
      providerStatuses={providers}
      onSend={(...args) => {
        if (intercept(args[4]?.prompt ?? props.promptRef.current)) args[0]?.preventDefault();
        else props.onSend(...args);
      }}
      {...(capture
        ? {
            captureDetachedSend: () => {
              const send = capture();
              return (...args: Parameters<typeof send>) => {
                if (
                  !args[3] &&
                  intercept(args[4]?.prompt ?? props.promptRef.current, Boolean(args[4]))
                )
                  args[0]?.preventDefault();
                else send(...args);
              };
            },
          }
        : {})}
    />
  );
});
export { ThreadTimeline } from "./ThreadCards";
export { DraftHeroHeadline } from "./DraftHeroHeadline";
export { linkOriginLabel } from "./linkOriginLabel";

export const openThreadPorts = (ref: ScopedThreadRef | null) => () => {
  if (ref) useRightPanelStore.getState().open(ref, "ports");
};
