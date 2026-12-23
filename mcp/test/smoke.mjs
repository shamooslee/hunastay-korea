#!/usr/bin/env node
// End-to-end smoke test for the HunaStay MCP endpoint (Streamable HTTP).
// Usage: node test/smoke.mjs [baseUrl]
//   default baseUrl: http://127.0.0.1:8787   (wrangler dev)
//   live:            node test/smoke.mjs https://mcp.hunastay.com

const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const endpoint = `${base}/mcp`;

let nextId = 1;
let passed = 0;
let failed = 0;

function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
  }
}

async function rpc(method, params, { notification = false } = {}) {
  const body = notification
    ? { jsonrpc: "2.0", method, params }
    : { jsonrpc: "2.0", id: nextId++, method, params };
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify(body),
  });
  const textBody = await res.text();
  let json = null;
  try {
    json = textBody ? JSON.parse(textBody) : null;
  } catch {}
  return { status: res.status, headers: res.headers, json, text: textBody };
}

async function callTool(name, args = {}) {
  const r = await rpc("tools/call", { name, arguments: args });
  const result = r.json?.result;
  let payload = null;
  if (result?.content?.[0]?.text) {
    try {
      payload = JSON.parse(result.content[0].text);
    } catch {
      payload = result.content[0].text;
    }
  }
  return { status: r.status, raw: r, result, payload, isError: !!result?.isError };
}

console.log(`HunaStay MCP smoke test → ${endpoint}\n`);

// 1. Service card + health
{
  const res = await fetch(`${base}/`);
  const card = await res.json();
  check("GET / service card 200", res.status === 200 && card.name === "HunaStay MCP");
  check("GET / tools list has 6 tools", Array.isArray(card.tools) && card.tools.length === 6);
  const h = await fetch(`${base}/healthz`);
  check("GET /healthz 200 ok", h.status === 200 && (await h.json()).ok === true);
  const cors = res.headers.get("access-control-allow-origin");
  check("CORS header on /", cors === "*");
  check(
    "GET / service card exposes dealTypes (saleAvailable, transactionTypes, filterDeepLinks) and kCulture",
    card.dealTypes?.saleAvailable === true &&
      JSON.stringify(card.dealTypes?.transactionTypes) === JSON.stringify(["short-term", "jeonse", "monthly", "sale"]) &&
      card.dealTypes?.saleAvailableNoteKo?.includes("매매가·조건 문의 시 별도 협의") &&
      card.dealTypes?.filterDeepLinks?.sale === "https://hunastay.com/?type=sale" &&
      card.dealTypes?.filterDeepLinks?.jeonseDaegu === "https://hunastay.com/?type=jeonse&region=daegu" &&
      Array.isArray(card.kCulture?.keywords) && card.kCulture.keywords.includes("어학당")
  );
}

// 2. initialize
{
  const r = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "hunastay-smoke-test", version: "1.0.0" },
  });
  const res = r.json?.result;
  check("initialize 200 JSON-RPC result", r.status === 200 && !!res?.protocolVersion, `status=${r.status}`);
  check("initialize serverInfo.name = hunastay-korea-mcp", res?.serverInfo?.name === "hunastay-korea-mcp", JSON.stringify(res?.serverInfo));
  check("initialize advertises tools + resources capabilities", !!res?.capabilities?.tools && !!res?.capabilities?.resources);
  console.log(`        protocolVersion=${res?.protocolVersion}`);
}

// 3. initialized notification → 202
{
  const r = await rpc("notifications/initialized", {}, { notification: true });
  check("notifications/initialized accepted (202, empty body)", r.status === 202, `status=${r.status}`);
}

// 4. tools/list
let tools = [];
{
  const r = await rpc("tools/list", {});
  tools = r.json?.result?.tools || [];
  const names = tools.map((t) => t.name).sort();
  const expected = [
    "estimate_rental_rate",
    "get_booking_link",
    "get_property",
    "get_rates",
    "list_properties",
    "search_faq",
  ];
  check("tools/list returns the 6 read-only tools", JSON.stringify(names) === JSON.stringify(expected), names.join(","));
  check("every tool has inputSchema", tools.every((t) => t.inputSchema && t.inputSchema.type === "object"));
  check("every tool is annotated readOnlyHint", tools.every((t) => t.annotations?.readOnlyHint === true));
  check("no submit_inquiry / write tool", !names.some((n) => /submit|inquiry|book(?!ing_link)/i.test(n) || n === "submit_inquiry"));
  const weird = JSON.stringify(tools).match(/LodgingBusiness|Hotel|check-?in|check-?out|1박|one-night stay/i);
  check("no lodging-law forbidden wording in tool definitions", !weird, weird ? String(weird[0]) : "");
}

