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

# Occupancy (운영상태) — a second, separate public axis from 모집상태.
# Maps the Notion 운영상태 option to a code + Korean label that is shown to visitors.
# '입주 중' (occupied_long_term) means a long-term tenant is in residence.
OCCUPANCY_MAP = {
    "공실-장기 구하는 중(단기 병행)": ("vacant", "공실"),
    "장기 임대 중": ("occupied_long_term", "입주 중"),
    "장기 계약 완료-입주 대기": ("lease_signed_awaiting_move_in", "입주 대기"),
    "단기 운영": ("short_term", "단기 운영"),
    "준비중": ("preparing", "준비중"),
    "운영 안 함": ("not_operating", "운영 안 함"),
}

OCCUPANCY_LEGEND = {
    "vacant": "공실 — no tenant in residence; long-term tenant wanted, short-term rental also possible (Notion 운영상태 = 공실-장기 구하는 중(단기 병행)).",
    "occupied_long_term": "입주 중 — a long-term tenant is in residence; not open for new rentals (Notion 운영상태 = 장기 임대 중).",
    "lease_signed_awaiting_move_in": "입주 대기 — long-term lease signed, move-in pending (Notion 운영상태 = 장기 계약 완료-입주 대기).",
    "short_term": "단기 운영 — operated for short-term rentals (Notion 운영상태 = 단기 운영).",
    "preparing": "준비중 — being prepared (Notion 운영상태 = 준비중).",
    "not_operating": "운영 안 함 — not operated (Notion 운영상태 = 운영 안 함).",
    "unknown": "확인 필요 — occupancy not set in Notion.",
}

OCCUPANCY_NOTE = (
    "Occupancy is a second, separate axis from status (the operator's 모집상태). It is read from the operator's "
    "Notion 'HunaStay 매물 데이터베이스' → 운영상태 and published only as one of the public labels below. "
    "'입주 중' (occupied_long_term) means a long-term tenant is in residence — not open for new rentals. "
    "'공실' (vacant) means no tenant in residence; a long-term tenant is wanted and short-term rental is also possible. "
    "'단기 운영' (short_term) means the home is operated for short-term rentals. This is a manual snapshot, "
    "not real-time. No unit numbers, tenant details, contract dates, deposits or rents are exported here."
)


def run_notion_query() -> dict:
    """Run the Pickle notion CLI and parse its JSON envelope."""
    cmd = ["notion", "data-sources", "query", NOTION_DATA_SOURCE_ID, "--limit", "100"]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
    out = proc.stdout or ""
    if proc.returncode != 0 and not out.strip():
        raise RuntimeError(f"notion CLI failed ({proc.returncode}): {proc.stderr[:400]}")
    # The result text may be wrapped in EXTERNAL_UNTRUSTED_CONTENT markers; take the JSON object.
    start = out.find("{")
    end = out.rfind("}")
    if start == -1 or end == -1:
        raise RuntimeError("notion CLI returned no JSON")
    payload = json.loads(out[start:end + 1])
    if not payload.get("ok"):
        raise RuntimeError(f"notion CLI error: {payload.get('message')}")
    return payload.get("data", {})


def extract_public_row(row: dict) -> dict:
    """Whitelist ONLY public-status fields from a Notion row. Everything else is discarded."""
    p = row.get("properties", {}) or {}
    out = {
        "notion_name": p.get("매물명") or "",
        "notion_slug": (p.get("슬러그") or "").strip(),
        "enko_url": (p.get("엔코스테이 링크") or "").strip(),
        "recruit_status": p.get("모집상태") or "",
        "operating_status": (p.get("운영상태") or "").strip(),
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


def map_occupancy(row: dict) -> tuple[str, str]:
    """Notion 운영상태 -> (occupancy code, Korean label). Unset/unknown -> ('unknown', '확인 필요')."""
    return OCCUPANCY_MAP.get((row.get("operating_status") or "").strip(), ("unknown", "확인 필요"))


def build_snapshot(rows: list[dict], now: dt.datetime | None = None) -> dict:
    now = now or dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
    homes: dict[str, dict] = {s: {"status": "unknown", "occupancy": "unknown", "occupancyKo": "확인 필요", "availableFrom": None, "lastUpdated": None, "lastOccupancyUpdated": None} for s in SLUGS}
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
        occ_code, occ_ko = map_occupancy(row)
        homes[slug] = {
            "status": map_status(row),
            "occupancy": occ_code,
            "occupancyKo": occ_ko,
            "availableFrom": normalize_date(row.get("available_from_raw")),
            "lastUpdated": (row.get("last_edited_time") or "")[:10] or None,
            "lastOccupancyUpdated": (row.get("last_edited_time") or "")[:10] or None,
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
        "occupancyNote": OCCUPANCY_NOTE,
        "occupancyCheckedAt": max_edit[:10] if max_edit else None,
        "occupancyLegend": OCCUPANCY_LEGEND,
        "homes": homes,
    }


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

    if args.input_json:
        payload = json.load(open(args.input_json, encoding="utf-8"))
        data = payload.get("data", payload)
    else:
        data = run_notion_query()
    rows = data.get("results", [])

    snapshot = build_snapshot(rows)

    if not args.quiet:
        print(f"Notion board: {NOTION_DB_NAME} ({len(rows)} rows) | statusCheckedAt={snapshot['statusCheckedAt']} | generatedAt={snapshot['generatedAt']}")
        for slug, h in snapshot["homes"].items():
            print(f"  {slug:28s} {h['status']:9s} ({STATUS_KO.get(h['status'], '?')})  occupancy={h['occupancy']} ({h['occupancyKo']})  availableFrom={h['availableFrom']}  lastUpdated={h['lastUpdated']}")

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
