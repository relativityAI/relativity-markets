#!/bin/sh
# relativity installer — one entry point, no checkout required.
#
#   macOS / Linux:  curl -fsSL <raw>/install.sh | sh
#   Windows:        use install.ps1 in PowerShell (this script points you
#                   there and exits — no Git Bash needed anymore)
#
# From a checkout (`bash install.sh`) it uses the repo's own files, so
# `git pull` keeps the launcher current. Piped, it downloads the stack
# definition into ~/.local/share/relativity. Re-running is safe: packages
# and PATH setup already in place are skipped.
#
# Logic previously split across scripts/install-{common,linux,windows}.sh is
# inlined so `curl | sh` works without a repository.
set -e

BASE=${RELATIVITY_RAW_BASE:-https://raw.githubusercontent.com/relativityAI/relativity-markets/main}
INSTALL_DIR=$HOME/.local/share/relativity

command_exists() { command -v "$1" >/dev/null 2>&1; }

# --- theme (the app's own palette) -----------------------------------------
# Ink/signals come straight from client/src/index.css: accent cyan, positive
# green, negative red, tertiary ink for hints. Colour only when stdout is a
# terminal and NO_COLOR is unset, so logs and the test suite stay clean.
#
# esc must be a real ESC byte: printf '%s' does NOT expand backslash escapes
# in its arguments (only in the format string), so '\033[…m' stored as text
# would print as visible garbage instead of a colour.
esc=$(printf '\033')
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then
  # Terminal background: COLORFGBG is "fg;bg" — bg 0–6 is dark, 7–15 light.
  bg=dark
  case ${COLORFGBG:-} in
    *';15' | *';14' | *';13' | *';12' | *';11' | *';10' | *';9' | *';8' | *';7') bg=light ;;
  esac
  if [ "$bg" = dark ]; then
    c_accent="${esc}[38;2;34;211;238m" # --accent-primary (dark)
  else
    c_accent="${esc}[38;2;14;116;144m" # --accent-primary (light)
  fi
  c_ok="${esc}[38;2;76;139;107m"   # --signal-positive
  c_err="${esc}[38;2;184;92;92m"   # --signal-negative
  c_dim="${esc}[38;2;117;117;111m" # --ink-tertiary
  c_bold="${esc}[1m"
  c_reset="${esc}[0m"
else
  c_accent= c_ok= c_err= c_dim= c_bold= c_reset=
fi

# Banner art is 75 columns wide — below that, box-drawing wraps and the
# letters shred, so we skip the art and let the plain-text line carry the name.
BANNER_COLS=75

term_cols() {
  c=${COLUMNS:-}
  case $c in '' | *[!0-9]* | 0) c=$(tput cols 2>/dev/null || true) ;; esac
  case $c in '' | *[!0-9]* | 0) c=80 ;; esac
  printf '%s' "$c"
}

# The wordmark, printed above everything the installer says.
print_banner() {
  if [ "$(term_cols)" -lt "$BANNER_COLS" ]; then
    return 0
  fi
  printf '%s' "$c_accent"
  cat <<'BANNER'
 ██████╗ ███████╗██╗      █████╗ ████████╗██╗██╗   ██╗██╗████████╗██╗   ██╗
 ██╔══██╗██╔════╝██║     ██╔══██╗╚══██╔══╝██║██║   ██║██║╚══██╔══╝╚██╗ ██╔╝
 ██████╔╝█████╗  ██║     ███████║   ██║   ██║██║   ██║██║   ██║    ╚████╔╝
 ██╔══██╗██╔══╝  ██║     ██╔══██║   ██║   ██║╚██╗ ██╔╝██║   ██║     ╚██╔╝
 ██║  ██║███████╗███████╗██║  ██║   ██║   ██║ ╚████╔╝ ██║   ██║      ██║
 ╚═╝  ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═══╝  ╚═╝   ╚═╝      ╚═╝

 ███╗   ███╗ █████╗ ██████╗ ██╗  ██╗███████╗████████╗███████╗
 ████╗ ████║██╔══██╗██╔══██╗██║ ██╔╝██╔════╝╚══██╔══╝██╔════╝
 ██╔████╔██║████████║██████╔╝█████╔╝ █████╗     ██║   ███████╗
 ██║╚██╔╝██║██╔══██║██╔══██╗██╔═██╗ ██╔══╝     ██║   ╚════██║
 ██║ ╚═╝ ██║██║  ██║██║  ██║██║  ██╗███████╗   ██║   ███████║
 ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚══════╝   ╚═╝   ╚══════╝
BANNER
  printf '%s' "$c_reset"
}