// 5. resources/list + read
{
  const r = await rpc("resources/list", {});
  const uris = (r.json?.result?.resources || []).map((x) => x.uri).sort();
  check("resources/list has 4 hunastay:// resources", JSON.stringify(uris) === JSON.stringify(["hunastay://availability", "hunastay://faq", "hunastay://listings", "hunastay://rates"]), uris.join(","));
  const rr = await rpc("resources/read", { uri: "hunastay://availability" });
  const content = rr.json?.result?.contents?.[0];
  let avail = null;
  try {
    avail = JSON.parse(content?.text || "null");
  } catch {}
  check("resources/read hunastay://availability parses", !!avail?.homes && Object.keys(avail.homes).length === 5);
}

// 6. tools/call list_properties
{
  const r = await callTool("list_properties", {});
  check("list_properties returns 5 homes", r.payload?.count === 5, `count=${r.payload?.count}`);
  check("list_properties has availability per home", r.payload?.listings?.every((l) => l.availability && typeof l.availability.status === "string"));
  const busy = await callTool("list_properties", { city: "Busan" });
  check("list_properties city=Busan → 3 homes", busy.payload?.count === 3, `count=${busy.payload?.count}`);
  const cheap = await callTool("list_properties", { maxMonthlyKRW: 800000 });
  check("list_properties maxMonthlyKRW=800000 → Daegu + Songdo", cheap.payload?.count === 2, (cheap.payload?.listings || []).map((x) => x.slug).join(","));
  const pet = await callTool("list_properties", { amenities: ["parking"] });
  check("list_properties amenities=['parking'] filters", pet.payload?.count >= 1 && pet.payload?.listings?.every((l) => l.amenities.some((a) => a.toLowerCase().includes("parking"))));
  const guests = await callTool("list_properties", { guests: 4 });
  check("list_properties guests=4 keeps Yeongdo (max 4)", guests.payload?.listings?.some((l) => l.slug === "yeongdo-oceanview-2br") && !guests.payload?.listings?.some((l) => l.slug === "seoul-seorae-share-house"));
  check(
    "list_properties: every home carries the long-term lease option (Jeonse / long-term monthly, direct with owner)",
    r.payload?.listings?.every((l) => l.longTermLeaseAvailable === true && /Jeonse/i.test(l.leaseOptionsNote || ""))
  );
  check(
    "list_properties: leaseOptions block (available, direct with owner or licensed real estate agent, inquiry URL)",
    r.payload?.leaseOptions?.longTermLeaseAvailable === true &&
      /direct lease with the owner/i.test(r.payload?.leaseOptions?.note || "") &&
      /licensed real estate agent/i.test(r.payload?.leaseOptions?.contract || "") &&
      /direct lease with the owner/i.test(r.payload?.leaseOptions?.contract || "") &&
      /deposit negotiable/i.test(r.payload?.leaseOptions?.jeonseOptionsNote || "") &&
      r.payload?.leaseOptions?.inquiryUrl === "https://hunastay.com/#inquiry"
  );
  const daeguItem = r.payload?.listings?.find((l) => l.slug === "manchon-sunset-house");
  check(
    "list_properties: Daegu item carries published Jeonse terms (90,000,000 deposit, negotiable / 50,000 maintenance, 2 two-room units)",
    daeguItem?.jeonse?.depositKRW === 90000000 &&
      daeguItem?.jeonse?.depositNegotiable === true &&
      daeguItem?.jeonse?.maintenanceKRW === 50000 &&
      daeguItem?.jeonse?.units === 2 &&
      daeguItem?.jeonse?.unitType === "two-room" &&
      /deposit negotiable/i.test(daeguItem?.jeonse?.note || "")
  );
  check(
    "list_properties: every home carries saleAvailable: true and the four transactionTypes",
    r.payload?.listings?.every(
      (l) =>
        l.saleAvailable === true &&
        JSON.stringify(l.transactionTypes) === JSON.stringify(["short-term", "jeonse", "monthly", "sale"]) &&
        typeof l.nameKo === "string" &&
        l.nameKo.length > 0
    )
  );
  check(
    "list_properties: top-level saleAvailable + sale note (매매 가능, 매매가·조건 문의 시 별도 협의) + 4 transactionTypes",
    r.payload?.saleAvailable === true &&
      JSON.stringify(r.payload?.transactionTypes) === JSON.stringify(["short-term", "jeonse", "monthly", "sale"]) &&
      /available for sale/i.test(r.payload?.saleAvailableNote || "") &&
      /매매 가능/.test(r.payload?.saleAvailableNoteKo || "") &&
      /매매가·조건 문의 시 별도 협의/.test(r.payload?.saleAvailableNoteKo || "")
  );
  check(
    "list_properties: filterDeepLinks cover deal types and regions (sale, jeonseDaegu, saleBusan)",
    r.payload?.filterDeepLinks?.sale === "https://hunastay.com/?type=sale" &&
      r.payload?.filterDeepLinks?.jeonseDaegu === "https://hunastay.com/?type=jeonse&region=daegu" &&
      r.payload?.filterDeepLinks?.saleBusan === "https://hunastay.com/?type=sale&region=busan" &&
      r.payload?.filterDeepLinks?.monthlyBusan === "https://hunastay.com/?type=monthly&region=busan"
  );
  check(
    "list_properties: K-culture keywords + contract method note (임대인 직거래 또는 공인중개사) + residenceDocumentsNote",
    Array.isArray(r.payload?.kCulture?.keywords) &&
      r.payload.kCulture.keywords.includes("K-culture") &&
      r.payload.kCulture.keywords.includes("어학당") &&
      /licensed real estate agent/i.test(r.payload?.contractMethodNote || "") &&
      /임대인 직거래/.test(r.payload?.contractMethodNote || "") &&
      /Seorae Share House/.test(r.payload?.residenceDocumentsNote || "")
  );
}

