#!/bin/sh
# scripts/snap.sh <out-prefix> <js to run before each shot>...   (page served on :8737)
out=$1; shift; i=0
ab() { agent-browser --session atwd "$@" >/dev/null 2>&1; }
ab set viewport ${W:-1440} ${H:-860}
[ -n "$KEEP" ] || { ab open http://localhost:8737/; sleep ${LOAD:-2.5}; }
for js in "$@"; do ab eval "$js"; sleep ${T:-1.2}; ab screenshot "$out-$i.png"; i=$((i+1)); done
agent-browser --session atwd errors 2>/dev/null | head -5
