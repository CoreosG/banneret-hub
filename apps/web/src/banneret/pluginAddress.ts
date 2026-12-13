import { parseBanneretRelayAddress } from "@t3tools/contracts";

export function pluginAddressError(value: string, field: "plugin" | "manifest") {
  const text = value.trim();
  if (!text && field === "manifest") return null;
  if (!text) return "Paste the plugin link from your provider.";
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text))
    return "Enter the full " + field + " URL starting with https://";
  const url = new URL(text);
  if (!parseBanneretRelayAddress(url.origin).ok)
    return "Use HTTPS for remote plugins. HTTP is only supported on this machine.";
  if (url.username || url.password || url.search || url.hash)
    return "Use a plain " + field + " URL without a login, query or fragment.";
  return null;
}
