#!/usr/bin/env bash
# Whether the gateway under test has MindStone-Agent #569's setup-incomplete module (S2 consults this only for a doctor that
# says `Result: ok`; see lib/doctor-before-setup.js). Prints present, absent or unreadable.
#
# Stack mode has no host checkout: the journey installs from GitHub (`install-stack.sh --ref <sha>`), so the answer is read
# from the RUNNING gateway container, in its working directory (the MindStone-Agent root, where `./scripts/mindstone` runs):
#   docker compose exec -T gateway test -d packages/mindstone-core/dist/routing                      (readable: the built core is there)
#   docker compose exec -T gateway test -f packages/mindstone-core/dist/routing/setup-incomplete.js  (the module)
# through `stack_compose`, the invocation the rest of stack.sh uses. A failed exec (no container, docker error) is unreadable,
# never absent: absent is only a directory that is there without the file in it.
SETUP_MODULE_DIST_DIR="packages/mindstone-core/dist/routing"
SETUP_MODULE_DIST_FILE="packages/mindstone-core/dist/routing/setup-incomplete.js"

setup_module_state_stack() {
  stack_compose exec -T gateway test -d "${SETUP_MODULE_DIST_DIR}" >/dev/null 2>&1 || { echo unreadable; return 0; }
  local rc=0
  stack_compose exec -T gateway test -f "${SETUP_MODULE_DIST_FILE}" >/dev/null 2>&1 || rc=$?
  case "${rc}" in
    0) echo present ;;
    1) echo absent ;;
    *) echo unreadable ;;
  esac
}

# Source mode: a host checkout, read from its sources (or its built file).
setup_module_state_host() { # setup_module_state_host <MindStone-Agent checkout>
  local root="$1"
  [[ -d "${root}/packages/mindstone-core/src" ]] || { echo unreadable; return 0; }
  if [[ -f "${root}/packages/mindstone-core/src/routing/setup-incomplete.ts" || -f "${root}/${SETUP_MODULE_DIST_FILE}" ]]; then echo present; else echo absent; fi
}