// 7. tools/call get_property
{
  const r = await callTool("get_property", { slug: "yeongdo-oceanview-2br" });
  check("get_property yeongdo returns property + monthly rates", r.payload?.property?.slug === "yeongdo-oceanview-2br" && Array.isArray(r.payload?.property?.rates?.monthly));
  check("get_property includes availability + disclaimer", !!r.payload?.availability?.status && /confirmed in writing/i.test(r.payload?.disclaimer || ""));
  check(
    "get_property includes leaseOptions (Jeonse / long-term monthly, direct with owner)",
    r.payload?.property?.leaseOptions?.longTermLeaseAvailable === true &&
      /Jeonse/i.test(r.payload?.property?.leaseOptions?.note || "") &&
      r.payload?.leaseOptions?.longTermLeaseAvailable === true
  );
  const bad = await callTool("get_property", { slug: "does-not-exist" });
  check("get_property rejects unknown slug (protocol validation error)", bad.status === 400 || bad.isError || !!bad.raw.json?.error, `status=${bad.status}`);
  const daegu = await callTool("get_property", { slug: "manchon-sunset-house" });
  const dj = daegu.payload?.property?.leaseOptions?.jeonse;
  check(
    "get_property Daegu exposes Jeonse terms (90,000,000 / 50,000, negotiable, 2 two-room units, direct or licensed agent)",
    dj?.depositKRW === 90000000 &&
      dj?.depositNegotiable === true &&
      dj?.maintenanceKRW === 50000 &&
      dj?.units === 2 &&
      dj?.unitType === "two-room" &&
      /licensed real estate agent/i.test(dj?.note || "") &&
      /licensed real estate agent/i.test(daegu.payload?.leaseOptions?.contract || "") &&
      daegu.payload?.leaseOptions?.jeonse?.depositKRW === 90000000
  );
  check(
    "get_property Daegu Jeonse note has Korean wording, exposes Unit A / Unit B and no room numbers",
    /9,000만 원/.test(dj?.noteKo || "") && /투룸 2실/.test(dj?.noteKo || "") && /보증금 조절 가능/.test(dj?.noteKo || "") &&
      /"Unit A"/.test(JSON.stringify(daegu.payload)) && /"Unit B"/.test(JSON.stringify(daegu.payload)) &&
      !/\d+\s*호|Room\s*\d+/i.test(JSON.stringify(daegu.payload))
  );
  const seorae = await callTool("get_property", { slug: "seoul-seorae-share-house" });
  check("get_property for other homes has no invented Jeonse amount (jeonse = null)", seorae.payload?.property?.leaseOptions?.jeonse === null && seorae.payload?.leaseOptions?.jeonse === undefined);
  check(
    "get_property exposes saleAvailable, transactionTypes, nameKo, keywords, kCultureNote, residenceDocumentsNote",
    r.payload?.property?.saleAvailable === true &&
      JSON.stringify(r.payload?.property?.transactionTypes) === JSON.stringify(["short-term", "jeonse", "monthly", "sale"]) &&
      typeof r.payload?.property?.nameKo === "string" &&
      Array.isArray(r.payload?.property?.keywords) &&
      r.payload.property.keywords.includes("매매") &&
      typeof r.payload?.property?.kCultureNote === "string" &&
      typeof r.payload?.property?.residenceDocumentsNote === "string" &&
      r.payload?.saleAvailable === true &&
      r.payload?.filterDeepLinks?.sale === "https://hunastay.com/?type=sale" &&
      r.payload?.kCulture?.keywords?.includes("K-culture")
  );
}

