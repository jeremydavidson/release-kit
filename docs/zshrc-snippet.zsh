# release-kit zsh RPROMPT snippet — paste into ~/.zshrc (do not replace the whole file).
# Place AFTER oh-my-zsh (or any theme that sets RPROMPT) so it is not overwritten.
# Prefers the installed package helper, then an optional repo-local shell/ copy.
# Do not vendor an outdated scripts/release-prompt.zsh — the package API takes no
# git-root argument (it resolves from $PWD / release-kit.config.json).
#
# Pass $PWD (default) into the helper so multi-project configs resolve the
# project you are in — do not pass the config directory as the start path.
#
# Optional back-compat if wrappers still call `releasekit`:
#   alias releasekit=release-kit
# (prefer the package bin alias from `npm link` / global install instead)

setopt prompt_subst

release_kit_prompt() {
  local d config_dir candidate npm_root rk_bin rk_root
  config_dir=
  d=$PWD
  while [[ -n "$d" && "$d" != "/" ]]; do
    if [[ -f "$d/release-kit.config.json" \
       || -f "$d/releasekit.config.json" \
       || -f "$d/release.config.json" \
       || -f "$d/release.config.ts" \
       || -f "$d/release.config.mts" \
       || -f "$d/release.config.js" \
       || -f "$d/release.config.mjs" \
       || -f "$d/release.config.cjs" \
       || -f "$d/scripts/sync-version.ts" \
       || -f "$d/scripts/release.ts" ]]; then
      config_dir=$d
      break
    fi
    d=${d:h}
  done
  [[ -n "$config_dir" ]] || return

  npm_root=$(npm root -g 2>/dev/null)
  rk_bin=$(command -v release-kit 2>/dev/null)
  [[ -n "$rk_bin" ]] || rk_bin=$(command -v releasekit 2>/dev/null)
  rk_root=
  if [[ -n "$rk_bin" ]]; then
    rk_root=${rk_bin:A:h:h}
  fi
  for candidate in \
    "${npm_root}/@crossingcontour/release-kit/shell/release-prompt.zsh" \
    "$rk_root/shell/release-prompt.zsh" \
    "$config_dir/shell/release-prompt.zsh"
  do
    [[ -n "$candidate" && -f "$candidate" ]] || continue
    source "$candidate"
    # Use $PWD so multi-project configs pick the child repo (or aggregate at root).
    _release_kit_do_release_prompt
    return
  done
}

# Back-compat names from pre-rename snippets
releasekit_prompt() { release_kit_prompt "$@" }
release-kit_prompt() { release_kit_prompt "$@" }

# Replace RPROMPT, or append if you already use the right prompt for something else:
RPROMPT='$(release_kit_prompt)'
# Or: RPROMPT="${RPROMPT:+$RPROMPT }"'$(release_kit_prompt)'
