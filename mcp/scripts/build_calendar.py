#!/usr/bin/env python3
"""Build HunaStay per-home availability calendars from Notion.

Inputs (Notion, read-only except the optional "hunastay 반영" write-back):
  * "HunaStay 예약 일정"       data source 447d20f7-d690-81a7-91b4-000b0c0acbdb
      one row = one booking: 집 (relation), 입주일, 퇴실일, 상태 (확정/가예약/취소)
  * "HunaStay 매물 데이터베이스" data source 755c5326-a975-4569-8005-bb032c23efb2
      운영상태 / 장기계약 만료일 / 장기 입주 가능일 → long-term blocks,
      최소임대기간 → per-home minimum nights (default 7)

Outputs (static, public):
  * api/calendar.json            {homes: {slug: {minNights, blocked: [{from, to}]}}}
  * api/calendar/<slug>.ics      one all-day VEVENT per blocked range (iCal export)

Date convention: a block {from, to} covers the NIGHTS from `from` up to but not
including `to`. `to` is the move-out day, so the next guest may move in that day.
That matches iCal's exclusive DTEND for all-day events.

PRIVACY: only date ranges and a minimum-nights number leave this script. Guest
names, channels, prices, notes and unit numbers are never written.

Usage:
  NOTION_TOKEN=secret_xxx python3 mcp/scripts/build_calendar.py --out .
  python3 mcp/scripts/build_calendar.py --from-json snapshot.json --out .   # offline
  add --mark-reflected to set 예약 일정.'hunastay 반영' after publishing.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.request

BOOKINGS_DS = "447d20f7-d690-81a7-91b4-000b0c0acbdb"
LISTINGS_DS = "755c5326-a975-4569-8005-bb032c23efb2"
NOTION_VERSION = "2025-09-03"
KST = dt.timezone(dt.timedelta(hours=9))
DEFAULT_MIN_NIGHTS = 7
WINDOW_DAYS = 365

# Same mapping as sync_availability.py: Enko house UUID -> hunastay.com slug
ENKO_UUID_TO_SLUG = {
    "30671c90-9fea-48a7-9fe3-93012b0d3672": "yeongdo-oceanview-2br",
    "61434b2d-bb93-409d-a5eb-a5c2bea3a754": "haeundae-oceanfront-studio",
    "5a8127ca-6be9-4a99-8d7f-3cbefe84f5eb": "songdo-beach-studio",
    "73d17e67-0920-49cd-a52a-e6b5b35ab91d": "manchon-sunset-house",
    "d159ed1d-42aa-4111-9890-2587e1a04126": "seoul-seorae-share-house",
}
NOTION_SLUG_TO_SLUG = {
    "yeongdo-residence": "yeongdo-oceanview-2br",
    "haeundae-oceanfront": "haeundae-oceanfront-studio",
    "songdo-beach": "songdo-beach-studio",
    "daegu-manchon": "manchon-sunset-house",
    "seorae-sharehouse": "seoul-seorae-share-house",
}
LONG_TERM_ACTIVE = "장기 임대 중"
LONG_TERM_WAITING = "장기 계약 완료-입주 대기"
ACTIVE_BOOKING = {"확정", "가예약"}
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,60}$")


# ---------------------------------------------------------------- helpers

def parse_date(value) -> dt.date | None:
    if isinstance(value, dict):
        value = value.get("start")
    if not isinstance(value, str) or len(value) < 10:
        return None
    try:
        return dt.date.fromisoformat(value[:10])
    except ValueError:
        return None


def parse_min_nights(text) -> int:
    """'7박' -> 7, '2주' -> 14, '1개월' -> 30, '14 nights' -> 14. Anything else -> default."""
    if not isinstance(text, str) or not text.strip():
        return DEFAULT_MIN_NIGHTS
    t = text.strip().lower()
    m = re.search(r"(\d+)\s*(박|일|nights?|days?|주|weeks?|개월|달|months?)?", t)
    if not m:
        return DEFAULT_MIN_NIGHTS
    n, unit = int(m.group(1)), (m.group(2) or "박")
    if unit in ("주",) or unit.startswith("week"):
        n *= 7
    elif unit in ("개월", "달") or unit.startswith("month"):
        n *= 30
    return n if 1 <= n <= 366 else DEFAULT_MIN_NIGHTS


def site_slug(listing: dict) -> str | None:
    url = listing.get("enkoUrl") or ""
    for uuid, slug in ENKO_UUID_TO_SLUG.items():
        if uuid in url:
            return slug
    ns = (listing.get("notionSlug") or "").strip()
    if ns in NOTION_SLUG_TO_SLUG:
        return NOTION_SLUG_TO_SLUG[ns]
    return ns if SLUG_RE.match(ns or "") else None


def merge(ranges: list[tuple[dt.date, dt.date]]) -> list[tuple[dt.date, dt.date]]:
    out: list[list[dt.date]] = []
    for a, b in sorted(ranges):
        if out and a <= out[-1][1]:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


# ---------------------------------------------------------------- core

def build(listings: list[dict], bookings: list[dict], today: dt.date) -> dict:
    """Pure function: normalized Notion rows -> calendar.json payload."""
    horizon = today + dt.timedelta(days=WINDOW_DAYS)
    by_id: dict[str, str] = {}
    homes: dict[str, dict] = {}
    raw: dict[str, list] = {}

    for li in listings:
        if not li.get("siteExposed"):
            continue
        slug = site_slug(li)
        if not slug or slug in homes:
            continue
        by_id[li["id"].replace("-", "")] = slug
        homes[slug] = {"minNights": parse_min_nights(li.get("minStay"))}
        raw[slug] = []
        op = li.get("opStatus") or ""
        lease_end = parse_date(li.get("leaseEnd"))
        lease_start = parse_date(li.get("leaseStart"))
        if op == LONG_TERM_ACTIVE:
            raw[slug].append((today, lease_end or horizon))
        elif op == LONG_TERM_WAITING:
            raw[slug].append((lease_start or today, lease_end or horizon))
        elif lease_start:  # vacant, long-term tenant found: short stays only before this day
            raw[slug].append((lease_start, lease_end or horizon))

    for bk in bookings:
        if (bk.get("status") or "") not in ACTIVE_BOOKING:
            continue
        a, b = parse_date(bk.get("from")), parse_date(bk.get("to"))
        if not a or not b or b <= a:
            continue
        for hid in bk.get("homeIds") or []:
            slug = by_id.get(hid.replace("-", ""))
            if slug:
                raw[slug].append((a, b))

    for slug, ranges in raw.items():
        clipped = [(max(a, today), min(b, horizon)) for a, b in ranges if b > today and a < horizon]
        homes[slug]["blocked"] = [
            {"from": a.isoformat(), "to": b.isoformat()} for a, b in merge(clipped) if b > a
        ]

    return {
        "schemaVersion": 1,
        "generatedAt": dt.datetime.now(KST).isoformat(timespec="seconds"),
        "windowStart": today.isoformat(),
        "windowEnd": horizon.isoformat(),
        "defaultMinNights": DEFAULT_MIN_NIGHTS,
        "dateConvention": "Each block covers the nights from `from` up to but not including `to`. `to` is the move-out day; a new move-in that day is fine.",
        "sourceNote": "Built automatically from the HunaStay booking records. Not a real-time guarantee: availability and the full price are confirmed in writing before payment via https://hunastay.com/#inquiry.",
        "privacyNote": "Only blocked date ranges and a minimum stay per home are published.",
        "homes": dict(sorted(homes.items())),
    }


def to_ics(slug: str, home: dict, stamp: str) -> str:
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HunaStay//Availability//EN",
        "CALSCALE:GREGORIAN", "METHOD:PUBLISH", f"X-WR-CALNAME:HunaStay {slug}",
    ]
    for blk in home.get("blocked", []):
        a, b = blk["from"].replace("-", ""), blk["to"].replace("-", "")
        lines += [
            "BEGIN:VEVENT", f"UID:{slug}-{a}-{b}@hunastay.com", f"DTSTAMP:{stamp}",
            f"DTSTART;VALUE=DATE:{a}", f"DTEND;VALUE=DATE:{b}",
            "SUMMARY:Not available", "TRANSP:OPAQUE", "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def write_outputs(payload: dict, out_dir: str) -> list[str]:
    api = os.path.join(out_dir, "api")
    cal = os.path.join(api, "calendar")
    os.makedirs(cal, exist_ok=True)
    written = []
    path = os.path.join(api, "calendar.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    written.append(path)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    for slug, home in payload["homes"].items():
        p = os.path.join(cal, f"{slug}.ics")
        with open(p, "w", encoding="utf-8", newline="") as f:
            f.write(to_ics(slug, home, stamp))
        written.append(p)
    return written


# ---------------------------------------------------------------- Notion API

def _notion(method: str, path: str, token: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"https://api.notion.com/v1/{path}", method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Notion-Version": NOTION_VERSION,
                 "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())


def _query_all(ds: str, token: str) -> list[dict]:
    rows, cursor = [], None
    while True:
        body = {"page_size": 100}
        if cursor:
            body["start_cursor"] = cursor
        res = _notion("POST", f"data_sources/{ds}/query", token, body)
        rows += res.get("results", [])
        if not res.get("has_more"):
            return rows
        cursor = res.get("next_cursor")


def _prop(props: dict, name: str):
    p = props.get(name) or {}
    t = p.get("type")
    if t in ("title", "rich_text"):
        return "".join(x.get("plain_text", "") for x in p.get(t) or [])
    if t == "select":
        return (p.get("select") or {}).get("name")
    if t == "checkbox":
        return bool(p.get("checkbox"))
    if t == "url":
        return p.get("url")
    if t == "date":
        return (p.get("date") or {}).get("start")
    if t == "relation":
        return [x.get("id") for x in p.get("relation") or []]
    return None


def fetch_notion(token: str) -> tuple[list[dict], list[dict]]:
    listings = []
    for row in _query_all(LISTINGS_DS, token):
        pr = row.get("properties", {})
        listings.append({
            "id": row["id"], "notionSlug": _prop(pr, "슬러그"), "enkoUrl": _prop(pr, "엔코스테이 링크"),
            "siteExposed": _prop(pr, "사이트노출"), "opStatus": _prop(pr, "운영상태"),
            "leaseEnd": _prop(pr, "장기계약 만료일"), "leaseStart": _prop(pr, "장기 입주 가능일"),
            "minStay": _prop(pr, "최소임대기간"),
        })
    bookings = []
    for row in _query_all(BOOKINGS_DS, token):
        pr = row.get("properties", {})
        bookings.append({
            "id": row["id"], "homeIds": _prop(pr, "집") or [], "from": _prop(pr, "입주일"),
            "to": _prop(pr, "퇴실일"), "status": _prop(pr, "상태"), "reflected": _prop(pr, "hunastay 반영"),
        })
    return listings, bookings


def mark_reflected(token: str, listings: list[dict], bookings: list[dict]) -> int:
    """After publishing: set 'hunastay 반영' so the operator sees the site is done."""
    on_site = {li["id"].replace("-", "") for li in listings if li.get("siteExposed") and site_slug(li)}
    changed = 0
    for bk in bookings:
        hits = any(h.replace("-", "") in on_site for h in bk.get("homeIds") or [])
        want = ("반영" if bk.get("status") in ACTIVE_BOOKING else "해당 없음") if hits else "해당 없음"
        if bk.get("reflected") != want:
            _notion("PATCH", f"pages/{bk['id']}", token,
                    {"properties": {"hunastay 반영": {"select": {"name": want}}}})
            changed += 1
    return changed


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=".", help="site root (writes api/calendar.json and api/calendar/*.ics)")
    ap.add_argument("--from-json", help="offline input: {listings: [...], bookings: [...]} in normalized form")
    ap.add_argument("--today", help="override today (YYYY-MM-DD, KST)")
    ap.add_argument("--mark-reflected", action="store_true", help="write 'hunastay 반영' back to Notion")
    a = ap.parse_args()

    today = dt.date.fromisoformat(a.today) if a.today else dt.datetime.now(KST).date()
    token = os.environ.get("NOTION_TOKEN", "")
    if a.from_json:
        with open(a.from_json, encoding="utf-8") as f:
            data = json.load(f)
        listings, bookings = data["listings"], data["bookings"]
    else:
        if not token:
            print("NOTION_TOKEN is not set", file=sys.stderr)
            return 2
        listings, bookings = fetch_notion(token)

    payload = build(listings, bookings, today)
    for p in write_outputs(payload, a.out):
        print("wrote", p)
    if a.mark_reflected:
        if not token:
            print("--mark-reflected needs NOTION_TOKEN", file=sys.stderr)
            return 2
        print("hunastay 반영 updated:", mark_reflected(token, listings, bookings))
    return 0


if __name__ == "__main__":
    sys.exit(main())