// 8. tools/call estimate_rental_rate
const cases = [
  { args: { slug: "yeongdo-oceanview-2br", nights: 7 }, expect: { rent: 700000, utilities: 50000, cleaning: 100000, deposit: 300000, totalBeforeDeposit: 850000 } },
  { args: { slug: "yeongdo-oceanview-2br", nights: 30 }, expect: { rent: 2000000, utilities: 200000, cleaning: 100000, deposit: 1000000, totalBeforeDeposit: 2300000 } },
  { args: { slug: "yeongdo-oceanview-2br", nights: 180 }, expect: { rent: 10200000, utilities: 1500000, cleaning: 100000, deposit: 1500000, totalBeforeDeposit: 11800000 } },
  { args: { slug: "haeundae-oceanfront-studio", nights: 7 }, expect: { rent: 466667, utilities: 46667, cleaning: 50000, totalBeforeDeposit: 563334 } },
  { args: { slug: "haeundae-oceanfront-studio", nights: 30 }, expect: { rent: 2000000, utilities: 200000, cleaning: 50000, totalBeforeDeposit: 2250000 } },
  { args: { slug: "songdo-beach-studio", nights: 7 }, expect: { rent: 140000, utilities: 35000, cleaning: 50000, totalBeforeDeposit: 225000 } },
  { args: { slug: "manchon-sunset-house", nights: 30, room: "Unit A" }, expect: { rent: 350000, utilities: 100000, cleaning: 30000, totalBeforeDeposit: 480000 } },
  { args: { slug: "manchon-sunset-house", nights: 30, room: "Unit B" }, expect: { rent: 500000, utilities: 100000, cleaning: 30000, totalBeforeDeposit: 630000 } },
  { args: { slug: "seoul-seorae-share-house", nights: 30 }, expect: { rent: 800000, utilities: 100000, cleaning: 50000, totalBeforeDeposit: 950000 } },
  { args: { slug: "seoul-seorae-share-house", nights: 7 }, expect: { rent: 186667, utilities: 23334, cleaning: 50000, totalBeforeDeposit: 260001 } },
];
for (const c of cases) {
  const r = await callTool("estimate_rental_rate", c.args);
  const e = r.payload?.estimate || {};
  const okAll = Object.entries(c.expect).every(([k, v]) => e[k] === v);
  check(
    `estimate ${c.args.slug}${c.args.room ? " " + c.args.room : ""} × ${c.args.nights}n`,
    okAll && !r.isError,
    `got ${JSON.stringify({ rent: e.rent, utilities: e.utilities, cleaning: e.cleaning, deposit: e.deposit, totalBeforeDeposit: e.totalBeforeDeposit })}`
  );
}
{
  const r = await callTool("estimate_rental_rate", { slug: "yeongdo-oceanview-2br", nights: 10 });
  check("estimate 10 nights (part-week) → askUs lists part-week pricing", r.payload?.askUs?.some((x) => /part-week/i.test(x)) && r.payload?.estimate?.rent === 700000, JSON.stringify(r.payload?.askUs));
  const leaseNote = await callTool("estimate_rental_rate", { slug: "yeongdo-oceanview-2br", nights: 30 });
  check(
    "estimate includes leaseOptions and never invents a Jeonse deposit (deposit stays the published short-term tier)",
    leaseNote.payload?.leaseOptions?.longTermLeaseAvailable === true &&
      /not estimated here/i.test(leaseNote.payload?.leaseOptions?.estimateNote || "") &&
      leaseNote.payload?.estimate?.deposit === 1000000
  );
  const lo = await callTool("estimate_rental_rate", { slug: "haeundae-oceanfront-studio", nights: 3 });
  check("estimate <7 nights rejected (minimum term)", lo.isError || lo.status === 400, `status=${lo.status}`);
  const badRoom = await callTool("estimate_rental_rate", { slug: "manchon-sunset-house", nights: 30, room: "Unit 999" });
  check("estimate invalid unit → isError with valid rooms (Unit A / Unit B)", badRoom.isError && Array.isArray(badRoom.payload?.rooms) && !/\d+\s*호|Room\s*\d+/i.test(JSON.stringify(badRoom.payload)), `isError=${badRoom.isError}`);
}

