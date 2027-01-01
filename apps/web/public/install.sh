#!/usr/bin/env bash
# AUTO-SYNCED COPY — DO NOT EDIT DIRECTLY.
# Canonical source: apps/cli/install/install.sh. To update this file, edit
# the canonical source and run `scripts/sync-installers.sh` (or copy by
# hand). A diff against the canonical version fails the CI check in
# .github/workflows/sync-installers-check.yml.
#
#
# Mergwell CLI installer (Linux / macOS).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/octopusreview/octopus/master/apps/cli/install/install.sh | bash
#
# The script's shebang is /usr/bin/env bash and it uses bash-isms
# (set -o pipefail, `[[...]]` would-be patterns) — piping into `sh`
# can break on dash/ash. Documented `| bash` accordingly.
#
# What it does:
#   1. Detects your OS + CPU architecture
#   2. Fetches the latest `octp-v*` release from GitHub
#   3. Downloads the matching native binary
#   4. Installs it to ~/.mergwell/bin/mergwell (or $MERGWELL_INSTALL_DIR), with
#      `mgw` as a short alias and `octp`, the previous command name, as an
#      alias until 30 June 2027
#   5. Adds ~/.mergwell/bin to your PATH in your shell's startup files (zsh and bash;
#      other shells get the line to add printed)
#
# A machine that already has ~/.octopus from before the rename keeps using it.
#
# After install, run `mergwell` to launch the first-run onboarding wizard.
#
# Environment variables (the earlier OCTOPUS_INSTALL_* names are still read):
#   MERGWELL_INSTALL_DIR  Override install directory (default: $HOME/.mergwell/bin)
#   MERGWELL_INSTALL_REPO Override the GitHub repo (default: octopusreview/octopus)
#   MERGWELL_INSTALL_TAG  Install a specific tag instead of latest (e.g. octp-v0.2.0)
#   MERGWELL_INSTALL_API  Override the GitHub API base URL (default: https://api.github.com)
#   MERGWELL_INSTALL_RESOLVE_ONLY=1  Print the resolved tag and exit without downloading
#   GITHUB_TOKEN         Optional; authenticates the release lookup (higher API rate limit)
#
# Exit codes:
#   0 success
#   1 unsupported OS/arch, network failure, or write failure

set -euo pipefail

REPO="${MERGWELL_INSTALL_REPO:-${OCTOPUS_INSTALL_REPO:-octopusreview/octopus}}"
# A machine with ~/.octopus from before the rename keeps it: the CLI reads its
# settings there, and its bin folder is already on PATH.
if [ -d "$HOME/.octopus" ] && [ ! -d "$HOME/.mergwell" ]; then
  default_dir="$HOME/.octopus/bin"
else
  default_dir="$HOME/.mergwell/bin"
fi
INSTALL_DIR="${MERGWELL_INSTALL_DIR:-${OCTOPUS_INSTALL_DIR:-$default_dir}}"
PINNED_TAG="${MERGWELL_INSTALL_TAG:-${OCTOPUS_INSTALL_TAG:-}}"
RESOLVE_ONLY="${MERGWELL_INSTALL_RESOLVE_ONLY:-${OCTOPUS_INSTALL_RESOLVE_ONLY:-0}}"
SKIP_VERIFY="${MERGWELL_INSTALL_SKIP_VERIFY:-${OCTOPUS_INSTALL_SKIP_VERIFY:-0}}"
BINARY_NAME="mergwell"
# Same binary under these names. `octp` is the previous command name: drop it
# after 30 June 2027.
ALIASES="mgw octp"
# Release tags and assets keep the `octp` prefix.
ASSET_PREFIX="octp"
API_BASE="${MERGWELL_INSTALL_API:-${OCTOPUS_INSTALL_API:-https://api.github.com}}"
# Releases are listed newest-first, 100 per page; MAX_PAGES bounds the walk.
# 10 x 100 is also GitHub's listing cap (page 11 returns HTTP 422), so don't
# raise it — an octp release older than 1000 platform releases needs a re-cut.
MAX_PAGES=10
auth_header=()
if [ -n "${GITHUB_TOKEN:-}" ]; then
  auth_header=(-H "Authorization: Bearer $GITHUB_TOKEN")
fi

# ── Step 1: detect platform ──────────────────────────────────────────────────

uname_s=$(uname -s 2>/dev/null || echo "")
uname_m=$(uname -m 2>/dev/null || echo "")

case "$uname_s" in
  Linux)  os="linux"  ;;
  Darwin) os="darwin" ;;
  *)
    echo "Error: unsupported OS: $uname_s" >&2
    echo "Supported: Linux, macOS. On Windows, use install.ps1 (PowerShell)." >&2
    exit 1
    ;;
esac

case "$uname_m" in
  x86_64|amd64) arch="x64"   ;;
  arm64|aarch64) arch="arm64" ;;
  *)
    echo "Error: unsupported CPU architecture: $uname_m" >&2
    echo "Supported: x86_64, arm64." >&2
    exit 1
    ;;