# docker-pull-style bar: render_bar <pct> <label>, redraws in place.
render_bar() {
  pct=$1
  label=$2
  width=28
  if [ "$pct" -gt 100 ]; then pct=100; fi
  if [ "$pct" -lt 0 ]; then pct=0; fi
  filled=$((pct * width / 100))
  bar=
  i=0
  while [ "$i" -lt "$width" ]; do
    if [ "$i" -lt "$filled" ]; then bar=$bar'█'; else bar=$bar'░'; fi
    i=$((i + 1))
  done
  printf '\r%s%s%s %s%3d%%%s %s%s%s\033[K' \
    "$c_accent" "$bar" "$c_reset" "$c_bold" "$pct" "$c_reset" "$c_dim" "$label" "$c_reset"
}

# download <url> <dest> <label> — real byte progress while the file lands.
download() {
  url=$1
  dest=$2
  label=$3
  total=$(curl -fsSI "$url" 2>/dev/null | tr -d '\r' |
    awk 'tolower($1) == "content-length:" { print $2 }' | tail -1)
  curl -fsSL "$url" -o "$dest" &
  cpid=$!
  if [ -t 1 ] && [ -n "$total" ] && [ "$total" -gt 0 ] 2>/dev/null; then
    while kill -0 "$cpid" 2>/dev/null; do
      have=$(wc -c 2>/dev/null <"$dest" || echo 0)
      render_bar $((have * 100 / total)) "$label"
      sleep 0.2
    done
    render_bar 100 "$label"
    printf '\n'
  fi
  wait "$cpid"
}

step_ok() { printf '  %s✓%s %s\n' "$c_ok" "$c_reset" "$1"; }
step_info() { printf '  %s·%s %s\n' "$c_accent" "$c_reset" "$1"; }

print_banner
printf '\n%s  Relativity Markets%s   %slocal investment-research platform%s\n' "$c_bold" "$c_reset" "$c_dim" "$c_reset"
printf '%s  %s%s\n\n' "$c_dim" "$BASE" "$c_reset"

case $(uname -s) in
  MINGW* | MSYS* | CYGWIN*)
    echo "Windows uses the PowerShell installer — run this in PowerShell:" >&2
    echo "  irm $BASE/install.ps1 | iex" >&2
    exit 1
    ;;
esac

# Checkout mode when this script lives in (or is piped from) a repo checkout:
# use its docker-compose.yml + launcher instead of downloading.
ROOT=$(cd "$(dirname "$0")" 2>/dev/null && pwd || echo "")
LAUNCHER=
if [ -n "$ROOT" ] && [ -f "$ROOT/docker-compose.yml" ] && [ -f "$ROOT/bin/relativity" ]; then
  LAUNCHER=$ROOT/bin/relativity
fi

# --- requirements (Docker, Compose plugin, curl) ---------------------------

have_docker=no
have_compose=no
have_curl=no

# Recheck after installing so a successful run never leaves stale state behind.
check_requirements() {
  have_docker=no
  have_compose=no
  have_curl=no
  if command_exists docker; then
    have_docker=yes
    if docker compose version >/dev/null 2>&1; then have_compose=yes; fi
  fi
  command_exists curl && have_curl=yes
  [ "$have_docker" = yes ] && [ "$have_compose" = yes ] && [ "$have_curl" = yes ]
}

missing_packages() {
  missing=""
  [ "$have_docker" = yes ] || missing="$missing docker"
  [ "$have_compose" = yes ] || missing="$missing docker-compose"
  command_exists curl || missing="$missing curl"
  printf '%s' "$missing"
}

docker_required() {
  echo "Missing or unusable:$(missing_packages)" >&2
  echo "Docker is required to run Relativity." >&2
  echo "Install:  https://docs.docker.com/get-docker/" >&2
  echo "Then re-run this installer." >&2
  exit 1
}

docker_daemon_hint() {
  if [ "$(uname -s)" = Linux ]; then
    echo "Start it with:  sudo systemctl start docker" >&2
    if [ "$(id -u)" -ne 0 ]; then
      echo "If your user is not in the docker group: sudo usermod -aG docker $(id -un) (then log out/in)" >&2
    fi
  else
    echo "Start Docker Desktop and re-run this installer." >&2
  fi
}

verify_docker_daemon() {
  if ! docker info >/dev/null 2>&1; then
    echo "Docker is installed but its daemon is not reachable." >&2
    docker_daemon_hint
    exit 1
  fi
}

