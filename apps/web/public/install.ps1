# AUTO-SYNCED COPY — DO NOT EDIT DIRECTLY.
# Canonical source: apps/cli/install/install.ps1. To update this file, edit
# the canonical source and run `scripts/sync-installers.sh` (or copy by
# hand). A diff against the canonical version fails the CI check in
# .github/workflows/sync-installers-check.yml.
#
# Mergwell CLI installer (Windows / PowerShell).
#
# Usage:
#   irm https://raw.githubusercontent.com/octopusreview/octopus/master/apps/cli/install/install.ps1 | iex
#
# What it does:
#   1. Detects your CPU architecture
#   2. Fetches the latest `octp-v*` release from GitHub
#   3. Downloads the matching native .exe
#   4. Installs it to $env:USERPROFILE\.mergwell\bin\mergwell.exe (or $env:MERGWELL_INSTALL_DIR),
#      with `mgw` as a short alias and `octp`, the previous command name, as an
#      alias until 30 June 2027
#   5. Adds the install directory to your user PATH (idempotent)
#
# After install, run `mergwell` to launch the first-run onboarding wizard.
#
# A machine that already has .octopus from before the rename keeps using it.
#
# Environment variables (the earlier OCTOPUS_INSTALL_* names are still read):
#   $env:MERGWELL_INSTALL_DIR   Override install directory
#   $env:MERGWELL_INSTALL_REPO  Override the GitHub repo (default: octopusreview/octopus)
#   $env:MERGWELL_INSTALL_TAG   Install a specific tag instead of latest
#   $env:MERGWELL_INSTALL_API   Override the GitHub API base URL (default: https://api.github.com)
#   $env:MERGWELL_INSTALL_RESOLVE_ONLY=1  Print the resolved tag and exit without downloading
#   $env:GITHUB_TOKEN          Optional; authenticates the release lookup (higher API rate limit)

$ErrorActionPreference = "Stop"

# $env:MERGWELL_INSTALL_<name>, or $env:OCTOPUS_INSTALL_<name>, its name before the rename.
function Get-InstallOption([string]$Name) {
  $value = [Environment]::GetEnvironmentVariable("MERGWELL_INSTALL_$Name")
  if ($value) { return $value }
  return [Environment]::GetEnvironmentVariable("OCTOPUS_INSTALL_$Name")
}

$Repo        = Get-InstallOption "REPO"
if (-not $Repo) { $Repo = "octopusreview/octopus" }
$InstallDir  = Get-InstallOption "DIR"
if (-not $InstallDir) {
  # A machine with .octopus from before the rename keeps it: the CLI reads its
  # settings there, and its bin folder is already on PATH.
  $previous = Join-Path $env:USERPROFILE ".octopus"
  $current  = Join-Path $env:USERPROFILE ".mergwell"
  $base = if ((Test-Path $previous) -and -not (Test-Path $current)) { $previous } else { $current }
  $InstallDir = Join-Path $base "bin"
}
$BinaryName  = "mergwell.exe"
# Same binary under these names. `octp` is the previous command name: drop it
# after 30 June 2027.
$Aliases     = @("mgw.exe", "octp.exe")
$ApiBase     = Get-InstallOption "API"
if (-not $ApiBase) { $ApiBase = "https://api.github.com" }
$ApiHeaders  = @{ "User-Agent" = "octp-installer" }
if ($env:GITHUB_TOKEN) { $ApiHeaders["Authorization"] = "Bearer $($env:GITHUB_TOKEN)" }

# ── Step 1: arch ─────────────────────────────────────────────────────────────

# We only ship x64 today. ARM64 Windows can fall back to x64 emulation; if a
# native ARM64 build is added later, expand this map.
$arch = "x64"
$asset = "octp-windows-${arch}.exe"

# ── Step 2: resolve release tag ──────────────────────────────────────────────

if (Get-InstallOption "TAG") {
  $tag = Get-InstallOption "TAG"
  Write-Host "Installing pinned version: $tag"
} else {
  Write-Host "Looking up latest octp release on $Repo ..."
  # Find the most recent NON-DRAFT, NON-PRERELEASE octp-v* tag.
  # Users testing prerelease tags can override via $env:MERGWELL_INSTALL_TAG.
  # Platform releases (v1.0.x) are cut far more often than octp releases, so
  # the newest octp-v* tag is usually NOT on the first page. Walk the pages
  # (newest first, 100 per request) until one turns up or the list ends (#775).
  $tag = $null
  $page = 1
  # 10 x 100 is also GitHub's listing cap (page 11 returns HTTP 422); don't raise it.
  $maxPages = 10
  while ($page -le $maxPages) {
    $response = Invoke-RestMethod -Uri "$ApiBase/repos/$Repo/releases?per_page=100&page=$page" -Headers $ApiHeaders
    # PowerShell 7 emits the JSON array as ONE object (so @(Invoke-RestMethod ...)
    # would be a 1-element array holding the whole page) and 5.1 emits $null for
    # an empty page. Piping enumerates both into a flat list of release objects.
    $releases = @($response | Where-Object { $null -ne $_ })
    if ($releases.Count -eq 0) { break }   # walked past the last page
    $tag = (
      $releases |
        Where-Object { -not $_.draft -and -not $_.prerelease -and $_.tag_name -like "octp-v*" } |
        Select-Object -First 1
    ).tag_name
    if ($tag) { break }
    $page++
  }
  if (-not $tag) {
    Write-Error "Could not find any non-prerelease octp-v* on $Repo. Pin a tag with `$env:MERGWELL_INSTALL_TAG = 'octp-v0.X.Y'`."
    exit 1
  }
  Write-Host "Latest release: $tag"
}

