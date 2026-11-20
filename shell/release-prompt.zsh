# releasekit zsh RPROMPT helper (generalized from sprig-sales-ce).
# - [need-rel+N] / [need-rel+N↑M] when commits exist since the last release
# - [in-sync...] when HEAD is at the last release tag
#
# Emits literal %F{...}%f sequences (print -rn, not -P) so zsh prompt_subst
# colors them with correct visible width (flush right).
#
# Detection: walks upward from cwd for releasekit.config.json / release.config.*
# (same as the CLI) OR legacy scripts/sync-version.ts / scripts/release.ts.
# Multi-project configs (projects[].cwd / stacks[].cwd): status uses each
# project's git root. Inside one project → that repo only; at the config root
# (or outside any single project) → aggregate all project repos so a parent
# workspace prompt shows need-rel when any child needs a release.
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

# Extract relative project/stack cwd values from a releasekit config directory.
# Prints one relative path per line (may be empty for single-project configs).
_releasekit_project_cwds() {
  local config_dir=$1
  local f line
  for f in \
    releasekit.config.json \
    release.config.json \
    release.config.ts \
    release.config.mts \
    release.config.js \
    release.config.mjs \
    release.config.cjs
  do
    [[ -f "$config_dir/$f" ]] || continue
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ "$line" =~ (\"cwd\"|cwd)[[:space:]]*:[[:space:]]*[\"\']([^\"\']+)[\"\'] ]]; then
        print -r -- "$match[2]"
      fi
    done < "$config_dir/$f"
    return 0
  done
  return 1
}

# Resolve git roots to report on for a config + location.
# - Multi-project + cwd inside one project → that project's git root
# - Multi-project + at/above config (not inside one project) → all project roots
# - Single-project → git root of the config directory
_releasekit_status_git_roots() {
  local config_dir=$1
  local start=$2
  local -a cwds=()
  local -a roots=()
  local cwd abs git_root matched

  while IFS= read -r cwd; do
    [[ -n "$cwd" && "$cwd" != "." ]] || continue
    cwds+=("$cwd")
  done < <(_releasekit_project_cwds "$config_dir")

  if (( ${#cwds} > 0 )); then
    matched=
    for cwd in $cwds; do
      abs="$config_dir/$cwd"
      if [[ "$start" == "$abs" || "$start" == "$abs"/* ]]; then
        git_root=$(git -C "$abs" rev-parse --show-toplevel 2>/dev/null) || continue
        roots+=("$git_root")
        matched=1
        break
      fi
    done
    if [[ -z "$matched" ]]; then
      for cwd in $cwds; do
        abs="$config_dir/$cwd"
        git_root=$(git -C "$abs" rev-parse --show-toplevel 2>/dev/null) || continue
        roots+=("$git_root")
      done
    fi
  else
    git_root=$(git -C "$config_dir" rev-parse --show-toplevel 2>/dev/null) || return 1
    roots+=("$git_root")
  fi

  # De-dupe while preserving order
  local -A seen=()
  local r
  for r in $roots; do
    [[ -n "$seen[$r]" ]] && continue
    seen[$r]=1
    print -r -- "$r"
  done
}

# Last release ref for a git root (tag preferred, then chore commits).
_releasekit_last_release_ref() {
  local git_root=$1
  local last
  last=$(git -C "$git_root" describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null)
  if [[ -z "$last" ]]; then
    last=$(git -C "$git_root" log -1 --format=%H --grep='^chore: release ' 2>/dev/null)
  fi
  if [[ -z "$last" ]]; then
    last=$(git -C "$git_root" log -1 --format=%H --grep='^chore: released ' 2>/dev/null)
  fi
  [[ -n "$last" ]] || return 1
  print -rn -- "$last"
}

_releasekit_do_release_prompt() {
  local start=${1:-$PWD}
  local config_dir git_root last count unpushed
  local total=0 total_unpushed=0 saw_ref=0 needs=0

  config_dir=$(_releasekit_find_config_dir "$start") || return

  while IFS= read -r git_root; do
    [[ -n "$git_root" ]] || continue
    last=$(_releasekit_last_release_ref "$git_root") || continue
    saw_ref=1
    count=$(git -C "$git_root" rev-list --count "${last}..HEAD" 2>/dev/null)
    [[ -n "$count" ]] || count=0
    if [[ "$count" -eq 0 ]]; then
      continue
    fi
    needs=1
    total=$(( total + count ))
    unpushed=$(git -C "$git_root" rev-list --count '@{u}..HEAD' 2>/dev/null)
    if [[ -n "$unpushed" && "$unpushed" -gt 0 ]]; then
      total_unpushed=$(( total_unpushed + unpushed ))
    fi
  done < <(_releasekit_status_git_roots "$config_dir" "$start")

  (( saw_ref )) || return

  if (( needs == 0 )); then
    print -rn -- "%F{108}[in-sync...]%f"
    return
  fi

  if (( total_unpushed > 0 )); then
    print -rn -- "%F{214}[need-rel+${total}↑${total_unpushed}]%f"
  else
    print -rn -- "%F{214}[need-rel+${total}]%f"
  fi
}

# Back-compat alias for existing Sprig zshrc snippets
_sprig_do_release_prompt() {
  _releasekit_do_release_prompt "$@"
}
