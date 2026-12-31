# hunastay-korea-mcp

Read-only **Model Context Protocol (MCP)** server for **HunaStay** — a furnished short-term and monthly rental operator in Korea (Busan · Daegu · Seoul).

- **Endpoint:** `https://mcp.hunastay.com/mcp` (Streamable HTTP, stateless, no authentication, read-only)
- **Service card:** `https://mcp.hunastay.com/` (or `/.well-known/mcp.json`)
- **Runtime:** Cloudflare Worker (free plan), deployed with Wrangler 4
- **Data:** public static JSON on `hunastay.com` (no Notion token ever lives in the Worker)

> HunaStay is a rental business, not a hotel or tourist lodging. Texts avoid `LodgingBusiness`, `Hotel`, `check-in/out`, `1박`; the MCP server advertises `short-term rental` / `move-in` / `move-out`.
>
> **Deal types (added 2026-12-23; v1.3.0):** every home is offered for four deal types — **short-term rental** (단기임대 · 한달살기, 7 nights–12 months), **monthly lease** (월세), **Jeonse** (전세, lump-sum deposit lease) and **sale** (매매). All five homes are available for sale (`saleAvailable: true` — 매매 가능, 매매가·조건 문의 시 별도 협의); sale price and detailed terms are discussed on inquiry and no sale price is published. Both **direct with the owner (임대인 직거래)** and **through a licensed real estate agent** are available. Tools that describe a home, its deal types or a booking link return `transactionTypes`, `saleAvailable`, `saleAvailableNote` / `saleAvailableNoteKo`, `contractMethodNote`, `filterDeepLinks` (home-page deep links such as `?type=jeonse&region=daegu`) and K-culture keywords (K-pop, K-drama, K-beauty, K-food, Korean language school 어학당, exchange students, working holiday Korea 워킹홀리데이, digital nomad Busan). `search_faq` covers all 11 published FAQ entries (including sale / deal types, K-culture, ARC address registration and homestay).
>
> **Room numbers removed (v1.3.1, 2026-12-23):** Daegu Manchon Sunset House's two private rooms are published only as **Unit A** (lower price) and **Unit B** — room numbers are never exposed on the site, in the API, in `llms.txt` or by this server.
>
> **Personal contact details removed (v1.3.2, 2026-12-24):** the operator's mobile number, WhatsApp link and personal email are no longer published anywhere on the site, API, `llms.txt` or this server. Every inquiry link points to `https://hunastay.com/#inquiry`, and the published email is `thewidekorea@gmail.com`. `get_booking_link` returns `contact: { email, inquiryForm, website }` with no phone field. **External contact pages removed (v1.3.3, 2026-12-24):** the two remaining external contact pages (the old ChatGPT Sites Yeongdo booking page and the Vercel `hunastay-v2` homestay page) were removed from the site, API, `llms.txt` and this server; `get_booking_link` now returns `https://hunastay.com/#inquiry` as `links.direct` for every home (Yeongdo included), and the homestay link points to `https://hunastay.com/#homestay`.
>
> **Long-term lease (added 2026-12-23):** all five homes are also available for a **long-term monthly lease** or **Jeonse** (lump-sum deposit lease) — **both direct lease with the owner (임대인 직거래) and lease through a licensed real estate agent** are available. Lease deposit, lease period and monthly rent are **discussed on inquiry** — the server never estimates or invents them. Every tool that describes a home or its rates returns a `leaseOptions` block (`longTermLeaseAvailable: true`, the lease note, `contract`, `estimateNote`, `jeonseOptionsNote`, `inquiryUrl`), and `search_faq` includes the published Jeonse FAQ entry. **Daegu Manchon Sunset House** (slug `manchon-sunset-house`) also publishes Jeonse terms: **KRW 90,000,000 deposit (deposit negotiable) / KRW 50,000 monthly maintenance fee, 2 two-room units** (room numbers are never exposed).

**Repository:** the working copy lives in Pickle's workspace (`hunastay-korea-mcp/`); a versioned mirror is published at `shamooslee/hunastay-korea` under `mcp/` (GitHub app lacked `createRepository`, so a dedicated repo could not be created).

## MCP tools (6, all read-only)

