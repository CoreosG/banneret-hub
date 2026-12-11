// Banneret Hub: the company-wide pause as the product shows it. An admin gets the Company group in
// Settings → Banneret; everyone in a paused company gets a notice above their chats. A machine with
// no company asks nothing and shows nothing.
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { useConnectedEnvironmentIds } from "../state/environments";
import { CompanyPauseDialog, CompanyPausedBanner, CompanyPauseSection } from "./CompanyPause";
import { useActiveWorkspaceId, useFeature } from "./featuresStore";
import {
  changeCompanyPause,
  dismissCompanyNotice,
  pauseKey,
  useControlsCompanyPause,
  usePause,
  usePauseStatus,
  useSelectedRelay,
} from "./Pause";

export function CompanyPauseSettings({
  id,
  origin,
}: {
  readonly id: EnvironmentId;
  readonly origin: string;
}) {
  const entry = usePause((state) => state[pauseKey(id, origin)]);
  usePauseStatus(id, origin, false);
  const company = entry?.status?.company;
  const controls = useControlsCompanyPause(id, company);
  const connected = useConnectedEnvironmentIds().includes(id);
  const [confirming, setConfirming] = useState(false);
  if (!company || !controls) return null;
  return (
    <>
      <CompanyPauseSection
        company={company.name}
        state={company.supported === false ? "unsupported" : company.paused ? "paused" : "running"}
        failed={entry.companyFailed === true}
        disabled={!connected || entry.busy === true}
        onPause={() => setConfirming(true)}
        onResume={() => void changeCompanyPause(id, origin, false)}
      />
      <CompanyPauseDialog
        company={company.name}
        open={confirming}
        onOpenChange={setConfirming}
        onConfirm={() => {
          setConfirming(false);
          void changeCompanyPause(id, origin, true);
        }}
      />
    </>
  );
}

/** Above a chat while the selected company holds automatic work. */
export function ChatCompanyPause({ id }: { readonly id: EnvironmentId }) {
  const origin = useSelectedRelay();
  return origin ? <CompanyPauseNotice id={id} origin={origin} /> : null;
}

function CompanyPauseNotice({
  id,
  origin,
}: {
  readonly id: EnvironmentId;
  readonly origin: string;
}) {
  const key = pauseKey(id, origin);
  const entry = usePause((state) => state[key]);
  // The pause overlay already reads this every few seconds while Pause is on in the workspace.
  const overlayReads = useFeature(id, useActiveWorkspaceId(), "pause");
  usePauseStatus(id, origin, !overlayReads, 30_000);
  const company = entry?.status?.company;
  if (!company?.paused || entry?.companyNoticeDismissed) return null;
  return (
    <div className="pointer-events-auto mx-auto w-full max-w-2xl px-4 pt-3">
      <CompanyPausedBanner company={company.name} onDismiss={() => dismissCompanyNotice(key)} />
    </div>
  );
}
