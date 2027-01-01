#!/usr/bin/env python3
"""Sync HunaStay public availability snapshot from Notion.

Reads ONLY the operator's public listing-status board in Notion
("HunaStay 매물 데이터베이스", data source 755c5326-a975-4569-8005-bb032c23efb2)
through the Pickle `notion` CLI, keeps only the whitelisted public fields
(모집상태, 사이트노출, 엔코스테이 링크, 슬러그, 매물명, last_edited_time), and
writes a static JSON snapshot (`availability.json`) for:

  * https://hunastay.com/api/availability.json   (GitHub Pages, hunastay-korea)
  * bundled fallback inside the HunaStay MCP Cloudflare Worker

PRIVACY RULES (hard-coded):
  * No Notion token is used or stored here. The Worker never talks to Notion.
  * Deposits, rents, tenants, contracts, debts, unit numbers and every other
    field are dropped before anything is written. Only status + optional
    available-from date per the five public homes leave this script.

The output is a *manual* status board snapshot, NOT a real-time vacancy feed.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import re
import subprocess
import sys
import urllib.request

NOTION_DATA_SOURCE_ID = "755c5326-a975-4569-8005-bb032c23efb2"
NOTION_DB_NAME = "HunaStay 매물 데이터베이스"

# Enko house UUID -> hunastay.com listing slug (see https://hunastay.com/api/listings.json)
ENKO_UUID_TO_SLUG = {
    "30671c90-9fea-48a7-9fe3-93012b0d3672": "yeongdo-oceanview-2br",
    "61434b2d-bb93-409d-a5eb-a5c2bea3a754": "haeundae-oceanfront-studio",
    "5a8127ca-6be9-4a99-8d7f-3cbefe84f5eb": "songdo-beach-studio",
    "73d17e67-0920-49cd-a52a-e6b5b35ab91d": "manchon-sunset-house",
    "d159ed1d-42aa-4111-9890-2587e1a04126": "seoul-seorae-share-house",
}

# Legacy Notion slugs -> hunastay.com listing slug (fallback if the Enko link is empty)
NOTION_SLUG_TO_SLUG = {
    "yeongdo-residence": "yeongdo-oceanview-2br",
    "haeundae-oceanfront": "haeundae-oceanfront-studio",
    "songdo-beach": "songdo-beach-studio",
    "daegu-manchon": "manchon-sunset-house",
    "seorae-sharehouse": "seoul-seorae-share-house",
}

SLUGS = list(ENKO_UUID_TO_SLUG.values())

# Optional Notion date properties that would carry "move-in available from".
# None exists today; the script picks one up automatically if the operator adds it.
AVAILABLE_FROM_PROPERTIES = [
    "입주가능일", "입주 가능일", "가능일", "공실", "공실일",
    "Available from", "Available From", "available_from",
]

STATUS_LEGEND = {
    "available": "Accepting rental inquiries (Notion 모집상태 = 모집중, listed on the website). Not a real-time vacancy guarantee.",
    "occupied": "Not accepting new rentals right now (Notion 모집상태 = 마감).",
    "preparing": "Being prepared / not open yet (Notion 모집상태 = 준비중).",
    "unlisted": "Not shown on the website (Notion 사이트노출 unchecked).",
    "unknown": "Status not set in Notion.",
}

STATUS_KO = {"available": "모집중", "occupied": "마감", "preparing": "준비중", "unlisted": "비노출", "unknown": "미설정"}

# Pagination guard: stop instead of looping forever if the API keeps handing out cursors.
MAX_PAGES = 50
# Safety guard: an abnormal Notion response (empty/malformed properties, wrong board, ...)
# shows up as many "unknown" homes. Abort rather than overwrite the published snapshot.
MAX_UNKNOWN_HOMES = len(SLUGS) // 2  # 2 of 5: abort when 3 or more homes would be "unknown"
# How many saved_to hops (envelope -> file -> data) we follow before giving up.
MAX_UNWRAP_DEPTH = 4

_UNTRUSTED_MARKER_RE = re.compile(r"<<<(?:END_)?EXTERNAL_UNTRUSTED_CONTENT[^>]*>>>")


class SyncAbort(RuntimeError):
    """Raised when the Notion response cannot be trusted; the existing snapshot is kept."""


def _workspace_roots() -> list[str]:
    """Candidate workspace roots for resolving `tool-results/...` saved_to paths."""
    roots: list[str] = []
    for env_name in ("PICKLE_WORKSPACE_ROOT", "WORKSPACE_ROOT"):
        val = os.environ.get(env_name)
        if val:
            roots.append(val)
    roots.append("/workspace")
    here = os.path.dirname(os.path.abspath(__file__))
    # scripts/ -> hunastay-korea-mcp/ -> workspace root
    roots.append(os.path.abspath(os.path.join(here, "..", "..")))
    roots.append(os.getcwd())
    seen: list[str] = []
    for r in roots:
        r = os.path.abspath(r)
        if r not in seen:
            seen.append(r)
    return seen


def _parse_json_blob(text: str):
    """Parse the JSON object out of a CLI output, stripping EXTERNAL_UNTRUSTED_CONTENT markers."""
    cleaned = _UNTRUSTED_MARKER_RE.sub("", text)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise SyncAbort("CLI output contains no JSON object")
    try:
        return json.loads(cleaned[start:end + 1])
    except json.JSONDecodeError as exc:
        raise SyncAbort(f"CLI output is not valid JSON: {exc}") from exc


def _load_saved_to(saved_to: str, depth: int = 0):
    """Load a full envelope that the notion CLI spilled into a workspace file (`data.saved_to`)."""
    if depth > MAX_UNWRAP_DEPTH:
        raise SyncAbort(f"saved_to nesting too deep: {saved_to!r}")
    if not isinstance(saved_to, str) or not saved_to.strip():
        raise SyncAbort(f"invalid saved_to value: {saved_to!r}")
    saved_to = saved_to.strip()
    candidates = [saved_to] if os.path.isabs(saved_to) else []
    if not os.path.isabs(saved_to):
        candidates += [os.path.join(root, saved_to) for root in _workspace_roots()]
    path = next((c for c in candidates if os.path.isfile(c)), None)
    if path is None:
        raise SyncAbort(f"saved_to file not found under workspace root: {saved_to!r}")
    with open(path, encoding="utf-8") as f:
        raw = f.read()
    payload = _parse_json_blob(raw)
    if isinstance(payload, dict) and "ok" in payload and payload.get("ok") is False:
        raise SyncAbort(f"saved_to envelope reports failure: {payload.get('message')}")
    # A saved file may hold the whole envelope ({"ok",...,"data":{...}}) or the data object itself.
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict) and "results" not in payload:
        return payload["data"]
    return payload


def normalize_page(data) -> dict:
    """Return {'results': list, 'has_more': bool, 'next_cursor': ...}, unwrapping saved_to envelopes."""
    for _ in range(MAX_UNWRAP_DEPTH + 1):
        if not isinstance(data, dict):
            raise SyncAbort(f"unexpected notion data type: {type(data).__name__}")
        results = data.get("results")
        if isinstance(results, list):
            return data
        saved_to = data.get("saved_to")
        if saved_to:
            data = _load_saved_to(saved_to)
            continue
        raise SyncAbort("notion data has no list `results` and no `saved_to` reference")
    raise SyncAbort("saved_to unwrap depth exceeded")


def run_notion_query(cursor: str | None = None) -> dict:
    """Run the Pickle notion CLI once and return the normalized page data."""
    cmd = ["notion", "data-sources", "query", NOTION_DATA_SOURCE_ID, "--limit", "100"]
    if cursor:
        cmd += ["--cursor", cursor]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
    out = proc.stdout or ""
    if proc.returncode != 0 and not out.strip():
        raise RuntimeError(f"notion CLI failed ({proc.returncode}): {proc.stderr[:400]}")
    payload = _parse_json_blob(out)
    if not payload.get("ok"):
        raise RuntimeError(f"notion CLI error: {payload.get('message')}")
    return normalize_page(payload.get("data", {}))


def fetch_all_rows() -> list[dict]:
    """Query every page of the status board, following has_more / next_cursor."""
    rows: list[dict] = []
    cursor: str | None = None
    seen_cursors: set[str] = set()
    for page in range(1, MAX_PAGES + 1):
        data = run_notion_query(cursor)
        results = data.get("results")
        if not isinstance(results, list):
            raise SyncAbort(f"page {page}: results is not a list ({type(results).__name__})")
        rows.extend(results)
        has_more = bool(data.get("has_more"))
        next_cursor = data.get("next_cursor")
        if not has_more or not next_cursor:
            return rows
        if next_cursor == cursor or next_cursor in seen_cursors:
            raise SyncAbort(f"pagination loop detected (cursor repeated: {next_cursor!r})")
        seen_cursors.add(next_cursor)
        cursor = next_cursor
    raise SyncAbort(f"pagination exceeded MAX_PAGES={MAX_PAGES}; aborting with partial data")


def extract_public_row(row: dict) -> dict:
    """Whitelist ONLY public-status fields from a Notion row. Everything else is discarded."""
    p = row.get("properties", {}) or {}
    out = {
        "notion_name": p.get("매물명") or "",
        "notion_slug": (p.get("슬러그") or "").strip(),
        "enko_url": (p.get("엔코스테이 링크") or "").strip(),
        "recruit_status": p.get("모집상태") or "",
        "site_exposed": p.get("사이트노출") is True,
        "last_edited_time": row.get("last_edited_time") or "",
        "available_from_raw": None,
    }
    for key in AVAILABLE_FROM_PROPERTIES:
        if key in p and p.get(key):
            out["available_from_raw"] = p.get(key)
            break
    return out


def normalize_date(value) -> str | None:
    """Accept a Notion date value like '2027-02-01' or {'start': '...'} and return YYYY-MM-DD."""
    if value is None:
        return None
    if isinstance(value, dict):
        value = value.get("start")
    if not isinstance(value, str):
        return None
    value = value.strip()
    if len(value) >= 10 and value[4] == "-" and value[7] == "-":
        return value[:10]
    return None


def map_slug(row: dict) -> str | None:
    url = row.get("enko_url") or ""
    for uuid, slug in ENKO_UUID_TO_SLUG.items():
        if uuid in url:
            return slug
    return NOTION_SLUG_TO_SLUG.get(row.get("notion_slug") or "")


def map_status(row: dict) -> str:
    recruit = (row.get("recruit_status") or "").strip()
    if recruit == "모집중":
        return "available" if row.get("site_exposed") else "unlisted"
    if recruit == "마감":
        return "occupied"
    if recruit == "준비중":
        return "preparing"
    return "unknown"


def build_snapshot(rows: list[dict], now: dt.datetime | None = None) -> dict:
    now = now or dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
    homes: dict[str, dict] = {s: {"status": "unknown", "availableFrom": None, "lastUpdated": None} for s in SLUGS}
    max_edit = ""
    seen = set()
    for raw in rows:
        row = extract_public_row(raw)
        slug = map_slug(row)
        if not slug:
            print(f"  ! unmapped Notion row skipped: {row['notion_name']!r}", file=sys.stderr)
            continue
        if slug in seen:
            print(f"  ! duplicate Notion row for {slug} skipped", file=sys.stderr)
            continue
        seen.add(slug)
        homes[slug] = {
            "status": map_status(row),
            "availableFrom": normalize_date(row.get("available_from_raw")),
            "lastUpdated": (row.get("last_edited_time") or "")[:10] or None,
        }
        if row.get("last_edited_time", "") > max_edit:
            max_edit = row["last_edited_time"]

    return {
        "schemaVersion": 1,
        "generatedAt": now.isoformat(timespec="seconds"),
        "statusCheckedAt": max_edit[:10] if max_edit else None,
        "source": "operator-status-board (manual, not real-time)",
        "sourceNote": (
            "Public availability status is maintained manually by the HunaStay operator in Notion "
            "('HunaStay 매물 데이터베이스' → 모집상태 / 사이트노출) and published as a static snapshot. "
            "It is NOT real-time and does not guarantee that a home is free. Confirm availability, "
            "move-in date and total price in writing via https://hunastay.com/#inquiry before paying."
        ),
        "availableFromNote": "Move-in date (availableFrom) is null where no date is published; ask the operator.",
        "privacyNote": (
            "Only a public status label and an optional available-from date per home are published. "
            "Deposits, rents, tenants, contracts, debt, unit numbers and every other field are never exported."
        ),
        "statusLegend": STATUS_LEGEND,
        "homes": homes,
    }


def validate_snapshot(snapshot: dict, rows) -> list[str]:
    """Sanity checks on the built snapshot. Returns a list of problems (empty = OK)."""
    problems: list[str] = []
    if not isinstance(rows, list) or not rows:
        problems.append("Notion query returned no rows")
        return problems
    homes = snapshot.get("homes") if isinstance(snapshot, dict) else None
    if not isinstance(homes, dict):
        problems.append("snapshot has no homes dict")
        return problems
    missing = [s for s in SLUGS if s not in homes]
    if missing:
        problems.append(f"snapshot missing expected slugs: {missing}")
    mapped_slugs = set()
    for raw in rows:
        if isinstance(raw, dict):
            slug = map_slug(extract_public_row(raw))
            if slug:
                mapped_slugs.add(slug)
    if not mapped_slugs:
        problems.append("no Notion row mapped to a hunastay.com listing slug")
    unknown = [s for s in SLUGS if homes.get(s, {}).get("status") == "unknown"]
    if len(unknown) > MAX_UNKNOWN_HOMES:
        problems.append(
            f"{len(unknown)} of {len(SLUGS)} homes are 'unknown' (max {MAX_UNKNOWN_HOMES}): {unknown}"
        )
    return problems


def write_local(path: str, snapshot: dict) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, indent=2)
        f.write("\n")


def gh_api(method: str, url: str, body: dict | None = None) -> dict:
    cmd = ["gh", "api", "-X", method, url, "-H", "Accept: application/vnd.github+json"]
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        cmd += ["--input", "-"]
    proc = subprocess.run(cmd, input=data, capture_output=True, timeout=60)
    if proc.returncode != 0:
        raise RuntimeError(f"gh api {method} {url} failed: {proc.stderr.decode()[:400]}")
    out = proc.stdout.decode("utf-8").strip()
    return json.loads(out) if out else {}


def push_to_github(repo: str, path: str, snapshot: dict, branches: list[str], message: str) -> None:
    """Create/update a file on the given branches through the GitHub contents API."""
    content = json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n"
    b64 = base64.b64encode(content.encode("utf-8")).decode("ascii")
    for branch in branches:
        api_url = f"repos/{repo}/contents/{path}?ref={branch}"
        sha = None
        try:
            existing = gh_api("GET", api_url)
            if isinstance(existing, dict) and existing.get("sha"):
                sha = existing["sha"]
                old = base64.b64decode(existing.get("content", "")).decode("utf-8", "replace")
                if old == content:
                    print(f"  = {repo}@{branch}:{path} already up to date")
                    continue
        except RuntimeError:
            sha = None
        body = {"message": message, "content": b64, "branch": branch}
        if sha:
            body["sha"] = sha
        gh_api("PUT", f"repos/{repo}/contents/{path}", body)
        print(f"  ✓ pushed {repo}@{branch}:{path} ({'update' if sha else 'create'})")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", help="Write availability.json to this local path")
    ap.add_argument("--push", action="store_true",
                    help="Also publish to GitHub (shamooslee/hunastay-korea main + gh-pages, path api/availability.json)")
    ap.add_argument("--repo", default="shamooslee/hunastay-korea")
    ap.add_argument("--path", default="api/availability.json")
    ap.add_argument("--input-json", help="Read a saved `notion data-sources query` JSON output instead of calling the CLI")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    try:
        if args.input_json:
            with open(args.input_json, encoding="utf-8") as f:
                payload = _parse_json_blob(f.read())
            data = payload.get("data", payload) if isinstance(payload, dict) else payload
            page = normalize_page(data)
            rows = page.get("results")
            if page.get("has_more"):
                print("  ! input JSON has_more=true; pagination is not possible with --input-json", file=sys.stderr)
        else:
            rows = fetch_all_rows()
        if not isinstance(rows, list) or not rows:
            raise SyncAbort("Notion query returned no rows (or results is not a list)")
        snapshot = build_snapshot(rows)
        problems = validate_snapshot(snapshot, rows)
        if problems:
            raise SyncAbort("; ".join(problems))
    except (SyncAbort, RuntimeError) as exc:
        print(f"ABORT: {exc}. Existing availability snapshot was NOT modified.", file=sys.stderr)
        return 2

    if not args.quiet:
        print(f"Notion board: {NOTION_DB_NAME} ({len(rows)} rows) | statusCheckedAt={snapshot['statusCheckedAt']} | generatedAt={snapshot['generatedAt']}")
        for slug, h in snapshot["homes"].items():
            print(f"  {slug:28s} {h['status']:9s} ({STATUS_KO.get(h['status'], '?')})  availableFrom={h['availableFrom']}  lastUpdated={h['lastUpdated']}")

    if args.out:
        write_local(args.out, snapshot)
        print(f"  wrote {args.out}")
    if args.push:
        msg = f"Update availability snapshot from operator status board ({snapshot['statusCheckedAt'] or 'unknown date'})"
        push_to_github(args.repo, args.path, snapshot, ["main", "gh-pages"], msg)
    if not args.out and not args.push:
        print(json.dumps(snapshot, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
