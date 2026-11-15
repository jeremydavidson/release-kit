# releasekit zsh RPROMPT helper (generalized from sprig-sales-ce).
# - [need-rel+N] / [need-rel+N↑M] when commits exist since the last release
# - [in-sync...] when HEAD is at the last release tag
#
# Emits literal %F{...}%f sequences (print -rn, not -P) so zsh prompt_subst
# colors them with correct visible width (flush right).
#
# Detection: walks upward from cwd for releasekit.config.json / release.config.*
# (same as the CLI) OR legacy scripts/sync-version.ts / scripts/release.ts.
# Does not require a package dep. Git status uses the enclosing repo root.
#
# Usage in ~/.zshrc (see docs/zshrc-snippet.zsh):
#
#   releasekit_prompt() {
#     ...
#     _releasekit_do_release_prompt
#   }
#   RPROMPT='$(releasekit_prompt)'

_releasekit_config_markers() {
  local dir=$1
  [[ -f "$dir/releasekit.config.json" \
     || -f "$dir/release.config.json" \
     || -f "$dir/release.config.ts" \
     || -f "$dir/release.config.mts" \
     || -f "$dir/release.config.js" \
     || -f "$dir/release.config.mjs" \
     || -f "$dir/release.config.cjs" \
     || -f "$dir/scripts/sync-version.ts" \
     || -f "$dir/scripts/release.ts" ]]
}

# Walk parents from start (default: $PWD) looking for a releasekit config dir.
# Prints the directory path on success.
_releasekit_find_config_dir() {
  local d=${1:-$PWD}
  while [[ -n "$d" && "$d" != "/" ]]; do
    if _releasekit_config_markers "$d"; then
      print -rn -- "$d"
      return 0
    fi
    d=${d:h}
  done
  return 1
}

_releasekit_repo_uses_release() {
  local root=$1
  _releasekit_config_markers "$root" && return 0
  return 1
}

_releasekit_do_release_prompt() {
  local start=${1:-$PWD}
  local config_dir git_root last count unpushed

  config_dir=$(_releasekit_find_config_dir "$start") || return
  git_root=$(git -C "$config_dir" rev-parse --show-toplevel 2>/dev/null) || return

  last=$(git -C "$git_root" describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null)
  if [[ -z "$last" ]]; then
    last=$(git -C "$git_root" log -1 --format=%H --grep='^chore: release ' 2>/dev/null)
  fi
  if [[ -z "$last" ]]; then
    last=$(git -C "$git_root" log -1 --format=%H --grep='^chore: released ' 2>/dev/null)
  fi
  if [[ -z "$last" ]]; then
    return
  fi

  count=$(git -C "$git_root" rev-list --count "${last}..HEAD" 2>/dev/null)
  if [[ -z "$count" || "$count" -eq 0 ]]; then
    print -rn -- "%F{108}[in-sync...]%f"
    return
  fi

  unpushed=$(git -C "$git_root" rev-list --count '@{u}..HEAD' 2>/dev/null)
  if [[ -n "$unpushed" && "$unpushed" -gt 0 ]]; then
    print -rn -- "%F{214}[need-rel+${count}↑${unpushed}]%f"
  else
    print -rn -- "%F{214}[need-rel+${count}]%f"
  fi
}

# Back-compat alias for existing Sprig zshrc snippets
_sprig_do_release_prompt() {
  _releasekit_do_release_prompt "$@"
}