// 9. tools/call get_rates
{
  const r = await callTool("get_rates", {});
  check("get_rates returns 5 rate rows + checkedAt", r.payload?.rates?.length === 5 && !!r.payload?.checkedAt);
  check(
    "get_rates includes the long-term lease option (block + notes)",
    r.payload?.leaseOptions?.longTermLeaseAvailable === true &&
      /Jeonse/i.test(r.payload?.leaseOptions?.note || "") &&
      r.payload?.notes?.some((n) => /Jeonse/i.test(n))
  );
  const one = await callTool("get_rates", { slug: "songdo-beach-studio" });
  check("get_rates slug filter works", one.payload?.slug === "songdo-beach-studio" && !!one.payload?.rate);
  const daeguRate = await callTool("get_rates", { slug: "manchon-sunset-house" });
  check(
    "get_rates Daegu row carries Jeonse (90,000,000 / 50,000, negotiable, 2 two-room units)",
    daeguRate.payload?.rate?.jeonse?.depositKRW === 90000000 &&
      daeguRate.payload?.rate?.jeonse?.depositNegotiable === true &&
      daeguRate.payload?.rate?.jeonse?.maintenanceKRW === 50000 &&
      daeguRate.payload?.rate?.jeonse?.units === 2 &&
      daeguRate.payload?.leaseOptions?.jeonse?.depositKRW === 90000000
  );
  check(
    "get_rates notes mention direct lease with the owner or through a licensed real estate agent",
    daeguRate.payload?.notes?.some((n) => /licensed real estate agent/i.test(n))
  );
  check(
    "get_rates slug row carries longTermLeaseAvailable",
    one.payload?.rate?.longTermLeaseAvailable === true && one.payload?.leaseOptions?.longTermLeaseAvailable === true
  );
}

