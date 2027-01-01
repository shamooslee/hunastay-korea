#!/usr/bin/env python3
"""Turn two Notion SQL query results into build_calendar.py's --from-json input.

For the keyless hourly scheduled task (no NOTION_TOKEN): the task reads Notion
through its connector with these two queries, saves each tool result as JSON,
and runs:

  python3 mcp/scripts/notion_sql_to_json.py listings.json bookings.json > snapshot.json
  python3 mcp/scripts/build_calendar.py --from-json snapshot.json --out .

listings query (data source 755c5326-a975-4569-8005-bb032c23efb2):
  SELECT url, "슬러그", "엔코스테이 링크", "사이트노출", "운영상태",
         "date:장기계약 만료일:start", "date:장기 입주 가능일:start", "최소임대기간"
bookings query (data source 447d20f7-d690-81a7-91b4-000b0c0acbdb):
  SELECT url, "집", "date:입주일:start", "date:퇴실일:start", "상태"
"""

import json
import re
import sys

ID_RE = re.compile(r"([0-9a-f]{32})")


def page_id(url):
    m = ID_RE.search((url or "").replace("-", ""))
    return m.group(1) if m else None


def rows(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return data.get("results", data) if isinstance(data, dict) else data


def main(listings_path, bookings_path):
    listings = []
    for r in rows(listings_path):
        pid = page_id(r.get("url"))
        if not pid:
            continue
        listings.append({
            "id": pid,
            "notionSlug": r.get("슬러그"),
            "enkoUrl": r.get("엔코스테이 링크"),
            "siteExposed": r.get("사이트노출") == "__YES__",
            "opStatus": r.get("운영상태"),
            "leaseEnd": r.get("date:장기계약 만료일:start"),
            "leaseStart": r.get("date:장기 입주 가능일:start"),
            "minStay": r.get("최소임대기간"),
        })
    bookings = []
    for r in rows(bookings_path):
        homes = r.get("집") or "[]"
        homes = json.loads(homes) if isinstance(homes, str) else homes
        bookings.append({
            "id": page_id(r.get("url")),
            "homeIds": [h for h in (page_id(u) for u in homes) if h],
            "from": r.get("date:입주일:start"),
            "to": r.get("date:퇴실일:start"),
            "status": r.get("상태"),
        })
    json.dump({"listings": listings, "bookings": bookings}, sys.stdout, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
