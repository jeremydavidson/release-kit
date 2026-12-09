# release-kit zsh RPROMPT helper
# - [need-rel] / [need-rel+N] when a deploy is needed (commits after build-info stamp)
# - [in-sync...] when HEAD is the last build-info commit (even with post-tag history)
# - Falls back to commits-since-tag when build-info is not configured
#
# Emits literal %F{...}%f sequences (print -rn, not -P) so zsh prompt_subst
# colors them with correct visible width (flush right).
#
# Detection: walks upward from cwd for releasekit.config.json /
# release-kit.config.json / release.config.* (same as the CLI). Status is
# delegated to `release-kit status` so the prompt and CLI share one definition
# of "needs deploy".
#
# Usage in ~/.zshrc (see docs/zshrc-snippet.zsh):
#
#   release_kit_prompt() {
#     ...
#     _release_kit_do_release_prompt
#   }
#   RPROMPT='$(release_kit_prompt)'

_release_kit_config_markers() {
  local dir=$1
  [[ -f "$dir/releasekit.config.json" \
     || -f "$dir/release-kit.config.json" \
     || -f "$dir/release.config.json" \
     || -f "$dir/release.config.ts" \
     || -f "$dir/release.config.mts" \
     || -f "$dir/release.config.js" \
     || -f "$dir/release.config.mjs" \
     || -f "$dir/release.config.cjs" \
     || -f "$dir/scripts/sync-version.ts" \
     || -f "$dir/scripts/release.ts" ]]
}

# Walk parents from start (default: $PWD) looking for a release-kit config dir.
# Prints the directory path on success.
_release_kit_find_config_dir() {
  local d=${1:-$PWD}
  while [[ -n "$d" && "$d" != "/" ]]; do
    if _release_kit_config_markers "$d"; then
      print -rn -- "$d"
      return 0
    fi
    d=${d:h}
  done
  return 1
}

_release_kit_cli() {
  if command -v release-kit >/dev/null 2>&1; then
    print -rn -- release-kit
    return 0
  fi
  if command -v releasekit >/dev/null 2>&1; then
    print -rn -- releasekit
    return 0
  fi
  return 1
}

_release_kit_do_release_prompt() {
  local start=${1:-$PWD}
  local line cli

  _release_kit_find_config_dir "$start" >/dev/null || return

  # Prefer the installed CLI so status semantics stay in one place.
  cli=$(_release_kit_cli) || return

  line=$("$cli" status --cwd "$start" 2>/dev/null) || return
  [[ -n "$line" && "$line" != "no-release" ]] || return

  case $line in
    in-sync)
      print -rn -- "%F{108}[in-sync...]%f"
      ;;
    in-sync↑*)
      print -rn -- "%F{108}[${line}]%f"
      ;;
    need-rel*)
      print -rn -- "%F{214}[${line}]%f"
      ;;
    *)
      return
      ;;
  esac
}

# Back-compat aliases for existing release prompt snippets
_releasekit_do_release_prompt() {
  _release_kit_do_release_prompt "$@"
}
_release-kit_do_release_prompt() {
  _release_kit_do_release_prompt "$@"
}
_sprig_do_release_prompt() {
  _release_kit_do_release_prompt "$@"
}
