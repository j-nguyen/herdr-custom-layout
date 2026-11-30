"""Read a local tracker credential and perform one bounded HTTPS request."""

from __future__ import annotations

import base64
import ipaddress
import json
import os
import re
import ssl
import stat
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPSHandler, HTTPRedirectHandler, ProxyHandler, Request, build_opener
from http.client import HTTPException


MAX_CREDENTIAL = 16 * 1024
MAX_RESPONSE = 2 * 1024 * 1024
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
PROJECT = r"[A-Z][A-Z0-9_]{1,63}"
ISSUE = PROJECT + r"-[1-9][0-9]{0,30}"
FIELDS = "summary,status,description,assignee,labels,project"
Kind = Literal["auth", "permission", "missing", "rate", "validation", "network", "invalid-response"]
MESSAGES = {
    "auth": "Tracker authentication failed.",
    "permission": "The tracker denied permission.",
    "missing": "The tracker could not find the item.",
    "rate": "Tracker rate limit reached.",
    "validation": "The tracker request or credential configuration is invalid.",
    "network": "The tracker request failed.",
    "invalid-response": "The tracker returned an invalid response.",
}


@dataclass(frozen=True)
class Identity:
    base: str
    site: str
    authorization: str
    token: str


class RefuseRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl) -> None:
        return None


def field(data: dict, key: str) -> str:
    value = data.get(key)
    if not isinstance(value, str) or not value or value != value.strip() or CONTROL.search(value):
        raise ValueError
    return value


def site_url(value: str, *, cloud: bool) -> str:
    if not re.fullmatch(r"https://[^\s\\?#]+", value):
        raise ValueError
    parts = urlsplit(value)
    host = parts.hostname
    if not host or parts.username is not None or parts.password is not None:
        raise ValueError
    port = parts.port
    if ":" in host:
        ipaddress.IPv6Address(host)
        if "%" in host:
            raise ValueError
    elif not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host) or ".." in host:
        raise ValueError
    authority = f"[{host}]" if ":" in host else host
    if parts.netloc.lower() != authority + (f":{port}" if port is not None else "") or port == 0:
        raise ValueError
    path = parts.path.removesuffix("/")
    if cloud:
        if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.atlassian\.net", host) or port or path:
            raise ValueError
    elif path and (
        not re.fullmatch(r"(?:/[A-Za-z0-9._~-]+)+", path)
        or any(segment in (".", "..") for segment in path.split("/"))
    ):
        raise ValueError
    return f"https://{parts.netloc}{path}"


def identity(path: str, provider: str) -> Identity:
    if not isinstance(path, str) or len(path) > 4096 or CONTROL.search(path) or not Path(path).is_absolute():
        raise ValueError
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_CREDENTIAL:
            raise ValueError
        raw = handle.read(MAX_CREDENTIAL + 1)
    if len(raw) > MAX_CREDENTIAL:
        raise ValueError
    credential = json.loads(raw.decode("utf-8"))
    if not isinstance(credential, dict):
        raise ValueError
    token = field(credential, "token")
    if any(ch.isspace() for ch in token) or not token.isascii():
        raise ValueError
    if provider == "linear":
        if credential.get("kind") != "linear" or field(credential, "apiBase") != "https://api.linear.app":
            raise ValueError
        return Identity("https://api.linear.app", "https://linear.app", token, token)
    edition = provider.removeprefix("jira:")
    if credential.get("kind") != "jira" or credential.get("edition") != edition:
        raise ValueError
    site = site_url(field(credential, "siteUrl"), cloud=edition == "cloud")
    if edition == "data-center":
        return Identity(site, site, f"Bearer {token}", token)
    email = field(credential, "email")
    if not re.fullmatch(r"[^\s:@]+@[^\s:@]+", email):
        raise ValueError
    mode = field(credential, "authMode")
    if mode == "classic":
        base = site
    elif mode == "scoped":
        cloud_id = field(credential, "cloudId")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", cloud_id):
            raise ValueError
        base = f"https://api.atlassian.com/ex/jira/{cloud_id}"
    else:
        raise ValueError
    basic = base64.b64encode(f"{email}:{token}".encode("utf-8")).decode("ascii")
    return Identity(base, site, f"Basic {basic}", token)


