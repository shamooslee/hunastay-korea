# HunaStay Guest Guide — DESIGN.md

> **상태**: 확정 (2026-12-22) · 선택 스타일: 코스탈 미니멀

모든 HunaStay 입주 안내 페이지(`/guide/`, `/guide/yeongdo/`, `/guide/haeundae/`, `/guide/songdo/`, `/guide/daegu/`, `/guide/seorae/`)가 따르는 단일 디자인 시스템 기준서다.

---

## 1. 원칙 (Core Principles)

1. **절제된 일관성** — 모든 아이콘·배지·버튼은 한 가지 굵기(`1.8px`)와 한 가지 색조 체계(`#0d4f63` 바다 틸 중심)만 쓴다.
2. **이모지 금지** — OS별 색·굵기가 다른 유니코드 이모지(`🔍`, `🔑`, `🚕` 등)는 UI 요소에 쓰지 않는다. 모든 아이콘은 인라인 SVG 라인 아이콘(`stroke="currentColor"`, `fill="none"`)으로 통일한다.
3. **모바일 우선 + 스캔 가능성** — 한 화면에 긴 표·문단을 쌓지 않는다. 상단 **아이콘 탭** + **한 줄 요약 아코디언** + 하단 **고정 네비게이션**으로 필요한 순간 바로 열어 보게 한다.
4. **외국인·국내 단기임대 동시 대응** — 상단 **KO/EN 전환**, **원탭 주소 복사**, **택시 기사님용 큰 글씨 카드**, **전체 검색**, **링크 복사**를 기본 기능으로 포함한다.
5. **보안·용어 준수** —
   - `<meta name="robots" content="noindex, nofollow, noarchive" />` 필수
   - 도어락 비밀번호·Wi-Fi 비밀번호는 페이지에 직접 기재하지 않는다(입실 당일 개별 전송).
   - 업종 용어는 `숙박 / 호텔 / 체크인` 대신 `단기임대 / 입주 / 입실 / 퇴실`을 사용한다.

---

## 2. 컬러 토큰 (Color Tokens)

| Token | Value | 용도 |
| --- | --- | --- |
| `--ink` | `#10222b` | 본문·제목 기본 텍스트 |
| `--ink-soft` | `#4d6069` | 보조 설명·부제·탭 비활성 |
| `--sand` | `#f6f1ea` | 전체 배경 (따뜻한 뉴트럴) |
| `--white` | `#fffdfa` | 카드·헤더 표면 |
| `--line` | `#ded6ca` | 1px 헤어라인 테두리·구분선 |
| `--sea` | `#0d4f63` | 브랜드 프라이머리 (버튼·활성 탭·아이콘·하단바) |
| `--sea-dark` | `#093a49` | 호버·강조 텍스트 |
| `--sea-2` | `#e6f0f3` | 프라이머리 연한 배경 (필·아이콘 박스·안내 콜아웃) |
| `--warn` / `--warn-bg` | `#8a5a18` / `#fdf4e3` | 주의·체크리스트·하우스 룰 아이콘 강조 |
| `--red` / `--red-bg` | `#a62b2b` / `#fdeeee` | 긴급 연락(119/112) 아이콘·콜아웃 전용 |

> **금지**: 원색 파랑/노랑/초록/주황 등 시스템 토큰 밖의 색을 카드나 아이콘에 임의로 넣지 않는다.

---

## 3. 타이포그래피 (Typography)

- **Font Stack**: `"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Helvetica Neue", Arial, sans-serif`
  - Pretendard dynamic subset CDN 로드 (Windows/macOS/iOS 굵기 균일화)
- **Scale & Weight**:
  - Hero Title (`h1`): `30px` (모바일 `24px`), `font-weight: 700`, `letter-spacing: -0.025em`
  - Hero Subtitle (`.sub`): `0.72em`, `font-weight: 400`, `--ink-soft`
  - Eyebrow: `11px`, `font-weight: 700`, uppercase, `letter-spacing: 0.14em`, `--sea`
  - Accordion Title: `15px`, `font-weight: 700`, `--ink`
  - Accordion Preview: `13px`, `--ink-soft`, 1줄 말줄임(`ellipsis`)
  - Body Copy: `14px`, `line-height: 1.62`
  - Pills / Buttons / Nav: `12~13px`, `font-weight: 600`

