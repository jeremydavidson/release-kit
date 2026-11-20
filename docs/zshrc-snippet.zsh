# releasekit zsh RPROMPT snippet — paste into ~/.zshrc (do not replace the whole file).
# Place AFTER oh-my-zsh (or any theme that sets RPROMPT) so it is not overwritten.
# Prefers a repo-local copy of the prompt helper, then the globally linked package.
#
# Pass $PWD (default) into the helper so multi-project configs resolve the
# project you are in — do not pass the config directory as the start path.

setopt prompt_subst

releasekit_prompt() {
  local d config_dir candidate npm_root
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
  for candidate in \
    "$config_dir/shell/release-prompt.zsh" \
    "$config_dir/scripts/release-prompt.zsh" \
    "$config_dir/release-prompt.zsh" \
    "${npm_root}/@jeremydavidson/releasekit/shell/release-prompt.zsh"
  do
    [[ -f "$candidate" ]] || continue
    source "$candidate"
    # Use $PWD so multi-project configs pick the child repo (or aggregate at root).
    _releasekit_do_release_prompt
    return
  done
}

# Replace RPROMPT, or append if you already use the right prompt for something else:
RPROMPT='$(releasekit_prompt)'
# Or: RPROMPT="${RPROMPT:+$RPROMPT }"'$(releasekit_prompt)'
