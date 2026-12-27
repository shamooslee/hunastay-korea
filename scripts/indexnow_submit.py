#!/usr/bin/env python3
"""Submit hunastay.com URLs to IndexNow (Bing, Yandex, Seznam, Naver) *after* a deployment.

The repository root already holds the IndexNow key file
(``<key>.txt``, 32 hex characters, body = the key). The same key is listed in
``robots.txt`` and has been live at https://hunastay.com/<key>.txt since 2026-12-21.

Safety rules built into this script:
  * It is a DRY RUN by default — it reads the key file and sitemap.xml, prints the
    JSON payload and exits without touching the network.
  * ``--send`` first verifies that the key file is live (HTTP 200, body == key) and
    that every URL returns HTTP 200. If anything is not live yet, nothing is sent.
  * IndexNow carries no ranking guarantee — it only tells participating engines that
    the URLs changed. Record the response code and date in Notion after sending.

Usage (from the repository root, after the branch is merged and deployed):
  python3 scripts/indexnow_submit.py                 # dry run: sitemap URLs, no network
  python3 scripts/indexnow_submit.py --verify        # check key file + URL HTTP status only
  python3 scripts/indexnow_submit.py --send          # verify, then POST to api.indexnow.org
  python3 scripts/indexnow_submit.py --send --urls https://hunastay.com/ https://hunastay.com/api/listings.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENDPOINT = "https://api.indexnow.org/indexnow"
HOST = "hunastay.com"
BASE = f"https://{HOST}"
KEY_FILE_RE = re.compile(r"^[0-9a-fA-F]{32}\.txt$")
USER_AGENT = "hunastay-indexnow-submit/1.0 (+https://hunastay.com/)"


def find_key() -> tuple[str, str]:
    """Return (key, key_file_name) from the IndexNow key file in the repo root."""
    candidates = sorted(p for p in ROOT.iterdir() if p.is_file() and KEY_FILE_RE.match(p.name))
    if not candidates:
        raise SystemExit("No IndexNow key file (<32 hex>.txt) found in the repository root.")
    if len(candidates) > 1:
        names = ", ".join(p.name for p in candidates)
        raise SystemExit(f"More than one IndexNow key file in the root ({names}); keep only one.")
    path = candidates[0]
    key = path.read_text(encoding="utf-8").strip()
    if not re.fullmatch(r"[0-9a-fA-F]{32}", key):
        raise SystemExit(f"{path.name}: body is not a 32-character hex key.")
    return key, path.name


def sitemap_urls() -> list[str]:
    path = ROOT / "sitemap.xml"
    if not path.exists():
        raise SystemExit("sitemap.xml not found in the repository root.")
    tree = ET.parse(path)
    urls: list[str] = []
    for el in tree.getroot().iter():
        if el.tag.endswith("loc") and el.text and el.text.strip().startswith(BASE):
            u = el.text.strip()
            if u not in urls:
                urls.append(u)
    if not urls:
        raise SystemExit("sitemap.xml has no hunastay.com URLs.")
    return urls


def http_request(url: str, method: str = "GET", body: bytes | None = None,
                 headers: dict[str, str] | None = None, timeout: int = 20) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, method=method,
                                 headers={"User-Agent": USER_AGENT, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def verify(key: str, key_name: str, urls: list[str]) -> bool:
    """Check the key file is live and every URL returns HTTP 200."""
    key_url = f"{BASE}/{key_name}"
    ok = True
    try:
        status, body = http_request(key_url)
    except Exception as e:  # noqa: BLE001 - network error is a verification failure
        print(f"  ! key file {key_url} request failed: {e}")
        return False
    if status != 200 or body.decode("utf-8", "replace").strip() != key:
        print(f"  ! key file {key_url}: HTTP {status}, body does not match the key — not deployed yet?")
        ok = False
    else:
        print(f"  ok  key file {key_url} (HTTP 200, key matches)")

    for u in urls:
        try:
            status, _ = http_request(u, method="HEAD")
            if status == 405:  # some static hosts reject HEAD — fall back to GET
                status, _ = http_request(u)
        except Exception as e:  # noqa: BLE001
            print(f"  ! {u}: request failed: {e}")
            ok = False
            continue
        if status != 200:
            print(f"  ! {u}: HTTP {status}")
            ok = False
        else:
            print(f"  ok  {u}: HTTP 200")
    return ok


def submit(key: str, key_name: str, urls: list[str]) -> int:
    payload = {
        "host": HOST,
        "key": key,
        "keyLocation": f"{BASE}/{key_name}",
        "urlList": urls,
    }
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    status, body = http_request(ENDPOINT, method="POST", body=data,
                                headers={"Content-Type": "application/json; charset=utf-8"})
    note = {
        200: "OK — URLs received and key validated",
        202: "Accepted — URLs received, key validation pending",
        400: "Bad request — malformed payload",
        403: "Forbidden — key file not found or key invalid",
        422: "Unprocessable — URLs do not belong to host or key mismatch",
        429: "Too many requests — slow down",
    }.get(status, "Unexpected response")
    print(f"IndexNow POST {ENDPOINT} -> HTTP {status} ({note})")
    text = body.decode("utf-8", "replace").strip()
    if text:
        print(f"  response body: {text[:500]}")
    return 0 if status in (200, 202) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--send", action="store_true", help="verify, then actually POST to IndexNow (no --send = dry run)")
    ap.add_argument("--verify", action="store_true", help="only verify key file and URL HTTP status")
    ap.add_argument("--urls", nargs="+", metavar="URL", help="URLs to submit (default: all hunastay.com URLs in sitemap.xml)")
    args = ap.parse_args()

    key, key_name = find_key()
    urls = args.urls or sitemap_urls()
    bad = [u for u in urls if not u.startswith(BASE + "/")]
    if bad:
        raise SystemExit(f"URLs must start with {BASE}/: {bad}")
    payload = {"host": HOST, "key": key, "keyLocation": f"{BASE}/{key_name}", "urlList": urls}

    print(f"IndexNow key file : {key_name}")
    print(f"Key location      : {payload['keyLocation']}")
    print(f"URLs ({len(urls)}):")
    for u in urls:
        print(f"  - {u}")
    print("Payload (dry run view):")
    print(json.dumps(payload, ensure_ascii=False, indent=2))

    if args.verify:
        return 0 if verify(key, key_name, urls) else 1

    if not args.send:
        print("\nDRY RUN — nothing was sent. The key file and URLs are only checked against the live site when")
        print("you pass --verify or --send, which must be done AFTER the approved deployment is live.")
        return 0

    print("\nVerifying the live site before sending …")
    if not verify(key, key_name, urls):
        print("Verification failed — nothing was sent (the branch is probably not deployed yet).")
        return 1
    return submit(key, key_name, urls)


if __name__ == "__main__":
    sys.exit(main())
