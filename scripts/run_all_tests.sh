#!/usr/bin/env bash
# Run every offline test. Needs Python 3.12+ and Node 20+; no network, no accounts.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 scripts/test_offline.py
python3 -m unittest tests/backend/test_research_projection.py
python3 tests/frontend/preview_server_test.py
python3 tests/frontend/planner_reference_test.py
(cd research/spot_daily_source_audit && python3 -m unittest test_daily_source_audit)
for t in self_test evidence_test planner_test drafts_test request_lifecycle_test; do
  node "tests/frontend/$t.cjs"
done
echo "ALL OFFLINE TESTS PASSED"
