# Banneret Hub: $path under the release base. A signed mirror URL keeps its token in the query, so
# the path goes in front of it.
function Get-ReleaseUrl([string] $path) {
  $parts = $baseUrl.Split([char[]]"?", 2)
  $query = if ($parts.Length -gt 1) { "?" + $parts[1] } else { "" }
  return $parts[0].TrimEnd("/") + "/" + $path + $query
}

# With a mirror, the newest version comes from its feed file for this track, the file the app reads
# too. GitHub is never asked.
if (-not $version -and $env:BANNERET_RELEASE_BASE_URL) {
  $feed = switch ($channel) {
    "stable" { "latest.yml" }
    "nightly" { "nightly.yml" }
    "preview" { Fail "the mirror has no preview builds; set BANNERET_VERSION" }
    default { Fail "BANNERET_CHANNEL must be stable, nightly, or preview" }
  }
  $versionPattern = if ($channel -eq "nightly") { '\d+\.\d+\.\d+-nightly\.\d+\.\d+' } else { '\d+\.\d+\.\d+' }
  $feedFile = [System.IO.Path]::GetTempFileName()
  try {
    Fetch (Get-ReleaseUrl $feed) $feedFile
    $feedText = [System.IO.File]::ReadAllText($feedFile)
  } catch {
    # Not the error itself, which can repeat the mirror URL.
    Fail "could not read $feed from the mirror; set BANNERET_VERSION"
  } finally {
    Remove-Item -LiteralPath $feedFile -Force -ErrorAction SilentlyContinue
  }
  if ($feedText -notmatch "(?m)^version:\s*[`"']?($versionPattern)[`"']?\s*$") {
    Fail "$feed on the mirror names no $channel release; set BANNERET_VERSION"
  }
  $version = $Matches[1]
}