esac

asset="${ASSET_PREFIX}-${os}-${arch}"

# ── Step 2: resolve the release tag ──────────────────────────────────────────

if [ -n "$PINNED_TAG" ]; then
  tag="$PINNED_TAG"
  echo "Installing pinned version: $tag"
else
  echo "Looking up latest octp release on $REPO ..."
  # Find the most recent NON-DRAFT, NON-PRERELEASE octp-v* tag.
  # `jq` is not assumed (some minimal install targets — alpine, distroless,
  # CI runners — don't have it), so parse with sed/grep. GitHub returns
  # `/releases` as a JSON ARRAY where each release is one object on the
  # same line. We split objects by inserting a real newline at every
  # `},{` boundary so line-oriented grep can filter by draft/prerelease
  # siblings without false-matching across objects.
  #
  # macOS portability: BSD sed treats `\n` in the REPLACEMENT as a
  # literal `n` (only the recognise-`\n`-in-pattern semantics is shared
  # with GNU sed). Use the portable form — a backslash immediately
  # followed by a real newline character inside the s/// replacement,
  # which both GNU and BSD sed interpret as a newline. The `[[:space:]]`
  # POSIX class is used everywhere else for the same portability reason
  # (GNU `\s` would silently match "s" on busybox grep / BSD sed).
  # Users testing prerelease tags can still override via MERGWELL_INSTALL_TAG.
  #
  # Platform releases (v1.0.x) are cut far more often than octp releases, so
  # the newest octp-v* tag is usually NOT on the first page. Walk the pages
  # (newest first, 100 per request) until one turns up or the list ends (#775).
  # A no-match grep exits 1, which under `pipefail` would abort the whole
  # script silently — hence the `|| true`.
  tag=""
  page=1
  while [ "$page" -le "$MAX_PAGES" ]; do
    api_url="${API_BASE}/repos/${REPO}/releases?per_page=100&page=${page}"
    if ! body=$(curl -fsSL --retry 3 --retry-delay 1 ${auth_header[@]+"${auth_header[@]}"} "$api_url"); then
      echo "Error: GitHub API request failed: $api_url" >&2
      echo "If you are rate-limited, set GITHUB_TOKEN to authenticate the lookup." >&2
      exit 1
    fi
    # GitHub pretty-prints its JSON (one field per line). Strip ALL whitespace
    # first so the `},{` object boundaries and the empty page `[]` are literal;
    # nothing we match on (tag names, draft/prerelease flags) contains spaces.
    body=$(printf '%s' "$body" | tr -d '[:space:]')
    # An empty array means we walked past the last page.
    if [ "$body" = "[]" ]; then
      break
    fi
    tag=$(
      printf '%s' "$body" \
        | sed 's/},{/}\
{/g' \
        | grep -v '"draft"[[:space:]]*:[[:space:]]*true' \
        | grep -v '"prerelease"[[:space:]]*:[[:space:]]*true' \
        | grep -E '"tag_name"[[:space:]]*:[[:space:]]*"octp-v' \
        | head -1 \
        | sed -E 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/'
    ) || true
    if [ -n "$tag" ]; then
      break
    fi
    page=$((page + 1))
  done
  if [ -z "$tag" ]; then
    echo "Error: could not find any non-prerelease octp-v* on $REPO." >&2
    echo "If you are testing a prerelease, pin a tag with MERGWELL_INSTALL_TAG=octp-v0.X.Y" >&2
    exit 1
  fi
  echo "Latest release: $tag"
fi

if [ "$RESOLVE_ONLY" = "1" ]; then
  echo "Resolved $tag (MERGWELL_INSTALL_RESOLVE_ONLY=1: nothing downloaded)."
  exit 0
fi

# ── Step 3: download ─────────────────────────────────────────────────────────

download_url="https://github.com/${REPO}/releases/download/${tag}/${asset}"
sums_url="https://github.com/${REPO}/releases/download/${tag}/SHA256SUMS.txt"
echo "Downloading $download_url ..."

mkdir -p "$INSTALL_DIR"
tmp_file="$(mktemp)"
sums_file="$(mktemp)"
trap 'rm -f "$tmp_file" "$sums_file"' EXIT

if ! curl -fL --progress-bar -o "$tmp_file" "$download_url"; then
  echo "Error: failed to download $asset from $tag." >&2
  echo "The release might not have a binary for ${os}-${arch}." >&2
  exit 1
fi

# ── Step 3b: verify SHA256 checksum ──────────────────────────────────────────
# octp-release.yml generates SHA256SUMS.txt and attaches it to every release.
# Verifying the binary against the published sum protects against:
#   - In-flight tampering on a compromised mirror (GitHub itself signs the
#     download but the asset chain is still worth re-checking).
#   - Truncated downloads (curl exit code is the only signal otherwise).
# If sums file is missing on a release (older builds), we abort with a clear
# message — passing MERGWELL_INSTALL_SKIP_VERIFY=1 documents the trade-off
# explicitly when the user knowingly accepts the risk (e.g. CI pinning a tag
# pre-dating the sums-generation workflow).

