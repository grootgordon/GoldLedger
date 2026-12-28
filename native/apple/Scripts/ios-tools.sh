# Xcode can include local paths, account names and device IDs in diagnostics.
# Only fixed stage labels may reach CI. Diagnose errors privately in Xcode.
run_ios_step() {
  local stage="$1"
  shift
  if ! "$@" >/dev/null 2>&1; then
    printf 'iOS 验收未通过 · %s。请在隔离的本地工程复现。\n' "$stage" >&2
    return 1
  fi
}
