# Research limits

This repository ships the minimal pure implementations of the research code. Large market archives, acquisition receipts and saved outputs are not included.

No migration step authorizes another historical strategy evaluation. Once-only run markers and saved negative/ambiguous outcomes remain evidence. 2023 and 2024–2025 strategy validation/holdout performance remain unopened. Current rules, fees, exact funding marks and simulation assumptions cannot qualify an experiment as live/formal evidence.

The spot development run uses the longest valid minute segment after 180 closed UTC4h warmup bars, not a whole-calendar two-year result. Reset policy remains a prototype; the full four-book engine still needs implementation. Held gaps remain unadjudicable, with no assumed recovery fill.

Real protection requires complete independently timestamped positions, ordinary orders and algo orders. Backend snapshot still lacks the algo-order source; pure projection is unwired. TAKE_PROFIT does not count as stop coverage. CONTRACT_PRICE needs its own reference. Frontend passing does not establish real account protection.