---

## 4. 간격·곡률·그림자 (Layout, Radius & Elevation)

- **최대 폭**: `960px` (`padding: 0 18px`)
- **Border Radius**:
  - `--radius-lg`: `20px` (히어로 카드)
  - `--radius-md`: `16px` (퀵 액션·아코디언 카드)
  - `--radius-sm`: `12px` (내부 미니 카드·콜아웃·검색창)
  - Pill / Button / Tab: `999px`
- **Elevation**: `0 6px 24px rgba(16,34,43,.05)` (히어로), `0 2px 8px rgba(16,34,43,.025)` (카드)
- **Breakpoint**: `max-width: 720px` (히어로 1열·사진 상단 배치, 아코디언 본문 좌측 패딩 축소)

---

## 5. 아이콘 시스템 (Icon System)

- **규격**: Lucide 스타일 `24x24` `viewBox="0 0 24 24"` 인라인 SVG `<symbol>` 스프라이트
- **선 스타일**: `fill="none"`, `stroke="currentColor"`, `stroke-width="1.8"`, `stroke-linecap="round"`, `stroke-linejoin="round"`
- **크기 3단계**:
  - `.i-sm`: `15px` (상단 버튼·탭·링크 보조)
  - `.i`: `18px` (아코디언 아이콘·하단 네비)
  - `.i-lg`: `20px` (퀵 액션 4종)
- **컨테이너**: 아코디언 아이콘 박스는 `36×36px`, `border-radius: 11px`, 기본 `--sea-2`/`--sea` (주의 `--warn-bg`/`--warn`, 긴급 `--red-bg`/`--red`).

---

## 6. 컴포넌트 구조 (Page Structure)

1. **Sticky Topbar**: 브랜드(`HunaStay · 집 이름`) | `검색` · `링크 복사` · `EN/KO`
2. **Hero Card**: 대표 사진 + 집 이름 + 1~2줄 소개 + 핵심 스펙 필(면적·층·인원·침구·입퇴실)
3. **4 Quick Actions**: `주소 복사` · `택시 카드` · `Google 지도` · `문의` (Inquiry → `https://hunastay.com/#inquiry`)
4. **Legend**: 비공개 안내 + `점선 회색`(기본값) 범례
5. **Icon Tabs + Expand/Collapse**: `도착` · `집 안` · `주변` · `퇴실` · `연락·비상`
6. **Accordion Cards**: 아이콘 + 제목 + 1줄 요약 + chevron (`▾`). 클릭 시 상세 내용·링크·체크리스트 표시
7. **Bottom Fixed Nav**: 5탭 동기화 (모바일 엄지 조작)
8. **Taxi Card Modal**: 전체화면 고대비 큰 글씨 한국어 주소 + 복사/닫기

---

## 7. 콘텐츠 표준 섹션 (단기임대 기준)

- **도착**: 주소·단지 정보(관리사무소 번호 제외), 출입·도어락(보안 안내), 대중교통, 주차, **입실 직후 체크리스트(보증금 보호 사진 기록)**
- **집 안**: Wi-Fi(개별 전송), 공간·어메니티, 보일러·온수·차단기, 세탁기·주방·가전, 쓰레기·분리수거(종량제·음식물·재활용), **소모품 제공 범위**, 하우스 룰
- **주변**: 편의점·마트, 주요 기관·명소(지도 링크), HunaStay 참고 링크
- **퇴실**: 퇴실 체크리스트(11시·정리·잠금·알림), **퇴실 점검 & 보증금 반환**
- **연락·비상**: 3단계 순서(119/112 → 누수·정전·출입 불가 → 일반 문의)

---

## 8. 배포·관리 규칙

- `DESIGN.md`는 `main` 브랜치(`/guide/DESIGN.md`)에만 두고 정적 공개 경로(`gh-pages`)에는 HTML만 반영한다.
- 5곳을 수정할 때는 항상 이 `DESIGN.md`의 CSS 토큰·SVG 스프라이트·마크업 구조를 그대로 복제해 집별 데이터만 교체한다.
