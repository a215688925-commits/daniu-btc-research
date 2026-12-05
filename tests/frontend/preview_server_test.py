"""Loopback-only preview boundary checks; no backend import or upstream I/O."""
import importlib.util
from pathlib import Path
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("preview_server_under_test", ROOT / "scripts/preview_dashboard.py")
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class PreviewBoundaryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = preview.make_server(0)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def test_shared_evidence_is_served_without_cache(self):
        with urlopen(self.base + "/dashboard/static/evidence.js?v=test", timeout=3) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            self.assertIn(b"projectDashboard", response.read())

    def test_no_api_or_private_file_route(self):
        for path in ["/api/dashboard", "/api/session", "/api/notification/test", "/.env", "/backend/command_center/app.py", "/workbench/../../.git/config", "/workbench/%2e%2e/%2e%2e/.env"]:
            with self.subTest(path=path), self.assertRaises(HTTPError) as error:
                urlopen(self.base + path, timeout=3)
            self.assertEqual(error.exception.code, 404)

    def test_post_is_never_an_action(self):
        with self.assertRaises(HTTPError) as error:
            urlopen(Request(self.base + "/api/orders", data=b"{}", method="POST"), timeout=3)
        self.assertEqual(error.exception.code, 405)


if __name__ == "__main__":
    unittest.main()
