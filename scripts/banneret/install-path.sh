# Banneret Hub: asks once before adding the bin folder to PATH. No startup file changes without a
# yes, the folder goes last, and without a terminal only the command is printed.
banneret_can_ask() {
  [ -z "${CI:-}" ] && [ -t 2 ] && [ "${TERM:-}" != dumb ] || return 1
  (: </dev/tty) 2>/dev/null || return 1
  # A background job that reads the terminal is stopped by the shell, so only the foreground asks.
  set -- $(ps -o tpgid=,pgid= -p $$ 2>/dev/null || true)
  [ "$#" -eq 2 ] && [ "$1" = "$2" ]
}
# The line typed within 30 s, or nothing: an agent can run this in a terminal nobody answers.
# `read` has no portable timeout, so `head` reads while a second job ends it. Background jobs
# ignore Ctrl-C, so the trap ends them. Runs in a subshell, which keeps the trap to itself.
banneret_read_answer() {
  head -n 1 </dev/tty &
  reader=$!
  (sleep 30 && kill "$reader") >/dev/null 2>&1 &
  timer=$!
  trap 'kill "$reader" "$timer" 2>/dev/null; exit 130' HUP INT TERM
  wait "$reader" 2>/dev/null || :
  kill "$timer" 2>/dev/null || :
}
banneret_offer_path() {
  shell_name="${SHELL:-}"
  shell_name="${shell_name##*/}"
  profile=
  profile_line=
  if [ -n "$path_rest" ]; then
    profile_line="export PATH=\"\$PATH:${path_prefix}${path_rest}\""
    case "$shell_name" in
      zsh)
        folder="$(read_from "${ZDOTDIR:-}" "$HOME")"
        [ -z "$folder" ] || profile="${folder}/.zshrc" ;;
      bash)
        if [ "$platform" = darwin ]; then profile="$HOME/.bash_profile"; else profile="$HOME/.bashrc"; fi ;;
      fish)
        folder="$(read_from "${XDG_CONFIG_HOME:-}" "$HOME/.config")"
        [ -z "$folder" ] || profile="${folder}/fish/config.fish"
        profile_line="fish_add_path --append --path ${path_prefix}${path_rest}" ;;
    esac
  fi
  # bash at login reads only ~/.profile here, and that never loads ~/.bashrc.
  if [ "$profile" = "$HOME/.bashrc" ] && [ ! -e "$HOME/.bash_profile" ] &&
    [ ! -e "$HOME/.bash_login" ] && [ -f "$HOME/.profile" ] &&
    ! grep -qF .bashrc "$HOME/.profile" 2>/dev/null; then
    profile="$HOME/.profile"
  fi
  if [ -z "$profile" ]; then
    printf '  Add %s to your PATH, then run %sbanneret%s.\n\n' "$bin_dir" "$bold" "$reset"
    return 0
  fi
  case "$profile" in
    "$HOME"/*) shown="~${profile#"$HOME"}" ;;
    *) shown="$profile" ;;
  esac
  if [ -f "$profile" ] && grep -qxF -- "$profile_line" "$profile" 2>/dev/null; then
    printf '  %s already adds %s to PATH. Open a new terminal and run %sbanneret%s.\n\n' "$shown" "$bin_dir" "$bold" "$reset"
    return 0
  fi
  if banneret_can_ask; then
    # bash reads only the first of these at login, so a new ~/.bash_profile would hide the one
    # in use today. The new file loads it first.
    hidden=
    if [ "$shell_name" = bash ] && [ "$platform" = darwin ] && [ ! -e "$profile" ]; then
      if [ -e "$HOME/.bash_login" ]; then hidden=.bash_login
      elif [ -e "$HOME/.profile" ]; then hidden=.profile
      fi
    fi
    if [ -n "$hidden" ]; then
      change="This creates ${shown}, which loads your ~/${hidden} and then adds the folder."
    else
      change="This appends one line to ${shown}."
    fi
    # The command then does not ask again at its first run.
    : >"${t3_home}/runtime/path-offer-asked" 2>/dev/null || :
    printf '  %s is not on your PATH. Add it? %s [y/N] ' "$bin_dir" "$change" >&2
    answer="$(banneret_read_answer)" || answer=
    case "$answer" in
      [Yy] | [Yy][Ee][Ss])
        if mkdir -p "$(dirname -- "$profile")" && {
          printf '\n# Added by Banneret Hub\n'
          [ -z "$hidden" ] || printf '[ -r ~/%s ] && . ~/%s\n' "$hidden" "$hidden"
          printf '%s\n' "$profile_line"
        } >>"$profile"; then
          printf '\n  Added %s to PATH in %s. Open a new terminal and run %sbanneret%s.\n\n' "$bin_dir" "$shown" "$bold" "$reset"
          return 0
        fi
        printf '  Could not write %s.\n' "$shown" >&2 ;;
    esac
  fi
  add_command="printf '\\n%s\\n' '${profile_line}' >> ${shown}"
  [ "$shell_name" != fish ] || add_command="mkdir -p ${shown%/*} && ${add_command}"
  printf '\n  %s is not on your PATH yet. Add it with:\n\n    %s\n\n  Then open a new terminal and run %sbanneret%s.\n\n' "$bin_dir" "$add_command" "$bold" "$reset"
}