if [ "$SKIP_VERIFY" = "1" ]; then
  echo "SKIPPING SHA256 verification (MERGWELL_INSTALL_SKIP_VERIFY=1)."
else
  if curl -fsSL -o "$sums_file" "$sums_url"; then
    expected=$(grep -F "  $asset" "$sums_file" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')
    if [ -z "$expected" ]; then
      echo "Error: no SHA256SUMS.txt entry for $asset on $tag." >&2
      echo "Run with MERGWELL_INSTALL_SKIP_VERIFY=1 to bypass (NOT recommended)." >&2
      exit 1
    fi
    if command -v sha256sum >/dev/null 2>&1; then
      actual=$(sha256sum "$tmp_file" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')
    elif command -v shasum >/dev/null 2>&1; then
      actual=$(shasum -a 256 "$tmp_file" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')
    else
      echo "Error: neither sha256sum nor shasum found; cannot verify the download." >&2
      echo "Run with MERGWELL_INSTALL_SKIP_VERIFY=1 to bypass (NOT recommended)." >&2
      exit 1
    fi
    if [ "$expected" != "$actual" ]; then
      echo "Error: SHA256 mismatch for $asset." >&2
      echo "  expected: $expected" >&2
      echo "  actual:   $actual" >&2
      echo "The download may be corrupt or tampered. Aborting." >&2
      exit 1
    fi
    echo "✓ Verified SHA256 ($expected)"
  else
    echo "Error: could not download SHA256SUMS.txt from $tag." >&2
    echo "Older releases pre-date the sums workflow — re-run with" >&2
    echo "MERGWELL_INSTALL_SKIP_VERIFY=1 if you accept that risk." >&2
    exit 1
  fi
fi

# ── Step 4: install ──────────────────────────────────────────────────────────

target="${INSTALL_DIR}/${BINARY_NAME}"
# Keep the EXIT trap active across the move so a failed mv (bad perms / missing
# INSTALL_DIR) still cleans up $tmp_file instead of leaking it.
if ! mv "$tmp_file" "$target"; then
  echo "Error: failed to install to $target (check permissions / INSTALL_DIR)." >&2
  exit 1
fi
chmod +x "$target"
trap - EXIT

# Relative links, so the install directory can be moved. `ln -sf` also replaces
# the `octp` binary an earlier installer left there.
for alias in $ALIASES; do
  ln -sf "$BINARY_NAME" "${INSTALL_DIR}/${alias}" \
    || echo "Note: could not create the ${alias} alias in $INSTALL_DIR." >&2
done

echo ""
echo "Installed $BINARY_NAME → $target (also as: $ALIASES)"

# ── Step 5: PATH ─────────────────────────────────────────────────────────────
# Write the PATH line to the startup files of the user's shell, so the command
# is found in every new terminal, editor and script. ~/.zshrc alone is not
# enough: only interactive shells read it.

case "$INSTALL_DIR" in
  "$HOME"/*) path_dir="\$HOME${INSTALL_DIR#"$HOME"}" ;;
  *)         path_dir="$INSTALL_DIR" ;;
esac
path_line="export PATH=\"$path_dir:\$PATH\""
path_written=""

# Append the PATH line to a startup file unless the file already names the folder.
add_to_path() {
  if [ -f "$1" ] && { grep -qF "$INSTALL_DIR" "$1" || grep -qF "$path_dir" "$1"; }; then
    return 0
  fi
  if { printf '\n# Mergwell CLI\n%s\n' "$path_line" >> "$1"; } 2>/dev/null; then
    echo "Added $INSTALL_DIR to your PATH in $1"
    path_written=1
  else
    echo "Note: could not write to $1." >&2
  fi
}

case "$(basename "${SHELL:-}")" in
  zsh)
    # Every zsh reads .zshenv: login, interactive and scripts.
    add_to_path "${ZDOTDIR:-$HOME}/.zshenv"
    ;;
  bash)
    add_to_path "$HOME/.bashrc"
    # A login bash reads only the first of these that exists. Never create
    # .bash_profile: it would hide an existing .profile.
    login_file="$HOME/.profile"
    for f in "$HOME/.bash_profile" "$HOME/.bash_login"; do
      if [ -f "$f" ]; then login_file="$f"; break; fi
    done
    add_to_path "$login_file"
    ;;
esac

echo ""
case ":$PATH:" in
  *":$INSTALL_DIR:"*)
    echo "Get started: $BINARY_NAME"
    ;;
  *)
    if [ -n "$path_written" ]; then
      echo "Open a new terminal, then run: $BINARY_NAME"
      echo "To use it in this terminal now:"
    else
      echo "$INSTALL_DIR is not on your PATH. Add this line to your shell's startup file:"
    fi
    echo ""
    echo "  $path_line"
    ;;
esac
