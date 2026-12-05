import copy
import io
import unittest
from unittest.mock import patch
import zipfile

from audit_daily_sources import compare, ranges, read_day, validate_row


def row(t=1609459200000):
    return [str(t), '100.00000000', '102.00000000', '99.00000000', '101.00000000',
            '4.00000000', str(t + 59999), '404.00000000', '10', '2.00000000', '202.00000000', '0']


class DailySourceAuditTests(unittest.TestCase):
    def test_valid_row_decimal_ohlc(self):
        self.assertEqual(validate_row(row()), 1609459200000)

    def test_bad_ohlc_rejected(self):
        candidate = row()
        candidate[2] = '100'
        with self.assertRaises(ValueError):
            validate_row(candidate)

    def test_close_outside_bucket_rejected(self):
        candidate = row()
        candidate[6] = str(int(candidate[0]) + 60000)
        with self.assertRaises(ValueError):
            validate_row(candidate)

    def test_nonfinite_decimal_rejected(self):
        candidate = row()
        candidate[1] = 'NaN'
        with self.assertRaises(ValueError):
            validate_row(candidate)

    def test_missing_new_standard_minute_recognized(self):
        a = row(); t = int(a[0]); b = row(t + 60000)
        result = compare({t: a}, {t: a, t + 60000: b}, t, t + 120000)
        self.assertEqual(result['monthly_missing_minutes'], 1)
        self.assertEqual(result['daily_standard_new_minutes_available'], 1)
        self.assertFalse(result['pnl_recomputed'])

    def test_same_short_close_is_not_a_correction(self):
        a = row(); t = int(a[0]); a[6] = str(t + 54000)
        b = copy.deepcopy(a); b[4] = '100.99'
        result = compare({t: a}, {t: b}, t, t + 60000)
        self.assertEqual(result['daily_standard_close_corrections_available'], 0)
        self.assertEqual(len(result['daily_nonstandard_close_rows']), 1)
        self.assertEqual(result['shared_rows_with_raw_field_differences'], 1)

    def test_genuine_standard_close_correction_recognized(self):
        a = row(); t = int(a[0]); a[6] = str(t + 54000)
        result = compare({t: a}, {t: row(t)}, t, t + 60000)
        self.assertEqual(result['daily_standard_close_corrections_available'], 1)

    def test_ranges_do_not_bridge_gaps(self):
        t = 1609459200000
        self.assertEqual([x['minutes'] for x in ranges([t, t + 60000, t + 180000])], [2, 1])

    def test_duplicate_archive_row_rejected(self):
        candidate = row()
        body = io.BytesIO()
        with zipfile.ZipFile(body, 'w') as archive:
            archive.writestr('BTCUSDT-1m-2021-01-01.csv', (','.join(candidate) + '\n') * 2)
        fake = zipfile.ZipFile(io.BytesIO(body.getvalue()))
        with patch('audit_daily_sources.zipfile.ZipFile', return_value=fake):
            with self.assertRaises(ValueError):
                read_day('BTCUSDT-1m-2021-01-01.zip', '2021-01-01')

    def test_daily_outside_named_day_rejected(self):
        body = io.BytesIO()
        with zipfile.ZipFile(body, 'w') as archive:
            archive.writestr('BTCUSDT-1m-2021-01-01.csv', ','.join(row(1609545600000)) + '\n')
        fake = zipfile.ZipFile(io.BytesIO(body.getvalue()))
        with patch('audit_daily_sources.zipfile.ZipFile', return_value=fake):
            with self.assertRaises(ValueError):
                read_day('BTCUSDT-1m-2021-01-01.zip', '2021-01-01')


if __name__ == '__main__':
    unittest.main()
