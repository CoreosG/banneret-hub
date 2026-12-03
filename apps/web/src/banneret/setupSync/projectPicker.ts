export const settingsProjectPickerId = "settings-project-picker";

export function openSettingsProjectPicker() {
  const trigger = document.getElementById(settingsProjectPickerId);
  trigger?.focus();
  trigger?.click();
}
