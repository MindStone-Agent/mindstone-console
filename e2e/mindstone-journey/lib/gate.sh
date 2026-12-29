# The gate's step lists and the wiring of its flag-gated steps, sourced by run-journey.sh and
# exercised by lib/enterprise.selftest.mjs (J11), lib/persona-builder.selftest.mjs (J10) and
# lib/settings-parity.selftest.mjs (J12), so a change here that lets any of them leak into, or out of, a
# verdict fails a self-test, and X5 with it.
#
# Five steps always run and always have their row, but are in the gate only with their flag, and never
# in the DEMO SUBSET:
# - J10, the persona builder in the Console (MindStone-Agent #125): UAT_EXPECT_PERSONA_BUILDER=1;
# - J11, an enterprise Azure OpenAI endpoint (MindStone-Agent #126): UAT_EXPECT_ENTERPRISE=1;
# - J12, settings parity: every setup choice changed from Settings (MindStone-Agent #140): UAT_EXPECT_SETTINGS_PARITY=1;
# - J14, the usage and cost report (MindStone-Agent #323): UAT_EXPECT_USAGE=1;
# - J15, shell tools: the Admin turns them on in Settings and the agent runs a command: UAT_EXPECT_SHELL_TOOLS=1.
# The user journeys (J0; J16, Users; and J17 to J25 behind their own flags) are wired at the end of this file, and
# self-tested by lib/user-journey.selftest.mjs.
# Where one isn't counted, nothing of it counts: not its row, not Playwright's exit code when only
# uncounted steps failed (on their own errors: lib/gate-rows.mjs), not a stall in it.

# Every row the gate needs without any of the flags, each exactly once and each PASS.
GATE_BASE_STEPS="S0 S1 S2 S3 S5 C0 C1 C2 C3 C4 J1 J2 J3 J4 J5 J6 J7 J8 J9 J13 X1 X2 X3 X4 X5"
# Rows that are always known (never "unknown row"), whether or not the gate counts them.
GATE_OPTIONAL_STEPS="J10 J11 J12 J14 J15"
# The DEMO SUBSET leaves J10, J11, J12, J14 and J15 out, always.
GATE_DEMO_UNCOUNTED="J10 J11 J12 J14 J15"

# gate_required_steps <expect_enterprise 0|1> [<expect_persona_builder 0|1>] [<expect_settings_parity 0|1>]
# [<expect_usage 0|1>] [<expect_shell_tools 0|1>]:
# the gate's required rows.
gate_required_steps() {
  printf '%s' "${GATE_BASE_STEPS}"
  [[ "${2:-0}" == 1 ]] && printf ' J10'
  [[ "$1" == 1 ]] && printf ' J11'
  [[ "${3:-0}" == 1 ]] && printf ' J12'
  [[ "${4:-0}" == 1 ]] && printf ' J14'
  [[ "${5:-0}" == 1 ]] && printf ' J15'
  return 0
}

# gate_demo_steps: the demo subset, everything but the features still being built (J7 Skill Builder, J8
# persona drafting). J9 (memory recall across chats) and J13 (MindStone navigation, console #53) are on the
# demo path, so they stay in. Never J10, J11, J12, J14 or J15.
gate_demo_steps() {
  printf '%s' "${GATE_BASE_STEPS/ J7 J8/}"
}

# gate_uncounted <expect_enterprise 0|1> [<expect_persona_builder 0|1>] [<expect_settings_parity 0|1>]
# [<expect_usage 0|1>] [<expect_shell_tools 0|1>]: the steps the gate leaves out (J10, J11, J12, J14 and J15,
# each without its flag).
gate_uncounted() {
  local out=()
  [[ "${2:-0}" == 1 ]] || out+=(J10)
  [[ "$1" == 1 ]] || out+=(J11)
  [[ "${3:-0}" == 1 ]] || out+=(J12)
  [[ "${4:-0}" == 1 ]] || out+=(J14)
  [[ "${5:-0}" == 1 ]] || out+=(J15)
  printf '%s' "${out[*]:-}"
}