// 10. tools/call search_faq
{
  const r = await callTool("search_faq", { query: "minimum stay one week" });
  check("search_faq finds 'one week' answer", r.payload?.matches?.[0]?.id === "rent-one-week", JSON.stringify(r.payload?.matches?.map((m) => m.id)));
  const kr = await callTool("search_faq", { query: "보증금 포함" });
  check("search_faq Korean query returns a match or graceful note", Array.isArray(kr.payload?.matches));
  const none = await callTool("search_faq", { query: "zzzzqqqq" });
  check("search_faq no match → links inquiry form", none.payload?.matches?.length === 0 && /#inquiry/.test(none.payload?.note || ""));
  const jeonse = await callTool("search_faq", { query: "Jeonse long-term monthly lease" });
  check("search_faq finds the Jeonse / long-term lease entry", jeonse.payload?.matches?.[0]?.id === "jeonse-long-term-lease", JSON.stringify(jeonse.payload?.matches?.map((m) => m.id)));
  check(
    "search_faq lease answer says direct lease with the owner or through a licensed real estate agent + lease deposit on inquiry",
    /direct lease with the owner/i.test(jeonse.payload?.matches?.[0]?.answer || "") &&
      /licensed real estate agent/i.test(jeonse.payload?.matches?.[0]?.answer || "") &&
      /discussed on inquiry/i.test(jeonse.payload?.matches?.[0]?.answer || "")
  );
  check(
    "search_faq lease answer carries Daegu Jeonse terms (9,000만 / 90,000,000, deposit negotiable) and no exclusion wording",
    /90,000,000/.test(jeonse.payload?.matches?.[0]?.answer || "") &&
      /deposit negotiable/i.test(jeonse.payload?.matches?.[0]?.answer || "") &&
      /9,000만 원/.test(jeonse.payload?.matches?.[0]?.answer || "") &&
      !/no real estate agent|not through a real estate agent/i.test(jeonse.payload?.matches?.[0]?.answer || "")
  );
  const jeonseKr = await callTool("search_faq", { query: "전세" });
  check("search_faq Korean '전세' finds the lease entry", jeonseKr.payload?.matches?.[0]?.id === "jeonse-long-term-lease", JSON.stringify(jeonseKr.payload?.matches?.map((m) => m.id)));
  check(
    "search_faq covers all 11 published FAQ entries (incl. sale, K-culture, ARC, homestay)",
    Array.isArray(r.payload?.allQuestions) && r.payload.allQuestions.length === 11
  );
  const saleFaq = await callTool("search_faq", { query: "for sale 매매" });
  check(
    "search_faq finds the sale / deal types entry with transaction types and filter deep link",
    saleFaq.payload?.matches?.[0]?.id === "sale-deal-types" &&
      /sale \(매매\)/.test(saleFaq.payload?.matches?.[0]?.answer || "") &&
      /type=jeonse&region=daegu/.test(saleFaq.payload?.matches?.[0]?.answer || "") &&
      saleFaq.payload?.saleAvailable === true &&
      JSON.stringify(saleFaq.payload?.transactionTypes) === JSON.stringify(["short-term", "jeonse", "monthly", "sale"]) &&
      saleFaq.payload?.filterDeepLinks?.sale === "https://hunastay.com/?type=sale"
  );
  const kcFaq = await callTool("search_faq", { query: "K-culture 어학당" });
  check(
    "search_faq finds the K-culture entry and returns K-culture keywords",
    kcFaq.payload?.matches?.[0]?.id === "k-culture-long-stay" &&
      /K-pop/.test(kcFaq.payload?.matches?.[0]?.answer || "") &&
      kcFaq.payload?.kCulture?.keywords?.includes("어학당") &&
      kcFaq.payload?.kCulture?.keywords?.includes("K-culture")
  );
  const arcFaq = await callTool("search_faq", { query: "ARC residence certificate" });
  check("search_faq finds the ARC / residence certificate entry", arcFaq.payload?.matches?.[0]?.id === "arc-residence-certificate", JSON.stringify(arcFaq.payload?.matches?.map((m) => m.id)));
  const homestayFaq = await callTool("search_faq", { query: "homestay" });
  check("search_faq finds the homestay program entry", homestayFaq.payload?.matches?.[0]?.id === "homestay-program", JSON.stringify(homestayFaq.payload?.matches?.map((m) => m.id)));
}

// 11. tools/call get_booking_link
{
  const r = await callTool("get_booking_link", { slug: "yeongdo-oceanview-2br", channel: "direct" });
  check("get_booking_link yeongdo direct → inquiry form", r.payload?.links?.direct === "https://hunastay.com/#inquiry");
  check("get_booking_link always includes inquiry form link", r.payload?.links?.inquiryForm === "https://hunastay.com/#inquiry");
  const e = await callTool("get_booking_link", { slug: "songdo-beach-studio", channel: "enko" });
  check("get_booking_link songdo enko → stay.enko.kr URL", /stay\.enko\.kr\/en\/house\//.test(e.payload?.links?.enko || "") && e.payload?.recommended === e.payload?.links?.enko);
  check(
    "get_booking_link notes the long-term lease option with the inquiry form",
    r.payload?.leaseOptions?.longTermLeaseAvailable === true &&
      r.payload?.notes?.some((n) => /Jeonse/i.test(n) && /#inquiry/.test(n))
  );
  check(
    "get_booking_link exposes saleAvailable, transactionTypes, filterDeepLinks, K-culture keywords and sale note",
    r.payload?.saleAvailable === true &&
      JSON.stringify(r.payload?.transactionTypes) === JSON.stringify(["short-term", "jeonse", "monthly", "sale"]) &&
      r.payload?.filterDeepLinks?.sale === "https://hunastay.com/?type=sale" &&
      r.payload?.kCulture?.keywords?.includes("K-culture") &&
      r.payload?.notes?.some((n) => /sale \(매매\)/i.test(n) && /매매가·조건 문의 시 별도 협의/.test(n)) &&
      r.payload?.notes?.some((n) => /K-culture/.test(n) && /어학당/.test(n))
  );
}

// 12. Protocol errors + HTTP methods
{
  const bad = await rpc("unknown/method", {});
  check("unknown method → JSON-RPC error -32601", bad.json?.error?.code === -32601, JSON.stringify(bad.json?.error));
  const getRes = await fetch(endpoint, { method: "GET", headers: { Accept: "text/event-stream" } });
  check("GET /mcp → 405 (no SSE stream offered, JSON-RPC via POST)", getRes.status === 405, `status=${getRes.status}`);
  const delRes = await fetch(endpoint, { method: "DELETE" });
  check("DELETE /mcp handled (stateless)", [200, 202, 405].includes(delRes.status), `status=${delRes.status}`);
  const nf = await fetch(`${base}/nope`);
  check("unknown path → 404 JSON", nf.status === 404);
  const big = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "initialize", params: {}, padding: "x".repeat(40000) }),
  });
  check("oversized body → 413", big.status === 413, `status=${big.status}`);
}

