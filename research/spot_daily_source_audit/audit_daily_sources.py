"""Bounded official BTCUSDT spot daily source comparison; zero PnL evaluation.

Only downloads seven fixed 2021 daily ZIPs and their official SHA256 files.
Never overwrites the frozen monthly inputs, source audit, or strategy outputs.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import datetime as dt
from decimal import Decimal
import hashlib
import io
import json
from pathlib import Path
import threading
import urllib.error
import urllib.parse
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
FROZEN = ROOT.parent / 'structure_pullback_candidate'
SOURCES = ROOT / 'daily_sources_v1'
DATES = ('2021-02-11', '2021-03-06', '2021-04-20', '2021-04-25',
         '2021-08-13', '2021-09-29', '2021-12-24')
BASE = 'https://data.binance.vision/data/spot/daily/klines/BTCUSDT/1m/'
MINUTE = 60000
MAX_ZIP = 4 * 1024 * 1024
FIELDS = ('open_time', 'open', 'high', 'low', 'close', 'volume', 'close_time',
          'quote_volume', 'trade_count', 'taker_buy_base_volume',
          'taker_buy_quote_volume', 'ignore')
STOP = threading.Event()


def utc(ms):
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).isoformat()


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def fetch(url, cap):
    for attempt in range(2):
        if STOP.is_set():
            raise RuntimeError('Acquisition stopped')
        try:
            with urllib.request.urlopen(url, timeout=25) as response:
                if urllib.parse.urlsplit(response.geturl()).hostname != 'data.binance.vision':
                    raise ValueError('Unexpected redirect origin')
                body = response.read(cap + 1)
            if len(body) > cap:
                raise ValueError('Response exceeds fixed byte cap')
            return body
        except urllib.error.HTTPError:
            STOP.set()
            raise
        except (TimeoutError, OSError):
            if attempt:
                STOP.set()
                raise


def acquire(day):
    name = f'BTCUSDT-1m-{day}.zip'
    path = SOURCES / name
    checksum_path = SOURCES / (name + '.CHECKSUM')
    receipt_path = SOURCES / (name + '.receipt.json')
    url = BASE + name
    if any(p.exists() for p in (path, checksum_path, receipt_path)):
        if not all(p.exists() for p in (path, checksum_path, receipt_path)):
            raise ValueError('Partial source exists; refuse overwrite')
        record = json.loads(receipt_path.read_text(encoding='utf-8'))
        parts = checksum_path.read_text(encoding='utf-8-sig').split()
        if record['url'] != url or sha(path) != record['sha256'] or sha(path) != parts[0]:
            raise ValueError('Existing source provenance/checksum mismatch')
        return dict(record, acquisition_status='REUSED')
    official = fetch(url + '.CHECKSUM', 4096)
    parts = official.decode('utf-8-sig').split()
    if (len(parts) != 2 or len(parts[0]) != 64 or
            any(c not in '0123456789abcdefABCDEF' for c in parts[0]) or
            parts[1].lstrip('*') != name):
        raise ValueError('Unexpected checksum format/name')
    body = fetch(url, MAX_ZIP)
    digest = hashlib.sha256(body).hexdigest()
    if digest != parts[0].lower():
        raise ValueError('Official checksum mismatch')
    record = {
        'date_utc': day, 'symbol': 'BTCUSDT', 'market': 'SPOT', 'interval': '1m',
        'url': url, 'checksum_url': url + '.CHECKSUM', 'sha256': digest,
        'official_checksum': parts[0].lower(), 'bytes': len(body),
        'downloaded_utc': dt.datetime.now(dt.timezone.utc).isoformat(),
        'dataset_terms_url': 'https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md',
        'use': 'PERSONAL_NON_PRODUCTION_SOURCE_AUDIT',
        'acquisition_status': 'DOWNLOADED',
    }
    with path.open('xb') as out:
        out.write(body)
    with checksum_path.open('xb') as out:
        out.write(official)
    with receipt_path.open('x', encoding='utf-8') as out:
        json.dump(record, out, ensure_ascii=False, indent=2)
    return record


def validate_row(row):
    if len(row) != 12:
        raise ValueError('Wrong 12-column spot kline width')
    if not all(row[i].isdigit() for i in (0, 6, 8)):
        raise ValueError('Malformed integer timestamp/trade count')
    timestamp, close_timestamp = int(row[0]), int(row[6])
    if timestamp % MINUTE or not timestamp <= close_timestamp <= timestamp + MINUTE - 1:
        raise ValueError('Timestamp not minute aligned or close outside bucket')
    values = [Decimal(row[i]) for i in (1, 2, 3, 4, 5, 7, 9, 10, 11)]
    if any(not v.is_finite() or v < 0 for v in values):
        raise ValueError('Nonfinite/negative decimal value')
    o, h, l, c = values[:4]
    if min(o, h, l, c) <= 0 or l > min(o, c) or h < max(o, c) or l > h:
        raise ValueError('Invalid OHLC')
    return timestamp


def read_day(path, day):
    start = int(dt.datetime.fromisoformat(day).replace(tzinfo=dt.timezone.utc).timestamp()) * 1000
    end = start + 1440 * MINUTE
    selected = {}
    previous = None
    with zipfile.ZipFile(path) as archive:
        members = archive.infolist()
        if len(members) != 1 or members[0].file_size > 80 * 1024 * 1024:
            raise ValueError('Unexpected archive shape/expanded cap')
        with archive.open(members[0]) as stream:
            for index, row in enumerate(csv.reader(io.TextIOWrapper(stream, encoding='utf-8-sig'))):
                if index == 0 and row and row[0] == 'open_time':
                    continue
                timestamp = validate_row(row)
                if previous is not None and timestamp <= previous:
                    raise ValueError('Duplicate/out-of-order minute')
                previous = timestamp
                if start <= timestamp < end:
                    selected[timestamp] = row
                elif '-'.join(day.split('-')) in Path(path).name:
                    raise ValueError('Daily archive row outside designated UTC day')
    return selected, start, end


def ranges(minutes):
    minutes = sorted(minutes)
    result = []
    for timestamp in minutes:
        if result and timestamp == result[-1]['last_ms'] + MINUTE:
            result[-1]['last_ms'] = timestamp
            result[-1]['minutes'] += 1
        else:
            result.append({'first_ms': timestamp, 'last_ms': timestamp, 'minutes': 1})
    return [dict(first_utc=utc(x['first_ms']), last_utc=utc(x['last_ms']), minutes=x['minutes']) for x in result]


def compare(monthly, daily, start, end):
    expected = set(range(start, end, MINUTE))
    m_keys, d_keys = set(monthly), set(daily)
    only_daily = sorted(d_keys - m_keys)
    only_monthly = sorted(m_keys - d_keys)
    differences = []
    for timestamp in sorted(m_keys & d_keys):
        m, d = monthly[timestamp], daily[timestamp]
        fields = [{ 'field': FIELDS[i], 'monthly_raw': m[i], 'daily_raw': d[i] }
                  for i in range(12) if m[i] != d[i]]
        if fields:
            differences.append({'open_utc': utc(timestamp), 'fields': fields})
    def nonstandard(rows):
        return [{'open_utc': utc(t), 'source_close_utc': utc(int(row[6])),
                 'nominal_close_utc': utc(t + MINUTE - 1), 'raw_row': row}
                for t, row in sorted(rows.items()) if int(row[6]) != t + MINUTE - 1]
    m_non, d_non = nonstandard(monthly), nonstandard(daily)
    corrected_close = [t for t in sorted(m_keys & d_keys)
                       if int(monthly[t][6]) != t + MINUTE - 1 and
                       int(daily[t][6]) == t + MINUTE - 1]
    recoverable = [t for t in only_daily if int(daily[t][6]) == t + MINUTE - 1]
    return {
        'monthly_rows': len(monthly), 'daily_rows': len(daily), 'expected_day_minutes': 1440,
        'monthly_missing_minutes': len(expected - m_keys), 'daily_missing_minutes': len(expected - d_keys),
        'monthly_missing_ranges_utc': ranges(expected - m_keys), 'daily_missing_ranges_utc': ranges(expected - d_keys),
        'daily_only_minutes': len(only_daily), 'daily_only_ranges_utc': ranges(only_daily),
        'monthly_only_minutes': len(only_monthly), 'monthly_only_ranges_utc': ranges(only_monthly),
        'shared_rows': len(m_keys & d_keys), 'shared_rows_all_12_fields_identical': len(m_keys & d_keys) - len(differences),
        'shared_rows_with_raw_field_differences': len(differences), 'raw_field_differences': differences,
        'monthly_nonstandard_close_rows': m_non, 'daily_nonstandard_close_rows': d_non,
        'daily_standard_new_minutes_available': len(recoverable),
        'daily_standard_close_corrections_available': len(corrected_close),
        'daily_added_or_corrected_record_rows': [daily[t] for t in sorted(set(recoverable + corrected_close))],
        'status': 'IDENTICAL_RAW_DAY' if monthly == daily else 'SOURCE_DIFFERENCES_RECORDED',
        'frozen_inputs_changed': False, 'pnl_recomputed': False,
    }


def protected_hashes():
    files = [FROZEN / name for name in ('RESULT_20261002.json', 'FROZEN_PRIMARY_PROTOCOL_20261002.json',
             'SPOT_SOURCE_AUDIT_20261002.json', 'PRIMARY_FREEZE_CARD_DRAFT_20261002.md')]
    months = sorted({day[:7] for day in DATES})
    files += [FROZEN / 'research_data' / 'spot1m_v1' / f'BTCUSDT-1m-{month}.zip' for month in months]
    return {str(p.relative_to(FROZEN)): sha(p) for p in files}


def main():
    if not ROOT.resolve().is_relative_to(FROZEN.parent.resolve()):
        raise RuntimeError('Audit output outside task root')
    SOURCES.mkdir(exist_ok=True)
    before = protected_hashes()
    records = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(acquire, day): day for day in DATES}
        for future in as_completed(futures):
            day = futures[future]
            try:
                records[day] = future.result()
                print(json.dumps({'completed': len(records), 'date': day,
                                  'status': records[day]['acquisition_status']}, ensure_ascii=False), flush=True)
            except Exception as exc:
                STOP.set()
                records[day] = {'date_utc': day, 'status': 'ERROR', 'error': str(exc)}
                print(json.dumps(records[day], ensure_ascii=False), flush=True)
    if any(record.get('status') == 'ERROR' for record in records.values()):
        with (ROOT / 'ACQUISITION_ERROR_20261002.json').open('x', encoding='utf-8') as out:
            json.dump(records, out, ensure_ascii=False, indent=2)
        raise SystemExit(1)
    results = []
    for day in DATES:
        month_name = f'BTCUSDT-1m-{day[:7]}.zip'
        month_path = FROZEN / 'research_data' / 'spot1m_v1' / month_name
        m_receipt = json.loads((month_path.parent / (month_name + '.receipt.json')).read_text(encoding='utf-8'))
        m_check = (month_path.parent / (month_name + '.CHECKSUM')).read_text(encoding='utf-8-sig').split()
        m_digest = sha(month_path)
        if m_digest != m_check[0] or m_digest != m_receipt['sha256'] or m_digest != m_receipt['official_checksum']:
            raise ValueError('Frozen monthly source checksum mismatch')
        monthly, start, end = read_day(month_path, day)
        daily, d_start, d_end = read_day(SOURCES / f'BTCUSDT-1m-{day}.zip', day)
        assert (start, end) == (d_start, d_end)
        row = compare(monthly, daily, start, end)
        row['date_utc'] = day
        row['daily_source'] = records[day]
        row['monthly_source'] = {k: m_receipt[k] for k in ('url', 'sha256', 'retrieved_at_utc')}
        results.append(row)
    after = protected_hashes()
    if before != after:
        raise RuntimeError('Protected frozen input/output changed during source-only audit')
    report = {
        'audit_version': 'BTCUSDT_SPOT_SEVEN_DAY_SOURCE_COMPARISON_V1',
        'checked_at_utc': dt.datetime.now(dt.timezone.utc).isoformat(),
        'scope': 'Seven fixed daily source ZIPs compared against frozen monthly source ZIPs; no historical PnL runs',
        'expected_days': list(DATES), 'checksum_verified_daily_archives': len(results),
        'frozen_monthly_archives_verified': len({day[:7] for day in DATES}),
        'all_frozen_protected_hashes_unchanged': before == after, 'protected_hashes': before,
        'monthly_missing_minutes_on_target_days': sum(x['monthly_missing_minutes'] for x in results),
        'daily_missing_minutes_on_target_days': sum(x['daily_missing_minutes'] for x in results),
        'daily_standard_new_minutes_available': sum(x['daily_standard_new_minutes_available'] for x in results),
        'daily_standard_close_corrections_available': sum(x['daily_standard_close_corrections_available'] for x in results),
        'original_protocol_unchanged': True, 'original_failure_retained': True,
        'interpolated_minutes': 0, 'other_market_substitution': False, 'pnl_recomputed': False,
        'days': results,
    }
    with (ROOT / 'DAILY_MONTHLY_COMPARISON_20261002.json').open('x', encoding='utf-8') as out:
        json.dump(report, out, ensure_ascii=False, indent=2)
    print(json.dumps({k: v for k, v in report.items() if k not in ('days', 'protected_hashes')}, ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    main()
