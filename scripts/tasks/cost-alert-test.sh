#!/usr/bin/env bash
# Runs cost-check and writes one test "cost problem" line, to prove the "KROK spending needs attention" email arrives.
TEST_ALERT=1 exec "$(dirname "$0")/cost-check.sh"