# Missing packages are installed with the system package manager (sudo may
# prompt). Set RELATIVITY_SKIP_PACKAGE_INSTALL=1 to disable.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

prepare_sudo() {
  if [ "$(id -u)" -eq 0 ]; then return 0; fi
  if ! command_exists sudo; then
    echo "sudo is required to install the missing packages." >&2
    return 1
  fi
  sudo -v || return 1
}

detect_package_manager() {
  DISTRO_ID=
  DISTRO_LIKE=
  if [ -r /etc/os-release ]; then
    # /etc/os-release is shell assignments (KEY="value"), safe to source.
    # shellcheck disable=SC1091
    . /etc/os-release
    DISTRO_ID=${ID:-}
    DISTRO_LIKE=${ID_LIKE:-}
  fi

  case " $DISTRO_ID $DISTRO_LIKE " in
    *ubuntu* | *debian*)
      PKG_MANAGER=apt
      DOCKER_PKG=docker.io
      # Docker's own repo provides docker-compose-plugin; plain Debian/Ubuntu
      # ship the standalone v2 package instead.
      COMPOSE_PKG=docker-compose-plugin
      if command_exists apt-cache && ! apt-cache show "$COMPOSE_PKG" >/dev/null 2>&1; then
        COMPOSE_PKG=docker-compose-v2
      fi
      ;;
    *fedora* | *rhel* | *centos* | *rocky* | *alma*)
      PKG_MANAGER=dnf
      DOCKER_PKG=docker
      COMPOSE_PKG=docker-compose-plugin
      ;;
    *arch* | *manjaro*)
      PKG_MANAGER=pacman
      DOCKER_PKG=docker
      COMPOSE_PKG=docker-compose
      ;;
    *)
      return 1
      ;;
  esac
  CURL_PKG=curl
}

install_packages() {
  if [ "$(uname -s)" != Linux ]; then
    echo "Automatic installation is only available on Linux." >&2
    echo "On macOS, install Docker Desktop first: https://docs.docker.com/get-docker/" >&2
    echo "  (or: brew install --cask docker — then start Docker Desktop)" >&2
    return 1
  fi
  if [ "${RELATIVITY_SKIP_PACKAGE_INSTALL:-0}" = 1 ]; then
    echo "Skipping auto-install (RELATIVITY_SKIP_PACKAGE_INSTALL=1)." >&2
    return 1
  fi
  if ! detect_package_manager; then
    echo "Unsupported Linux distribution — install Docker manually: https://docs.docker.com/get-docker/" >&2
    return 1
  fi

  missing=""
  [ "$have_docker" = yes ] || missing="$missing $DOCKER_PKG"
  [ "$have_compose" = yes ] || missing="$missing $COMPOSE_PKG"
  command_exists curl || missing="$missing $CURL_PKG"
  echo "Installing missing packages:$missing (may prompt for sudo)"

  prepare_sudo || return 1
  set -- $missing
  case "$PKG_MANAGER" in
    apt)
      as_root apt-get update || return 1
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" || return 1
      ;;
    dnf)
      as_root dnf install -y "$@" || return 1
      ;;
    pacman)
      as_root pacman -S --noconfirm --needed "$@" || return 1
      ;;
  esac

  # A fresh install needs the daemon running; group membership takes effect at
  # the user's next login, so say so explicitly.
  if command_exists systemctl; then
    as_root systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  if [ "$(id -u)" -ne 0 ] && ! id -nG "$(id -un)" 2>/dev/null | grep -qw docker; then
    if command_exists usermod; then
      as_root usermod -aG docker "$(id -un)" 2>/dev/null || true
      echo "NOTE: added $(id -un) to the docker group — log out and back in for it to take effect."
    fi
  fi
}

if ! check_requirements; then
  step_info "Required packages missing:$(missing_packages)"
  if ! install_packages; then
    docker_required
  fi
  check_requirements || docker_required
else
  step_ok "Required packages already installed — skipping package installation."
fi

verify_docker_daemon

# --- files: checkout when present, otherwise download ----------------------

if [ -n "$LAUNCHER" ]; then
  step_ok "Using the checkout at $ROOT"
else
  printf '  %s↓%s Downloading Relativity to %s\n' "$c_accent" "$c_reset" "$INSTALL_DIR"
  mkdir -p "$INSTALL_DIR/bin"
  mkdir -p "$INSTALL_DIR/services/data"
  download "$BASE/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml" "docker-compose.yml"
  download "$BASE/bin/relativity" "$INSTALL_DIR/bin/relativity" "bin/relativity"
  chmod +x "$INSTALL_DIR/bin/relativity"
  LAUNCHER=$INSTALL_DIR/bin/relativity