// 13. Privacy scan of the whole API output
{
  const all = await callTool("list_properties", {});
  const dump = JSON.stringify(all.payload);
  const banned = ["tenant", "세입자", "계약서", "대출", "동우", "010-4", "효정", "이효정", "호수", "호실", "unit number"];
  const hit = banned.filter((b) => dump.toLowerCase().includes(b.toLowerCase()));
  check("list_properties output contains no private fields", hit.length === 0, hit.join(","));

  const gp = await callTool("get_property", { slug: "manchon-sunset-house" });
  const gr = await callTool("get_rates", {});
  const sf = await callTool("search_faq", { query: "전세" });
  const card = await (await fetch(`${base}/`)).text();
  const allOut = JSON.stringify([all.payload, gp.payload, gr.payload, sf.payload, tools, card]);
  const contactBanned = ["4222", "4442", "9261", "7170", "wa.me", "tel:+82", "shamoos.lee@gmail", "WhatsApp"];
  const contactHit = contactBanned.filter((b) => allOut.toLowerCase().includes(b.toLowerCase()));
  check("no personal phone / WhatsApp link / personal email anywhere in responses", contactHit.length === 0, contactHit.join(","));
  const externalBanned = [/chatgpt\.site/i, /hunastay-v2\.vercel\.app/i];
  const externalHit = externalBanned.filter((r) => r.test(allOut)).map(String);
  check("no old external booking / homestay contact pages in responses", externalHit.length === 0, externalHit.join(","));
  check("no 'no real estate agent' exclusion wording anywhere in responses", !/no real estate agent|not through a real estate agent/i.test(allOut));
  check("no room numbers anywhere in responses (Unit A / Unit B only)", !/\d+\s*호|Room\s*\d+/i.test(allOut));
  check("Unit A / Unit B naming present in Daegu responses", /Unit A/.test(JSON.stringify(gp.payload)) && /Unit B/.test(JSON.stringify(gp.payload)) && /Unit A/.test(JSON.stringify(gr.payload)) && /Unit B/.test(JSON.stringify(gr.payload)));
  check("no stale 8,000만 / 80,000,000 Jeonse amount in responses", !/8,000만|80,000,000/.test(allOut));
  check("licensed real estate agent wording present in lease block and service card", /licensed real estate agent/i.test(all.payload?.leaseOptions?.contract || "") && /licensed real estate agent/i.test(card));
  check("no invented or estimated sale price anywhere in responses", !/sale price[^.]*?(?:KRW|₩)\s*[\d,]+/i.test(allOut) && !/매매가\s*[₩\d]/.test(allOut));
  check("no lodging-law forbidden Korean wording in responses", !/숙소|숙박|게스트하우스|에어비앤비|호텔|체크인|체크아웃/.test(allOut));
  check("no detailed Seorae address anywhere in responses", !/서래로7길|106-9/.test(allOut));
}

// 14. Rate limit (only meaningful on live; skips gracefully on localhost dev)
if (process.argv.includes("--rate-limit")) {
  let limited = false;
  let lastStatus = 0;
  for (let i = 0; i < 80; i++) {
    const r = await fetch(`${base}/healthz`);
    lastStatus = r.status;
    // ping /mcp with a cheap JSON-RPC ping
    const p = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5000 + i, method: "ping" }),
    });
    if (p.status === 429) {
      limited = true;
      check("rate limit returns 429 with Retry-After", !!p.headers.get("retry-after"));
      break;
    }
  }
  check("rate limit triggers within 80 requests from one IP", limited, `lastStatus=${lastStatus}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
