import importlib.util
import io
import json
import ssl
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler


SPEC = importlib.util.spec_from_file_location("tracker_http", Path(__file__).with_name("tracker-http.py"))
http = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = http
SPEC.loader.exec_module(http)


class TrackerHttpTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / "credential.json"
        self.token = "fixture-secret"
        self.dc = {"kind": "jira", "edition": "data-center", "siteUrl": "https://jira.example:8443/context/", "token": self.token}
        self.cloud = {
            "kind": "jira", "edition": "cloud", "siteUrl": "https://demo.atlassian.net/",
            "authMode": "classic", "email": "person@example.test", "token": self.token,
        }
        self.opener = self.enterContext(patch.object(http, "build_opener"))

    def credential(self, value: dict) -> None:
        self.path.write_text(json.dumps(value), encoding="utf-8")

    def request(self, provider: str = "jira:data-center", route: str = "/rest/api/2/myself", **options: object) -> dict:
        return http.run({
            "credentialPath": str(self.path), "provider": provider, "method": "GET",
            "route": route, "operation": "read", **options,
        })

    def response(self, raw: bytes = b'{"name":"viewer"}', status: int = 200) -> MagicMock:
        reply = MagicMock()
        reply.__enter__.return_value = reply
        reply.status = status
        reply.read.return_value = raw
        self.opener.return_value.open.return_value = reply
        return reply

    def test_local_data_center_context_and_tls(self) -> None:
        self.credential(self.dc)
        response = self.response()
        result = self.request()
        self.assertEqual(result, {"ok": True, "status": 200, "data": {"name": "viewer"}, "siteUrl": "https://jira.example:8443/context"})
        req = self.opener.return_value.open.call_args.args[0]
        self.assertEqual(req.full_url, "https://jira.example:8443/context/rest/api/2/myself")
        self.assertEqual(req.get_header("Authorization"), f"Bearer {self.token}")
        self.assertEqual(self.opener.return_value.open.call_args.kwargs, {"timeout": 15})
        proxy, redirect, tls = self.opener.call_args.args
        self.assertIsInstance(proxy, ProxyHandler)
        self.assertEqual(proxy.proxies, {})
        self.assertIsNone(redirect.redirect_request(req, None, 302, "", {}, "https://elsewhere.example"))
        self.assertEqual(tls._context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(tls._context.check_hostname)
        response.read.assert_called_once_with(http.MAX_RESPONSE + 1)

    def test_linear_and_jira_cloud_destinations_and_auth(self) -> None:
        self.response()
        self.credential({"kind": "linear", "apiBase": "https://api.linear.app", "token": self.token})
        self.assertTrue(self.request("linear", "/graphql", method="POST", body={"query": "query Viewer { viewer { id } }"})["ok"])
        req = self.opener.return_value.open.call_args.args[0]
        self.assertEqual(req.full_url, "https://api.linear.app/graphql")
        self.assertEqual(req.get_header("Authorization"), self.token)
        for mode, host in (("classic", "https://demo.atlassian.net"), ("scoped", "https://api.atlassian.com/ex/jira/fixture-id")):
            with self.subTest(mode=mode):
                self.credential({**self.cloud, "authMode": mode, "cloudId": "fixture-id"})
                self.assertEqual(self.request("jira:cloud", "/rest/api/3/myself")["siteUrl"], "https://demo.atlassian.net")
                req = self.opener.return_value.open.call_args.args[0]
                self.assertEqual(req.full_url, host + "/rest/api/3/myself")
                self.assertEqual(req.get_header("Authorization"), "Basic cGVyc29uQGV4YW1wbGUudGVzdDpmaXh0dXJlLXNlY3JldA==")

    def test_rejects_unsafe_files_destinations_and_routes_before_open(self) -> None:
        for url in (
            "http://jira.example", "https://user@jira.example", "https://jira.example?a=b",
            "https://jira.example#x", "https://jira.example/jira/../x", "https://jira.example/%2e%2e/x",
            "https://jira.example/jira\n", "https://jira.example/jira//x",
        ):
            with self.subTest(url=url):
                self.credential({**self.dc, "siteUrl": url})
                self.assertEqual(self.request()["kind"], "validation")
        self.credential(self.dc)
        for route in ("//evil.example", "/rest/api/3/myself", "/rest/api/2/../myself", "/rest/api/2/myself?extra=x"):
            self.assertEqual(self.request(route=route)["kind"], "validation")
        self.assertEqual(self.request(credentialPath="relative.json")["kind"], "validation")
        self.assertEqual(self.request("jira:cloud", "/rest/api/3/myself")["kind"], "validation")
        self.credential({**self.cloud, "authMode": "scoped", "cloudId": "../fixture"})
        self.assertEqual(self.request("jira:cloud", "/rest/api/3/myself")["kind"], "validation")
        self.credential({**self.dc, "extra": "x" * http.MAX_CREDENTIAL})
        self.assertEqual(self.request()["kind"], "validation")
        self.opener.assert_not_called()

    def test_errors_are_fixed_and_bounded(self) -> None:
        self.credential(self.dc)
        for status, kind in ((302, "network"), (401, "auth"), (403, "permission"), (404, "missing"), (429, "rate"), (400, "validation")):
            stream = io.BytesIO(self.token.encode())
            self.opener.return_value.open.side_effect = HTTPError("https://example.test", status, self.token, {}, stream)
            result = self.request()
            self.assertEqual(result["kind"], kind)
            self.assertNotIn(self.token, json.dumps(result))
            self.assertTrue(stream.closed)
        self.opener.return_value.open.side_effect = URLError(TimeoutError(self.token))
        self.assertEqual(self.request()["kind"], "network")
        self.opener.return_value.open.side_effect = None
        for raw in (b"x" * (http.MAX_RESPONSE + 1), b"not JSON", json.dumps({self.token: "echoed"}).encode()):
            self.response(raw)
            self.assertEqual(self.request()["kind"], "invalid-response")
        self.response(b"", status=204)
        reply = self.request(route="/rest/api/2/issue/PROJ-1/assignee", method="PUT", operation="write", body={"name": "viewer"})
        self.assertTrue(reply["ok"])
        self.assertIsNone(reply["data"])