# pw_explained_by <playwright exit> <results.json> <log> [step ...]: 0 when Playwright's non-zero exit is
# explained by failures of those steps only, on their own errors. Exit 0 needs no excuse and is not
# "explained"; with no steps, nothing is explained.
pw_explained_by() {
  local rc="$1" report="$2" log="$3"
  shift 3
  [[ $# -gt 0 && "${rc}" == 1 ]] || return 1
  node "$(dirname "${BASH_SOURCE[0]}")/gate-rows.mjs" "${report}" "$@" >>"${log}" 2>&1
}

# stalls_counted <stalls.tsv> [step ...]: how many stall lines are from steps other than those.
stalls_counted() {
  local file="$1"
  shift
  [[ -s "${file}" ]] || { printf '0'; return 0; }
  awk -F'\t' -v skip=" $* " 'NF && index(skip, " " $1 " ") == 0' "${file}" | wc -l | tr -d ' '
}

# --- The user journeys (MindStone-Agent #387; its design's section 15; scaffolding #388) ---
# J0 is the scaffolding's own journey: a second account signs in, one API probe as that account succeeds and one is
# refused. It runs on the stack install, where it is a required row; natively it is PENDING and uncounted. Never in
# the DEMO SUBSET.
# J16 is the Users journey (console #160; disabling stops work, #164): no sign-up page, the Admin's account changes,
# disable and delete. Users is the enterprise account boundary and must never regress in a row nobody counts, so J16 is
# in the gate on the stack install, as J0 is, and on any other install with UAT_EXPECT_USERS=1 (gate_users_*). Never in
# the DEMO SUBSET. Its mid-reply step needs a real model: a mock run notes MOCK for it.
# J17 to J25 run on the stack install only, each in the gate only with its flag (J17 to J24 reserved for their issues;
# J25, browser access, was J16 until the Users journey took that id). Each entry is
# <flag>:<journeys, comma-separated>:<issue>, in the order the gate_user_* functions take the flags:
GATE_USER_JOURNEYS="UAT_EXPECT_WEB_ACCESS:J25:#389 UAT_EXPECT_MULTIUSER:J17,J18:#391 UAT_EXPECT_USER_POLICY:J19:#395 UAT_EXPECT_USER_SKILLS:J20,J21:#397 UAT_EXPECT_PERSONA_REQUESTS:J22:#398 UAT_EXPECT_SIGNIN_PROVIDER:J23:#393 UAT_EXPECT_AGENT_SANDBOX:J24:#396"
# The journeys not written yet. A flag that asks for one fails the gate, by name; each issue takes its own journeys
# out of this list in the change that adds them to journey.spec.ts.
GATE_UNWRITTEN_JOURNEYS="J17 J18 J19 J20 J21 J22 J23 J24 J25"
# Always known rows (never "unknown row"), and never in the DEMO SUBSET.
GATE_OPTIONAL_STEPS="${GATE_OPTIONAL_STEPS} J0 J16 J17 J18 J19 J20 J21 J22 J23 J24 J25"
GATE_DEMO_UNCOUNTED="${GATE_DEMO_UNCOUNTED} J0 J16 J17 J18 J19 J20 J21 J22 J23 J24 J25"

# gate_users_required <install native|stack> <expect_users 0|1>: " J16" on the stack install or with
# UAT_EXPECT_USERS=1, else nothing.
gate_users_required() {
  [[ "$1" == stack || "${2:-0}" == 1 ]] && printf ' J16'
  return 0
}

# gate_users_uncounted <install> <expect_users 0|1>: " J16" when the gate leaves it out (off the stack install
# without UAT_EXPECT_USERS=1), else nothing.
gate_users_uncounted() {
  [[ "$1" == stack || "${2:-0}" == 1 ]] || printf ' J16'
  return 0
}

# _gate_user_each <callback> <flag values x7>: calls <callback> <flag> <value> <journeys, space-separated> <issue>
# for each entry of GATE_USER_JOURNEYS, with the flag's value (an empty value is 0).
_gate_user_each() {
  local callback="$1" entry flag journeys issue rest
  shift
  for entry in ${GATE_USER_JOURNEYS}; do
    flag="${entry%%:*}"
    rest="${entry#*:}"
    journeys="${rest%%:*}"
    issue="${rest#*:}"
    "${callback}" "${flag}" "${1:-0}" "${journeys//,/ }" "${issue}"
    shift || true
  done
}

# gate_user_required <install native|stack> <web_access> <multiuser> <user_policy> <user_skills> <persona_requests>
# <signin_provider> <agent_sandbox> (each 0|1): the required rows the user journeys add (J0 on the stack install, and
# each flag's journeys), space-separated with a leading space, or nothing.
gate_user_required() {
  local install="$1"
  shift
  [[ "${install}" == stack ]] && printf ' J0'
  _gate_user_on() { [[ "$2" == 1 ]] && printf ' %s' $3; return 0; }
  _gate_user_each _gate_user_on "$@"
  return 0
}

# gate_user_uncounted <install> <flags x7>: the user journeys the gate leaves out (J0 off the stack install, and each
# flag's journeys with the flag off), space-separated, with a leading space when there are any.
gate_user_uncounted() {
  local install="$1"
  shift
  [[ "${install}" == stack ]] || printf ' J0'
  _gate_user_off() { [[ "$2" == 1 ]] || printf ' %s' $3; return 0; }
  _gate_user_each _gate_user_off "$@"
  return 0
}

# gate_user_reasons <install> <flags x7>: why the flags fail the gate before any journey runs, one line each:
# a flag on for a journey that isn't written yet ("expected J17, but it isn't implemented"), and a flag on
# off the stack install (J17 onward run on the stack install only). Never a vacuous pass.
gate_user_reasons() {
  local install="$1"
  shift
  _gate_user_why() {
    local flag="$1" value="$2" journeys="$3" issue="$4" j
    [[ "${value}" == 1 ]] || return 0
    for j in ${journeys}; do
      [[ " ${GATE_UNWRITTEN_JOURNEYS} " == *" ${j} "* ]] &&
        printf '%s=1 expected %s, but it isn'"'"'t implemented (MindStone-Agent %s)\n' "${flag}" "${j}" "${issue}"
    done
    [[ "${install}" == stack ]] ||
      printf '%s=1 needs UAT_INSTALL=stack (%s run on the stack install only)\n' "${flag}" "${journeys// /, }"
    return 0
  }
  _gate_user_each _gate_user_why "$@"
  return 0
}

# row_reasons <steps.tsv> <step ...>: why those rows don't all pass, one line each: "<id> MISSING" (no row: a
# required step that didn't run is a failure, never a skip), "<id> x<n>" (more than one row) or "<id> <status>" (a
# row that isn't PASS). Nothing when every row is there once and PASS.
row_reasons() {
  local file="$1" rid cnt st
  shift
  for rid in "$@"; do
    cnt=$(awk -F'\t' -v id="$rid" '$1==id' "${file}" 2>/dev/null | wc -l | tr -d ' ')
    st=$(awk -F'\t' -v id="$rid" '$1==id{print $2; exit}' "${file}" 2>/dev/null)
    if [[ "${cnt}" == 0 ]]; then printf '%s\n' "${rid} MISSING"
    elif [[ "${cnt}" != 1 ]]; then printf '%s\n' "${rid} x${cnt}"
    elif [[ "${st}" != PASS ]]; then printf '%s\n' "${rid} ${st}"
    fi
  done
  return 0
}

# J26, Microsoft Teams set up in the Console (MindStone-Agent #405 part 1): the Admin saves the Teams card on
# Settings, the stub Bot Connector's messages are answered or refused, and the card shows the counts. Native install
# only (the connector takes a stub only on loopback); in the gate only with UAT_EXPECT_TEAMS_SETUP=1, never in the DEMO
# SUBSET. Its own two functions, so the other flags' functions are unchanged.
GATE_OPTIONAL_STEPS="${GATE_OPTIONAL_STEPS} J26"
GATE_DEMO_UNCOUNTED="${GATE_DEMO_UNCOUNTED} J26"
# gate_teams_setup_required <expect_teams_setup 0|1>: " J26" with the flag, else nothing.
gate_teams_setup_required() {
  [[ "${1:-0}" == 1 ]] && printf ' J26'
  return 0
}
# gate_teams_setup_uncounted <expect_teams_setup 0|1>: " J26" without the flag, else nothing.
gate_teams_setup_uncounted() {
  [[ "${1:-0}" == 1 ]] || printf ' J26'
  return 0
}

# J27, the agent's own saves (MindStone-Agent #407): five facts in one message, then a fact from an earlier message.
# Runs in both install modes, in the gate only with UAT_EXPECT_MEMORY_SAVE=1 (whether the model calls memory_save is
# the model's call), never in the DEMO SUBSET. Its own two functions, so the other flags' functions are unchanged.
GATE_OPTIONAL_STEPS="${GATE_OPTIONAL_STEPS} J27"
GATE_DEMO_UNCOUNTED="${GATE_DEMO_UNCOUNTED} J27"
# gate_memory_save_required <expect_memory_save 0|1>: " J27" with the flag, else nothing.
gate_memory_save_required() {
  [[ "${1:-0}" == 1 ]] && printf ' J27'
  return 0
}
# gate_memory_save_uncounted <expect_memory_save 0|1>: " J27" without the flag, else nothing.
gate_memory_save_uncounted() {
  [[ "${1:-0}" == 1 ]] || printf ' J27'
  return 0
}

# restore_failures <restore-failures.tsv>: the steps that could not put back what they changed (J10's active
# persona, J11's default model, endpoint, stored key and advanced settings, J12's default model, memory setting and USER.md), one "<step>: <what>" line each. Each one counts
# against the gate AND the DEMO SUBSET, whatever that step's own verdict: an uncounted step must not silently
# change what the counted steps after it run on.
restore_failures() {
  [[ -s "$1" ]] || return 0
  awk -F'\t' 'NF { printf "%s: %s\n", $1, $2 }' "$1"
}
