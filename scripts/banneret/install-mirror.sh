# Banneret Hub: $1 under the release base. A signed mirror URL keeps its token in the query, so
# the path goes in front of it.
release_url() {
  release_path="${base_url%%\?*}"
  release_query="${base_url#"$release_path"}"
  while [ "${release_path%/}" != "$release_path" ]; do release_path="${release_path%/}"; done
  printf '%s/%s%s' "$release_path" "$1" "$release_query"
}

# With a mirror, the newest version comes from its feed file for this platform and track, the file
# the app reads too. GitHub is never asked.
if [ -z "$version" ] && [ -n "${BANNERET_RELEASE_BASE_URL:-}" ]; then
  number='[0-9][0-9]*'
  case "$channel" in
    stable) feed=latest version_pattern="${number}\.${number}\.${number}" ;;
    nightly) feed=nightly version_pattern="${number}\.${number}\.${number}-nightly\.${number}\.${number}" ;;
    preview) fail "the mirror has no preview builds; set BANNERET_VERSION" ;;
    *) fail "BANNERET_CHANNEL must be stable, nightly, or preview" ;;
  esac
  case "${platform}-${arch}" in
    darwin-*) feed="${feed}-mac.yml" ;;
    linux-arm64) feed="${feed}-linux-arm64.yml" ;;
    *) feed="${feed}-linux.yml" ;;
  esac
  tmp_feed="$(mktemp)"
  if ! fetch "$(release_url "$feed")" "$tmp_feed"; then
    rm -f "$tmp_feed"
    fail "could not read ${feed} from the mirror; set BANNERET_VERSION"
  fi
  version="$(sed -n "s/^version:[[:space:]]*[\"']\{0,1\}\(${version_pattern}\)[\"']\{0,1\}[[:space:]]*\$/\1/p" "$tmp_feed" | head -n 1)"
  rm -f "$tmp_feed"
  [ -n "$version" ] || fail "${feed} on the mirror names no ${channel} release; set BANNERET_VERSION"
fi

