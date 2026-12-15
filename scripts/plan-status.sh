#!/usr/bin/env bash
# Status snapshot of the integrations build plan, shown to the owner at the start of every build session (Claude or
# Gemini; AGENTS.md). Show its output as is. Details: scripts/plan-status.py.
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/plan-status.py" "$@"
