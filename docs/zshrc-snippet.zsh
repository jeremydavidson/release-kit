# releasekit zsh RPROMPT snippet — paste into ~/.zshrc (do not replace the whole file).
# Place AFTER oh-my-zsh (or any theme that sets RPROMPT) so it is not overwritten.
# Prefers the installed package helper, then an optional repo-local shell/ copy.
# Do not vendor an outdated scripts/release-prompt.zsh — the package API takes no
# git-root argument (it resolves from $PWD / releasekit.config.json).
#
# Pass $PWD (default) into the helper so multi-project configs resolve the
# project you are in — do not pass the config directory as the start path.

setopt prompt_subst

releasekit_prompt() {
  local d config_dir candidate npm_root releasekit_bin releasekit_root
  config_dir=
  d=$PWD
  while [[ -n "$d" && "$d" != "/" ]]; do
    if [[ -f "$d/releasekit.config.json" \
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
  releasekit_bin=$(command -v releasekit 2>/dev/null)
  releasekit_root=
  if [[ -n "$releasekit_bin" ]]; then
    releasekit_root=${releasekit_bin:A:h:h}
  fi
  for candidate in \
    "${npm_root}/@crossingcontour/releasekit/shell/release-prompt.zsh" \
    "$releasekit_root/shell/release-prompt.zsh" \
    "$config_dir/shell/release-prompt.zsh"
  do
    [[ -n "$candidate" && -f "$candidate" ]] || continue
    source "$candidate"
    # Use $PWD so multi-project configs pick the child repo (or aggregate at root).
    _releasekit_do_release_prompt
    return
  done
}

# Replace RPROMPT, or append if you already use the right prompt for something else:
RPROMPT='$(releasekit_prompt)'
# Or: RPROMPT="${RPROMPT:+$RPROMPT }"'$(releasekit_prompt)'