if ((Get-InstallOption "RESOLVE_ONLY") -eq "1") {
  Write-Host "Resolved $tag (MERGWELL_INSTALL_RESOLVE_ONLY=1: nothing downloaded)."
  exit 0
}

# ── Step 3: download ─────────────────────────────────────────────────────────

$downloadUrl = "https://github.com/$Repo/releases/download/$tag/$asset"
$sumsUrl = "https://github.com/$Repo/releases/download/$tag/SHA256SUMS.txt"
Write-Host "Downloading $downloadUrl ..."

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$target = Join-Path $InstallDir $BinaryName

try {
  Invoke-WebRequest -Uri $downloadUrl -OutFile $target -UseBasicParsing
} catch {
  Write-Error "Failed to download $asset from $tag. The release might not have a Windows binary."
  exit 1
}

# ── Step 3b: verify SHA256 checksum ──────────────────────────────────────────
# octp-release.yml generates SHA256SUMS.txt and attaches it to every release.
# Verifying the binary against the published sum protects against in-flight
# tampering and truncated downloads. Set $env:MERGWELL_INSTALL_SKIP_VERIFY="1"
# to bypass (only do this when pinning a tag pre-dating the sums workflow).

if ((Get-InstallOption "SKIP_VERIFY") -eq "1") {
  Write-Host "SKIPPING SHA256 verification (MERGWELL_INSTALL_SKIP_VERIFY=1)."
} else {
  $sumsTmp = New-TemporaryFile
  try {
    try {
      Invoke-WebRequest -Uri $sumsUrl -OutFile $sumsTmp -UseBasicParsing
    } catch {
      Remove-Item $target -Force -ErrorAction SilentlyContinue
      Write-Error "Could not download SHA256SUMS.txt from $tag. Older releases pre-date the sums workflow — set `$env:MERGWELL_INSTALL_SKIP_VERIFY='1' if you accept that risk."
      exit 1
    }
    $expectedLine = Get-Content $sumsTmp | Where-Object { $_ -match "  $([Regex]::Escape($asset))$" } | Select-Object -First 1
    if (-not $expectedLine) {
      Remove-Item $target -Force -ErrorAction SilentlyContinue
      Write-Error "No SHA256SUMS.txt entry for $asset on $tag. Set `$env:MERGWELL_INSTALL_SKIP_VERIFY='1' to bypass (NOT recommended)."
      exit 1
    }
    $expected = ($expectedLine -split "\s+")[0]
    $actual = (Get-FileHash -Algorithm SHA256 -Path $target).Hash.ToLower()
    if ($expected -ne $actual) {
      Remove-Item $target -Force -ErrorAction SilentlyContinue
      Write-Error "SHA256 mismatch for $asset. expected=$expected actual=$actual. The download may be corrupt or tampered. Aborting."
      exit 1
    }
    Write-Host "Verified SHA256 ($expected)"
  } finally {
    Remove-Item $sumsTmp -Force -ErrorAction SilentlyContinue
  }
}

# Hard links need no admin rights (symlinks do). Remove first: this also
# replaces the octp.exe an earlier installer left there.
foreach ($alias in $Aliases) {
  $aliasPath = Join-Path $InstallDir $alias
  Remove-Item -Force $aliasPath -ErrorAction SilentlyContinue
  try {
    New-Item -ItemType HardLink -Path $aliasPath -Target $target -ErrorAction Stop | Out-Null
  } catch {
    Copy-Item -Force $target $aliasPath
  }
}

Write-Host ""
Write-Host "Installed mergwell → $target (also as: mgw, octp)"

# ── Step 4: PATH ─────────────────────────────────────────────────────────────

$userPath = [Environment]::GetEnvironmentVariable("PATH", "User")
$pathEntries = $userPath -split ";" | Where-Object { $_ -ne "" }
if ($pathEntries -notcontains $InstallDir) {
  $newPath = ($pathEntries + $InstallDir) -join ";"
  [Environment]::SetEnvironmentVariable("PATH", $newPath, "User")
  Write-Host "Added $InstallDir to your user PATH."
  Write-Host ""
  Write-Host "Open a new PowerShell window, then run: mergwell"
} else {
  Write-Host "$InstallDir is already on your PATH."
  Write-Host ""
  Write-Host "Get started: mergwell"
}
