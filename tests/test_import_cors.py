#!/usr/bin/env python3
import json
import threading
import unittest
from http.client import HTTPConnection
from http.server import HTTPServer
from importlib.machinery import SourceFileLoader
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
mod = SourceFileLoader("import_recipe", str(ROOT / "api" / "import-recipe.py")).load_module()


class ImportCorsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = HTTPServer(("127.0.0.1", 0), mod.handler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.httpd.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def request(self, method, origin, body=None, extra_headers=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        headers = {"Origin": origin}
        if extra_headers:
            headers.update(extra_headers)
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        conn.request(method, "/api/import-recipe", body=payload, headers=headers)
        res = conn.getresponse()
        data = res.read()
        headers_out = {k.lower(): v for k, v in res.getheaders()}
        conn.close()
        return res.status, headers_out, data

    def test_options_allows_capacitor(self):
        status, headers, _ = self.request(
            "OPTIONS",
            "capacitor://localhost",
            extra_headers={
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("access-control-allow-origin"), "capacitor://localhost")
        self.assertIn("POST", headers.get("access-control-allow-methods", ""))
        self.assertIn("OPTIONS", headers.get("access-control-allow-methods", ""))
        self.assertIn("content-type", headers.get("access-control-allow-headers", "").lower())

    def test_options_allows_ionic_localhost_and_vercel(self):
        for origin in (
            "ionic://localhost",
            "http://localhost",
            "http://localhost:3000",
            "https://family-recipe-links.vercel.app",
            "https://family-recipe-planner-git-cursor-iphone-invite-cors-calendar-7510-logan-lb-ridgeford.vercel.app",
        ):
            status, headers, _ = self.request("OPTIONS", origin)
            self.assertEqual(status, 204, origin)
            self.assertEqual(headers.get("access-control-allow-origin"), origin)

    def test_options_rejects_unknown_origin(self):
        for origin in (
            "https://evil.example",
            "https://evil.vercel.app",
            "https://family-recipe-links.vercel.app.evil.com",
        ):
            status, headers, _ = self.request("OPTIONS", origin)
            self.assertIn(status, (204, 403), origin)
            self.assertNotEqual(headers.get("access-control-allow-origin"), origin)
            self.assertNotEqual(headers.get("access-control-allow-origin"), "*")

    def test_post_sets_cors_for_allowed_origin(self):
        status, headers, data = self.request(
            "POST",
            "capacitor://localhost",
            body={"url": ""},
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), "capacitor://localhost")
        payload = json.loads(data.decode("utf-8"))
        self.assertFalse(payload.get("ok"))
        self.assertEqual(payload.get("reason"), "invalid_url")

    def test_post_omits_cors_for_unknown_origin(self):
        status, headers, _ = self.request(
            "POST",
            "https://evil.example",
            body={"url": ""},
        )
        self.assertEqual(status, 200)
        self.assertIsNone(headers.get("access-control-allow-origin"))


if __name__ == "__main__":
    unittest.main()