fi

# --- the `relativity` command ---------------------------------------------

link=$HOME/.local/bin/relativity
mkdir -p "$HOME/.local/bin"
if [ -L "$link" ] && [ "$(readlink "$link")" = "$LAUNCHER" ]; then
  step_ok "relativity command is already installed."
elif [ -L "$link" ] || [ ! -e "$link" ]; then
  rm -f "$link"
  ln -s "$LAUNCHER" "$link"
  step_ok "Linked relativity command into ~/.local/bin."
else
  # Never clobber a real file somebody put there.
  printf '  %s✗%s Refusing to overwrite %s — move it aside and re-run.\n' "$c_err" "$c_reset" "$link" >&2
  exit 1
fi
chmod +x "$LAUNCHER"

case ":$PATH:" in
  *":$HOME/.local/bin:"*)
    step_ok "~/.local/bin is already on PATH."
    ;;
  *)
    # Idempotent: only append the line if no shell rc already has it.
    found_path_line=no
    for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
      [ -f "$rc" ] || continue
      if grep -qF 'export PATH="$HOME/.local/bin:$PATH"' "$rc"; then
        found_path_line=yes
        step_ok "PATH already configured in $rc."
        break
      fi
    done
    if [ "$found_path_line" = no ]; then
      for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
        [ -f "$rc" ] || continue
        printf '\n# relativity CLI\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$rc"
        step_ok "Added ~/.local/bin to your PATH in $rc — restart your terminal (or: . $rc)"
        found_path_line=yes
        break
      done
    fi
    if [ "$found_path_line" = no ]; then
      printf 'export PATH="$HOME/.local/bin:$PATH"\n' >"$HOME/.profile"
      step_ok "Created ~/.profile with ~/.local/bin on PATH — restart your terminal"
    fi
    ;;
esac

if [ "$(uname -s)" = Linux ] && ! command_exists xdg-open; then
  printf '  %s·%s xdg-open not found — open http://127.0.0.1:7649 manually when Relativity starts.\n' "$c_dim" "$c_reset"
fi

# --- shell completion (TAB after `relativity ` lists our subcommands) --------
completion_block() { # shell name
  printf '# relativity completion (%s)\n' "$1"
  printf '[ -f "%s" ] && . "%s"\n' "$COMPLETION_FILE" "$COMPLETION_FILE"
}
COMPLETION_FILE=$INSTALL_DIR/completion.sh
if [ -n "$LAUNCHER" ] && [ -x "$LAUNCHER" ]; then
  mkdir -p "$INSTALL_DIR"
  {
    printf '# Generated by the Relativity installer — sourced by your shell rc.\n'
    printf '# `relativity completion bash|zsh` prints this inline; keep the file.\n'
    "$LAUNCHER" completion bash
    printf '\n'
    "$LAUNCHER" completion zsh
  } >"$COMPLETION_FILE"
  case "$SHELL" in
    */zsh) rc_target=$HOME/.zshrc ;;
    */bash | *) rc_target=$HOME/.bashrc ;;
  esac
  [ -f "$rc_target" ] || : >"$rc_target"
  if ! grep -qF "# relativity completion" "$rc_target"; then
    printf '\n' >>"$rc_target"
    completion_block "$(basename "${SHELL:-sh}")" >>"$rc_target"
    step_ok "TAB completion enabled in $rc_target (restart your terminal to use it)"
  fi
fi

# --- the payoff block -------------------------------------------------------
printf '\n%s%s Done%s\n' "$c_accent" "────────────────────────────────────────────────────────────" "$c_reset"
printf '  %sOpen a NEW terminal and type:%s  %srelativity%s\n\n' "$c_bold" "$c_reset" "$c_bold" "$c_reset"
printf '    %srelativity%s          opens your browser at http://127.0.0.1:7649\n' "$c_bold" "$c_reset"
printf '    %srelativity stop%s      stops the stack (and any local dev server)\n' "$c_bold" "$c_reset"
printf '    %srelativity status%s    is it up? (+ uptime, cpu, memory)\n' "$c_bold" "$c_reset"
printf '    %srelativity doctor%s    diagnose docker / image / port problems\n' "$c_bold" "$c_reset"
printf '    %srelativity help%s      all commands\n\n' "$c_bold" "$c_reset"
printf '  %sFirst run downloads the Docker images — a few minutes.%s\n' "$c_dim" "$c_reset"
