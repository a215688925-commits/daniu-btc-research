"""Second implementation checks saved source assertions without strategy imports."""
import csv
import datetime as dt
import hashlib
import io
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent
report = json.loads((ROOT / 'DAILY_MONTHLY_COMPARISON_20261002.json').read_text(encoding='utf-8'))
checks = []


def records(path, start, end):
    with zipfile.ZipFile(path) as archive:
        assert len(archive.infolist()) == 1
        body = archive.read(archive.infolist()[0])
    rows = list(csv.reader(io.StringIO(body.decode('utf-8-sig'))))
    selected = [r for r in rows if r[0].isdigit() and start <= int(r[0]) < end]
    result = {int(r[0]): tuple(r) for r in selected}
    assert len(selected) == len(result)
    return result


raw_missing = changed = nonstandard = total = 0
for day in report['days']:
    tag = day['date_utc']
    start = int(dt.datetime.fromisoformat(tag).replace(tzinfo=dt.timezone.utc).timestamp()) * 1000
    end = start + 86400000
    daily_path = ROOT / 'daily_sources_v1' / f'BTCUSDT-1m-{tag}.zip'
    monthly_path = ROOT.parent / 'structure_pullback_candidate' / 'research_data' / 'spot1m_v1' / f'BTCUSDT-1m-{tag[:7]}.zip'
    official = (daily_path.parent / (daily_path.name + '.CHECKSUM')).read_text(encoding='utf-8-sig').split()[0]
    actual = hashlib.sha256(daily_path.read_bytes()).hexdigest()
    m, d = records(monthly_path, start, end), records(daily_path, start, end)
    differing = {t for t in m if t in d and m[t] != d[t]}
    missing = set(range(start, end, 60000)) - set(d)
    short = {t for t in d if int(d[t][6]) != t + 59999}
    day_checks = {
        'official_daily_checksum': actual == official == day['daily_source']['sha256'],
        'exact_same_timestamps_daily_monthly': set(m) == set(d),
        'daily_missing_count_matches_saved': len(missing) == day['daily_missing_minutes'],
        'raw_12_field_difference_count_matches_saved': len(differing) == day['shared_rows_with_raw_field_differences'],
        'nonstandard_close_count_matches_saved': len(short) == len(day['daily_nonstandard_close_rows']),
        'all_price_and_integer_rows_have_12_fields': all(len(r) == 12 for r in d.values()),
    }
    assert all(day_checks.values()), (tag, day_checks)
    checks.append({'date_utc': tag, 'checks': day_checks, 'status': 'PASS'})
    raw_missing += len(missing)
    changed += len(differing)
    nonstandard += len(short)
    total += len(d)
assert (raw_missing, changed, nonstandard, total) == (993, 3, 4, 9087)
for relative, expected in report['protected_hashes'].items():
    target = ROOT.parent / 'structure_pullback_candidate' / relative
    assert hashlib.sha256(target.read_bytes()).hexdigest() == expected
out = {
    'checked_at_utc': dt.datetime.now(dt.timezone.utc).isoformat(), 'status': 'PASS',
    'implementation': 'Independent CSV tuple/set comparison, no imports from audit or strategy code',
    'day_checks': checks, 'individual_day_assertions': len(checks) * 6,
    'total_rows': total, 'missing_minutes': raw_missing, 'source_difference_rows': changed,
    'nonstandard_close_rows': nonstandard, 'protected_frozen_hashes_unchanged': True,
    'pnl_recomputed': False,
}
with (ROOT / 'INDEPENDENT_SOURCE_CHECKS_20261002.json').open('x', encoding='utf-8') as stream:
    json.dump(out, stream, indent=2)
print(json.dumps({k: v for k, v in out.items() if k != 'day_checks'}, indent=2))
