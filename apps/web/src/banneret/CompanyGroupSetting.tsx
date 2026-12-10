// Banneret Hub: Settings → General → Sidebar → "Keep new items visible when collapsed". A machine in
// no company has no Company group, so it shows neither the row nor its search result.
import { SettingResetButton, SettingsRow } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Switch } from "../components/ui/switch";
import { useKeepNewItemsVisible } from "./companyGroupStore";
import { useWorkspaces } from "./workspacesStore";

const SEARCH_ID = "keep-new-items-visible";

const useHasCompany = () => useWorkspaces().some((workspace) => workspace.relay);

export function useCompanySearchItems<T extends { readonly id: string }>(items: ReadonlyArray<T>) {
  return useHasCompany() ? items : items.filter((item) => item.id !== SEARCH_ID);
}

export function CompanyGroupSetting() {
  const setting = useSearchableSetting();
  const [keep, setKeep] = useKeepNewItemsVisible();
  if (!useHasCompany()) return null;
  const row = setting(SEARCH_ID);
  return (
    <SettingsRow
      {...row}
      devicePreference
      description="A collapsed sidebar group still lists what needs you or is unread. Saved on this device."
      resetAction={
        keep ? (
          <SettingResetButton
            ariaLabel="Reset keep new items visible to default"
            onClick={() => setKeep(false)}
          />
        ) : null
      }
      control={<Switch checked={keep} onCheckedChange={setKeep} aria-label={row.title} />}
    />
  );
}