def route_allowed(provider: str, method: str, route: str, operation: str, body: object) -> bool:
    if operation not in ("read", "write") or not isinstance(route, str) or len(route) > 512:
        return False
    if method == "GET" and body is not None or method in ("POST", "PUT") and not isinstance(body, dict):
        return False
    if provider == "linear":
        return (
            method == "POST" and route == "/graphql" and isinstance(body.get("query"), str)
            and body["query"].startswith("query " if operation == "read" else "mutation ")
        )
    version = "3" if provider == "jira:cloud" else "2"
    prefix = f"/rest/api/{version}"
    if not route.startswith(prefix + "/"):
        return False
    path = route[len(prefix):]
    if operation == "write":
        return (
            method == "POST" and (path == "/issue" or re.fullmatch(rf"/issue/{ISSUE}/transitions", path))
            or method == "PUT" and re.fullmatch(rf"/issue/{ISSUE}/assignee", path)
        )
    if method == "POST":
        return path == ("/search/jql" if version == "3" else "/search")
    if method != "GET":
        return False
    if path == "/myself" or re.fullmatch(rf"/project/{PROJECT}(?:/statuses)?", path):
        return True
    if version == "3" and (
        re.fullmatch(r"/project/search\?startAt=[0-9]{1,4}&maxResults=100", path)
        or re.fullmatch(rf"/issue/createmeta/{PROJECT}/issuetypes(?:/[0-9]{{1,32}})?\?startAt=[0-9]{{1,4}}&maxResults=100", path)
    ):
        return True
    if version == "2" and path == "/project":
        return True
    return bool(
        re.fullmatch(rf"/issue/{ISSUE}\?fields={FIELDS}", path)
        or re.fullmatch(rf"/issue/{ISSUE}/transitions(?:\?expand=transitions.fields)?", path)
    )


def failure(kind: Kind, status: int | None = None) -> dict:
    result = {"ok": False, "kind": kind, "message": MESSAGES[kind]}
    if status is not None:
        result["status"] = status
    return result


def status_kind(status: int) -> Kind:
    if status == 401:
        return "auth"
    if status == 403:
        return "permission"
    if status == 404:
        return "missing"
    if status == 429:
        return "rate"
    if 400 <= status < 500:
        return "validation"
    return "network"


def contains_secret(value: object, secrets: tuple[str, ...]) -> bool:
    if isinstance(value, str):
        return any(secret in value for secret in secrets)
    if isinstance(value, list):
        return any(contains_secret(item, secrets) for item in value)
    if isinstance(value, dict):
        return any(contains_secret(key, secrets) or contains_secret(item, secrets) for key, item in value.items())
    return False


def run(payload: object) -> dict:
    if not isinstance(payload, dict):
        return failure("validation")
    provider, method, route, operation, body = (payload.get(key) for key in ("provider", "method", "route", "operation", "body"))
    if provider not in ("linear", "jira:cloud", "jira:data-center") or method not in ("GET", "POST", "PUT"):
        return failure("validation")
    if not route_allowed(provider, method, route, operation, body):
        return failure("validation")
    try:
        auth = identity(payload.get("credentialPath"), provider)
    except (OSError, ValueError, UnicodeError, RecursionError):
        return failure("validation")
    request = Request(
        auth.base + route, data=None if body is None else json.dumps(body).encode("ascii"), method=method,
        headers={"Authorization": auth.authorization, "Accept": "application/json", "Content-Type": "application/json"},
    )
    opener = build_opener(ProxyHandler({}), RefuseRedirect(), HTTPSHandler(context=ssl.create_default_context()))
    try:
        with opener.open(request, timeout=15) as response:
            status = response.status
            if not 200 <= status < 300:
                return failure(status_kind(status), status)
            raw = response.read(MAX_RESPONSE + 1)
    except HTTPError as error:
        error.close()
        return failure(status_kind(error.code), error.code)
    except (URLError, OSError, HTTPException, ValueError):
        return failure("network")
    if len(raw) > MAX_RESPONSE:
        return failure("invalid-response", status)
    try:
        data = None if status == 204 and not raw else json.loads(raw.decode("utf-8"))
        secrets = (auth.token, auth.authorization.split(" ", 1)[-1])
        if contains_secret(data, secrets) or contains_secret(auth.site, secrets):
            return failure("invalid-response", status)
    except (ValueError, UnicodeError, RecursionError):
        return failure("invalid-response", status)
    return {"ok": True, "status": status, "data": data, "siteUrl": auth.site}


def main() -> None:
    try:
        payload = json.loads(sys.argv[1]) if len(sys.argv) == 2 else None
        result = json.dumps(run(payload), allow_nan=False)
    except (ValueError, RecursionError):
        result = json.dumps(failure("invalid-response"))
    sys.stdout.write(result)


if __name__ == "__main__":
    main()
