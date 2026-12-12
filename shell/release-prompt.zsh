# Backward-compatible shim. New installations should use:
#   release-kit prompt install
_release_kit_do_release_prompt() {
  release-kit prompt --format zsh 2>/dev/null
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