| Tool | Input | What it returns |
|---|---|---|
| `list_properties` | `city?`, `guests?`, `maxMonthlyKRW?`, `minNights?`, `amenities?[]`, `availableOnly?` | Filtered summaries: monthly/weekly from prices, capacity, amenities, availability status, links, `nameKo`, `saleAvailable`, `transactionTypes`, long-term lease option (`longTermLeaseAvailable`, `leaseOptionsNote`); top-level `transactionTypes`, `transactionTypesKo`, `saleAvailableNote`, `saleAvailableNoteKo`, `contractMethodNote`, `filterDeepLinks`, `kCulture`, `residenceDocumentsNote` |
| `get_property` | `slug` | Full facts, rates, rooms (Daegu: Unit A / Unit B), description, image, `nameKo`, `keywords`, `kCultureNote`, `residenceDocumentsNote`, `saleAvailable`, `transactionTypes`, booking links, availability, lease options; top-level `filterDeepLinks`, `kCulture` |
| `estimate_rental_rate` | `slug`, `nights` (≥7), `room?` (`Unit A` / `Unit B`) | Rent, utilities, cleaning, deposit, total before deposit, calculation basis, `askUs` for unpublished items; `leaseOptions` notes that Jeonse / long-term lease is not estimated |
| `get_rates` | `slug?` | Published rate table (all 5 or one) + `checkedAt` + `leaseOptions` (and the lease note in `notes`) |
| `search_faq` | `query` | Best-matching entries from the 11 published FAQ items (incl. Jeonse / long-term lease, sale / deal types, K-culture, ARC address registration, homestay) + `transactionTypes`, `saleAvailable`, `filterDeepLinks`, `kCulture` |
| `get_booking_link` | `slug`, `channel?` (`enko` \| `direct` \| `any`) | Enko listing URL, direct inquiry form `https://hunastay.com/#inquiry` (also `links.direct` for Yeongdo since v1.3.3), lease / sale notes, `transactionTypes`, `saleAvailable`, `filterDeepLinks`, `kCulture` |

Resources (optional): `hunastay://listings`, `hunastay://rates`, `hunastay://availability`, `hunastay://faq`.

**No write tool exists in v1.** There is no `submit_inquiry`; whenever an inquiry is needed the server returns `https://hunastay.com/#inquiry`.

## Data sources

| Data | Live URL | Bundled fallback |
|---|---|---|
| Listings | `https://hunastay.com/api/listings.json` | `src/data/listings.json` |
| Rates | `https://hunastay.com/api/rates.json` | `src/data/rates.json` |
| Availability | `https://hunastay.com/api/availability.json` | `src/data/availability.json` |
| FAQ | parsed from `https://hunastay.com/` | `src/data/faq.json` |

The Worker fetches the live JSON with a 5-minute in-isolate cache and small timeout, validates the shape, and falls back to the bundled copy on any failure. `availability` lives as a static snapshot on GitHub Pages — **never** fetched from Notion inside the Worker.

### Availability snapshot (Notion → JSON)

`scripts/sync_availability.py` reads the operator's Notion board **"HunaStay 매물 데이터베이스"** (`data source 755c5326-a975-4569-8005-bb032c23efb2`) via the Pickle `notion` CLI and keeps **only** these public fields:

- `모집상태` (모집중 / 마감 / 준비중) → `available` / `occupied` / `preparing`
- `사이트노출` (checkbox) → unchecked becomes `unlisted`
- `엔코스테이 링크` (mapped to the hunastay.com slug by Enko house UUID)
- an optional date property (`입주가능일` etc.) → `availableFrom` (none exists today → `null` = "ask us")
- row `last_edited_time` → `lastUpdated`

Everything else (deposits, rents, tenants, contracts, debt, unit numbers, …) is discarded before anything is written.

```bash
# write the snapshot into the Worker's bundled data
python3 scripts/sync_availability.py --out src/data/availability.json --push
# --push updates shamooslee/hunastay-korea main + gh-pages at api/availability.json (GitHub Pages)
```

The snapshot is labelled **manual, not real-time** (`source`, `sourceNote`, `statusCheckedAt`). It is meant to be re-run by a scheduled action (daily) and followed by `wrangler deploy` when the bundled fallback should change too.

## Rate estimation rules (as published)

- Yeongdo: fixed weekly rate (KRW 700,000 + 50,000 maintenance; 70,000 Jun–Sep & Dec–Feb); monthly tiers 1–5 months (2,000,000 + 200,000; 280,000 peak) and 6–12 months (1,700,000 + 250,000); deposit tiers 1–3 weeks 300,000 / 1–5 months 1,000,000 / 6–12 months 1,500,000; cleaning 100,000 at move-out.
- Other homes: priced per night from the 30-night rent — rent ÷ 30 per night (utilities rounded up to match the published 7-night quotes, e.g. 100,000 ÷ 30 × 7 = 23,334). Cleaning 50,000 (Manchon 30,000) at move-out. Deposit: none on Enko; direct contract → "ask us".
- Anything not published (part-week pricing on Yeongdo, partial-month amounts, direct-contract deposits, partial-week deposit tiers) is returned as `null`/notes + listed in `askUs` — never invented.
- Jeonse (lump-sum deposit lease) and long-term monthly lease figures are never calculated: lease deposit and terms are discussed on inquiry (`https://hunastay.com/#inquiry`). The estimator only covers the published short-term and monthly rental rates.

