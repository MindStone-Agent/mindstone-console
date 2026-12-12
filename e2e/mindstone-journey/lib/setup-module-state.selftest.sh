#!/usr/bin/env bash
# Self-test of lib/setup-module-state.sh with a stubbed `stack_compose` (no Docker): the exact exec the stack-mode read makes,
# and what each exit status means. A real stack confirms the read in the gate.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${HERE}/setup-module-state.sh"
CALLS="$(mktemp)"; trap 'rm -f "${CALLS}"' EXIT
failed=0
# The stub: records its arguments; `test -d` answers DIR_RC, `test -f` answers FILE_RC.
stack_compose() {
  echo "$*" >>"${CALLS}"
  case "$*" in
    "exec -T gateway test -d packages/mindstone-core/dist/routing") return "${DIR_RC}" ;;
    "exec -T gateway test -f packages/mindstone-core/dist/routing/setup-incomplete.js") return "${FILE_RC}" ;;
    *) return 99 ;;
  esac
}
expect() { # expect <label> <DIR_RC> <FILE_RC> <want>
  local label="$1" got
  : >"${CALLS}"
  got="$(DIR_RC="$2" FILE_RC="$3" setup_module_state_stack)"
  if [[ "${got}" == "$4" ]]; then echo "ok: ${label} -> ${got}"; else echo "FAIL: ${label}: got '${got}', wanted '$4' (calls: $(tr '\n' ';' <"${CALLS}"))"; failed=1; fi
}
expect "module in the container's dist" 0 0 present
expect "built core there, no module (an older gateway)" 0 1 absent
expect "no built core dir (cannot read)" 1 0 unreadable
expect "exec failed on the directory check (no container)" 125 0 unreadable
expect "exec failed on the file check (a docker error, not 'absent')" 0 125 unreadable
expect "exec failed on the file check (command not found)" 0 127 unreadable
# The exact invocations, once each, in order.
: >"${CALLS}"; DIR_RC=0 FILE_RC=0 setup_module_state_stack >/dev/null
want=$'exec -T gateway test -d packages/mindstone-core/dist/routing\nexec -T gateway test -f packages/mindstone-core/dist/routing/setup-incomplete.js'
if [[ "$(cat "${CALLS}")" == "${want}" ]]; then echo "ok: the two exec calls, exactly"; else echo "FAIL: calls were: $(cat "${CALLS}")"; failed=1; fi
# Source mode: a host checkout.
T="$(mktemp -d)"
[[ "$(setup_module_state_host "${T}")" == unreadable ]] && echo "ok: host: no checkout -> unreadable" || { echo "FAIL: host unreadable"; failed=1; }
mkdir -p "${T}/packages/mindstone-core/src/routing"
[[ "$(setup_module_state_host "${T}")" == absent ]] && echo "ok: host: sources without the module -> absent" || { echo "FAIL: host absent"; failed=1; }
touch "${T}/packages/mindstone-core/src/routing/setup-incomplete.ts"
[[ "$(setup_module_state_host "${T}")" == present ]] && echo "ok: host: the source module -> present" || { echo "FAIL: host present"; failed=1; }
rm -rf "${T}"
if [[ "${failed}" != 0 ]]; then echo "setup-module-state self-test FAILED"; exit 1; fi
echo "setup-module-state self-test passed"
