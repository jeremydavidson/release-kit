# releasekit zsh RPROMPT snippet — paste into ~/.zshrc (do not replace the whole file).
# Prefers a repo-local copy of the prompt helper, then the globally linked package.

releasekit_prompt() {
  root=$(git rev-parse --show-toplevel 2>/dev/null) || return
  local npm_root
  npm_root=$(npm root -g 2>/dev/null)
  for candidate in \
    "$root/scripts/release-prompt.zsh" \
    "$root/release-prompt.zsh" \
    "${npm_root}/@jeremydavidson/releasekit/shell/release-prompt.zsh"
  do
    [[ -f "$candidate" ]] || continue
    source "$candidate"
    _releasekit_do_release_prompt "$root"
    return
  done
}

# Optional: keep any existing RPROMPT content and append.
# RPROMPT='$(releasekit_prompt)'
# Or: RPROMPT="${RPROMPT:+$RPROMPT }"'$(releasekit_prompt)'
