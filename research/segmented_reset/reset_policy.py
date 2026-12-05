"""V1 policy contract only: no prices, orders, signal strategy, or P&L replay."""
from dataclasses import dataclass, field

M = 60_000
B = 240 * M
WARMUP = 180


def ceil_bar(t: int) -> int:
    if type(t) is not int or t < 0:
        raise ValueError('Nonnegative integral UTC timestamp required')
    return (t + B - 1) // B * B


def minute_available(t: int) -> int:
    if type(t) is not int or t < 0 or t % M:
        raise ValueError('Minute boundary required')
    return t + 2 * M


def complete_bar(starts: list[int], close_times: list[int]) -> bool:
    if len(starts) != 240 or len(close_times) != 240:
        return False
    first = starts[0]
    return type(first) is int and first >= 0 and first % B == 0 and all(
        type(t) is int and t == first + i * M and
        type(c) is int and c == t + M - 1
        for i, (t, c) in enumerate(zip(starts, close_times)))


@dataclass
class ResetContract:
    """Readiness state only; economic invalidation is sticky across segments."""
    bars: int = 0
    aligned_start: int | None = None
    last_start: int | None = None
    economic_status: str = 'ADJUDICABLE'
    pending: list[str] = field(default_factory=list)
    signal_memory: dict = field(default_factory=dict)
    preserved_ledger: tuple = ()
    gaps: list[dict] = field(default_factory=list)
    last_event_available: int = -1
    epoch: int = 0

    def gap(self, missing_start: int, observed_at: int, held: bool) -> None:
        # held includes ANY exposure/possible due fill in the invalid interval,
        # not just the apparent position remaining at detection time.
        if type(held) is not bool or observed_at != minute_available(missing_start):
            raise ValueError('Gap requires scheduled causal delivery and boolean held')
        if observed_at < self.last_event_available:
            raise ValueError('Retroactive gap event')
        self.last_event_available = observed_at
        self.epoch += 1
        self.gaps.append({'missing_start': missing_start, 'observed_at': observed_at,
                          'held': held, 'status': 'UNADJUDICABLE_ACTIVE_GAP' if held else 'RESET_FLAT'})
        if held:
            self.economic_status = 'NOT_ADJUDICABLE'
        self.pending.clear()
        self.signal_memory.clear()
        self.bars = 0
        self.aligned_start = self.last_start = None

    def recover(self, first_valid_start: int, observed_at: int) -> None:
        if observed_at != minute_available(first_valid_start) or observed_at < self.last_event_available:
            raise ValueError('Recovery cannot precede complete-minute delivery')
        if self.aligned_start is not None:
            raise ValueError('Recovery already started')
        self.last_event_available = observed_at
        self.aligned_start = ceil_bar(first_valid_start)

    def bar(self, start: int, available: int, epoch: int) -> bool:
        if type(epoch) is not int or epoch > self.epoch:
            raise ValueError('Explicit valid segment epoch required')
        if epoch < self.epoch:
            return False
        if self.aligned_start is None or start % B or start < self.aligned_start:
            raise ValueError('Aligned recovery required')
        expected = self.aligned_start if self.last_start is None else self.last_start + B
        if start != expected or available != start + B + M or available < self.last_event_available:
            raise ValueError('No incomplete, future, skipped, repeated, or unordered bars')
        self.bars += 1
        self.last_start = start
        self.last_event_available = available
        return True

    @property
    def gate(self) -> int | None:
        return None if self.aligned_start is None else self.aligned_start + WARMUP * B + 17 * M

    def execution_permitted(self, due: int) -> bool:
        return self.economic_status == 'ADJUDICABLE' and self.bars >= WARMUP and due >= self.gate

    def diagnostic_ready(self) -> bool:
        return self.bars >= WARMUP