## Long-term lease fields (bundled JSON + live API)

`api/listings.json` and `api/rates.json` carry `longTermLeaseAvailable: true`, `leaseOptionsNote` and `leaseOptionsCheckedAt: "2026-12-23"` (per home on listings and on each rate row). The bundled copies in `src/data/` are refreshed from the live API so the fallback matches.

## Deal types, sale and K-culture fields (v1.3.0)

`src/data/listings.json` is a byte copy of live `https://hunastay.com/api/listings.json` (4 transaction types `short-term` / `jeonse` / `monthly` / `sale`, `saleAvailable: true`, `saleAvailableNote`, `transactionTypesKo`, `transactionTypesAliases`, `contractMethodNote`, `filterDeepLinks`, `kCulture`, `residenceDocumentsNote`, `inquiryNote`, per-home `nameKo`, `keywords`, `kCultureNote`). `src/data/faq.json` mirrors all 11 FAQ entries on `hunastay.com`. Nothing estimates a sale price or a lease deposit.

## Defenses (free plan: 100k requests/day)

- IP-based fixed-window rate limit: **60 requests / minute per `CF-Connecting-IP`** (`429` + `Retry-After`), plus a per-isolate global cap (30,000/min).
- Request body cap **32 KB** (`413`), method allowlist (`POST` only on `/mcp`; `GET`/`DELETE` → `405` with `Allow: POST, OPTIONS` per MCP Streamable HTTP spec for stateless servers).
- No input is stored or logged; no personal data accepted.

## Develop / deploy

```bash
npm install
npx wrangler dev            # http://127.0.0.1:8787
node test/smoke.mjs         # checks against localhost
node test/smoke.mjs https://mcp.hunastay.com
```

Deploy needs a Cloudflare API token with **Workers Scripts: Edit** (account) and **Workers Routes: Edit** (zone `hunastay.com`) — stored in the vault as `CLOUDFLARE_API_TOKEN`:

```bash
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" CLOUDFLARE_ACCOUNT_ID=a1cf82d16fcb85ffbcbfadb743e7fbfb npx wrangler deploy
```

`wrangler.jsonc` binds the custom domain `mcp.hunastay.com` to the Worker (`workers_dev` off).

## Add to an AI client

- **Claude (custom connector):** Settings → Connectors → Add custom connector → URL `https://mcp.hunastay.com/mcp` (no auth).
- **ChatGPT (custom MCP):** add a custom MCP server with URL `https://mcp.hunastay.com/mcp`.
- **MCP Inspector / clients:** `npx @modelcontextprotocol/inspector https://mcp.hunastay.com/mcp` (Streamable HTTP).

## Files

```
src/worker.js            Cloudflare Worker fetch handler: routing, CORS, rate limit, service card
src/mcp.js               McpServer definition: 6 tools + 4 resources, zod input schemas
src/data.js              live JSON fetch + validation + bundled fallback + availability merge
src/lib/estimate.js      estimate_rental_rate calculations
src/lib/faq.js           search_faq keyword scoring
src/data/*.json          bundled fallback data (public)
scripts/sync_availability.py   Notion status board → availability.json (whitelist-only)
test/smoke.mjs           end-to-end MCP smoke test (JSON-RPC over Streamable HTTP)
```

## Availability calendar (added 2026-12-31)

Per-home date calendars on the five home pages (`#availability`), built from Notion:

- **Input:** Notion "HunaStay 예약 일정" (one row per booking: 집, 입주일, 퇴실일, 상태) plus the listings board (운영상태 / 장기계약 만료일 / 장기 입주 가능일 for long-term blocks, 최소임대기간 for the minimum stay; empty → 7 nights).
- **Build:** `scripts/build_calendar.py` writes `api/calendar.json` and `api/calendar/<slug>.ics` (iCal export per home). Only blocked date ranges and the minimum stay are published.
- **Schedule:** `.github/workflows/calendar-sync.yml` runs every 30 minutes with the `NOTION_TOKEN` secret, commits to `gh-pages` only when dates change, then marks `hunastay 반영` in Notion.
- **Front end:** `assets/calendar.js` + `assets/calendar.css`; choosing dates links to `/?home=…&movein=…&moveout=…#inquiry`, which pre-fills the inquiry form.
