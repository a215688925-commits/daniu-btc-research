"""Common causally delivered signal stream, independent of portfolio holdings."""
from causal_interfaces import confirmed_pivots,structural_snapshot,LongPullback

def build_events(bars):
    events=[];raw=[];engine=LongPullback();ambiguous=[]
    for i,bar in enumerate(bars):
        added=[]
        if i>=4:
            added,ties=confirmed_pivots(bars[i-4:i+1],bar.available_ms)
            raw.extend(added);ambiguous.extend(ties)
        structure=structural_snapshot(raw,bar.available_ms)
        # Capture frozen arm support BEFORE trigger clears the state. New pivots
        # do not rewrite the setup's initial structural reference.
        support=engine.armed['support'] if engine.armed else None
        result=engine.on_bar(bar,bars[i-1] if i else None,structure,bar.available_ms)
        if result['status']=='SIMULATED_INTENT':
            if support is None:raise AssertionError('Trigger without frozen support')
            result['entry_structural_reference']=support
        events.append({'bar':bar,'available_ms':bar.available_ms,'pivots':added,'structure':structure,'result':result})
    return events,raw,ambiguous
