# IndexNow — hunastay.com (배포 후 제출 준비)

이 문서와 `scripts/indexnow_submit.py`는 **배포 뒤에** 바뀐 URL을 Bing·Yandex·Seznam·Naver에
알리기 위한 준비물입니다. **이 브랜치(pickle/r09-data-indexnow)에서는 아직 전송하지 않았습니다.**
IndexNow는 URL이 실제로 라이브(HTTP 200)이고 키 파일이 확인된 뒤에만 보내야 합니다.

## 현재 상태 (2026-12-28 기준)

| 항목 | 값 |
| --- | --- |
| 키 파일 | `af828d9a4ac95b93e8ef3877fc9a6ae3.txt` (파일 내용 = `af828d9a4ac95b93e8ef3877fc9a6ae3`) — **기존 키 그대로 재사용**, 새로 만들지 않음 |
| 키 위치 | https://hunastay.com/af828d9a4ac95b93e8ef3877fc9a6ae3.txt (2026-12-21 HTTP 200 확인, `robots.txt` 마지막 줄에 주석으로 명시) |
| 엔드포인트 | `POST https://api.indexnow.org/indexnow` (`host`, `key`, `keyLocation`, `urlList`) |
| 마지막 제출 | 2026-12-21 (R-08) — `/`, 5개 집 페이지 6개 URL → HTTP 202, 재제출 200 |
| 이번 제출 대상 후보 | `sitemap.xml`의 hunastay.com URL **13개** (아래) |
| 이번 브랜치에서 전송한 것 | **없음 (0건)** — 드라이런만 실행 |

`sitemap.xml` 기준 13개 URL:
`/`, `/ja/`, `/blog/`, `/blog/seorae-village-food-guide/`, `/blog/arc-housing-documents-korea/`,
`/blog/short-term-rental-korea-guide/`, `/blog/free-first-week-checklist/`,
`/yeongdo/`, `/haeundae/`, `/songdo/`, `/daegu/`, `/seorae/`, `/about/`

필요하면 데이터 파일도 함께 보낼 수 있습니다(선택):
`https://hunastay.com/api/availability.json`, `https://hunastay.com/api/listings.json`, `https://hunastay.com/api/rates.json`

## 이번 브랜치에서 IndexNow를 위해 준비한 것

1. 키 파일 — **이미 있으므로 변경 없음** (재사용).
2. `scripts/indexnow_submit.py` — 배포 후 제출 스크립트.
   - 기본값은 **드라이런**: 키 파일·`sitemap.xml`을 읽어 보낼 JSON을 보여 주기만 하고 네트워크를 건드리지 않음.
   - `--verify`: 라이브 키 파일(HTTP 200·본문 일치)과 URL별 HTTP 200을 확인만 함.
   - `--send`: 먼저 `--verify`를 하고, 모두 통과할 때만 `api.indexnow.org`로 POST. 하나라도 200이 아니면 **아무것도 보내지 않음**.
3. 이 문서(체크리스트).

## 배포 후 실행 순서 (CEO 승인 → `gh-pages` 머지 → Pages 빌드 성공 뒤)

1. 키 파일 확인 (200 + 본문이 키와 같아야 함):
   `curl -sS -w '\n%{http_code}\n' https://hunastay.com/af828d9a4ac95b93e8ef3877fc9a6ae3.txt`
2. 새 데이터가 라이브인지 확인:
   - `curl -sS https://hunastay.com/api/availability.json` → `homes` 각 항목에 `occupancy`·`occupancyKo`가 있음
   - `curl -sS https://hunastay.com/api/listings.json` → 각 listing에 `occupancy`·`longTermLease`가 있음
   - `curl -sS https://hunastay.com/api/rates.json` → 각 rate에 `occupancy`·`occupancyKo`가 있음
3. 검증만: `python3 scripts/indexnow_submit.py --verify` → 키 파일과 13개 URL 모두 `HTTP 200`
4. 제출: `python3 scripts/indexnow_submit.py --send` → **HTTP 200(OK)** 또는 **202(Accepted, 키 검증 대기)** 이면 접수 성공.
   400(잘못된 요청)·403(키 불일치)·422(host 불일치)·429(과다 요청)가 나오면 전송하지 않거나 실패로 기록.
5. 결과(날짜·URL 수·응답 코드)를 노션 `REVENUE-001`과 `AI OFFICE 실행 기록`에 남깁니다.

## 주의

- **배포 전에는 `--send`를 실행하지 마세요.** 스크립트가 라이브 확인에 실패하면 자동으로 아무것도 보내지 않습니다.
- IndexNow 제출은 검색 엔진에 "이 URL이 바뀌었다"고 알리는 것일 뿐 **색인 반영을 보장하지 않습니다**(2026-12-21 제출도 접수만 확인).
- 매일 07:20 KST `🔄 HunaStay 공실 스냅샷 동기화` 예약 작업이 워크스페이스의
  `/workspace/hunastay-korea-mcp/scripts/sync_availability.py`로 `api/availability.json`을 다시 만들어
  `main`·`gh-pages`에 푸시합니다. 이 브랜치의 `mcp/scripts/sync_availability.py`에는 `occupancy` 필드를
  남기도록 패치해 두었으므로, **이 브랜치를 머지한 뒤에는 워크스페이스 사본에도 같은 패치를 적용**해야
  다음 날 아침 동기화가 `occupancy` 필드를 지우지 않습니다.
