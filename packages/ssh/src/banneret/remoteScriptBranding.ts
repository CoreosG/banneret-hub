/** Apply branding to static shell templates before interpolating caller-provided values. */
export function brandRemoteScript(template: string): string {
  return template
    .replaceAll("$HOME/.t3", "$HOME/.banneret")
    .replaceAll("readlink .t3)", "readlink .banneret)")
    .replaceAll("command -v t3 ", "command -v banneret ")
    .replaceAll('"t3 v$T3_ARCHIVE_VERSION"', '"banneret v$T3_ARCHIVE_VERSION"')
    .replaceAll(
      "install t3 %s on it with https://t3.codes/install.sh",
      "install banneret %s on it with https://github.com/CoreosG/banneret-hub/releases/latest/download/install.sh",
    );
}
