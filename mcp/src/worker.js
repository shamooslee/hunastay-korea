// HunaStay MCP — Cloudflare Worker (Streamable HTTP, stateless, read-only, no authentication).
//
//   POST /mcp                 MCP JSON-RPC endpoint (Streamable HTTP)
//   GET  /                    Service card (JSON): endpoint, tools, resources, data sources
//   GET  /.well-known/mcp.json  Same service card
//   GET  /healthz             Health check
//   GET  /robots.txt          Allow all
//
// Defenses (the Worker free plan allows 100k requests/day):
//   * IP-based fixed-window rate limit (60 requests/minute per CF-Connecting-IP) + per-isolate global cap
//   * Request body limit 32 KB (413)
//   * Method allowlist, JSON-RPC handled by the official MCP TypeScript SDK transport
//   * No write tools; no personal data is accepted, stored or proxied

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer, SERVER_NAME, SERVER_VERSION, SLUGS, LEASE_OPTIONS_NOTE, LEASE_ESTIMATE_NOTE, JEONSE_OPTIONS_NOTE, SALE_AVAILABLE_NOTE, SALE_AVAILABLE_NOTE_KO, TRANSACTION_TYPES, TRANSACTION_TYPES_KO, K_CULTURE_DEFAULT } from "./mcp.js";
import { loadData, DEFAULT_URLS } from "./data.js";

const MAX_BODY_BYTES = 32 * 1024;
const RL_WINDOW_MS = 60 * 1000;
const RL_MAX_PER_IP = 60; // requests per minute per IP
const RL_MAX_GLOBAL = 30000; // per-isolate safety cap per minute (free plan is 100k/day)

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

const BASE_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

// ---- in-isolate rate limiter (approximate; per Worker isolate) ----
const ipWindows = new Map(); // ip -> { start, count }
let globalWindow = { start: 0, count: 0 };

function clientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function checkRateLimit(ip) {
  const now = Date.now();

  if (now - globalWindow.start >= RL_WINDOW_MS) globalWindow = { start: now, count: 0 };
  globalWindow.count++;
  if (globalWindow.count > RL_MAX_GLOBAL) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((globalWindow.start + RL_WINDOW_MS - now) / 1000)) };
  }

  let entry = ipWindows.get(ip);
  if (!entry || now - entry.start >= RL_WINDOW_MS) {
    entry = { start: now, count: 0 };
    ipWindows.set(ip, entry);
  }
  entry.count++;

  if (ipWindows.size > 5000) {
    for (const [k, v] of ipWindows) {
      if (now - v.start >= RL_WINDOW_MS) ipWindows.delete(k);
    }
    // still oversized (pathological): clear oldest half
    if (ipWindows.size > 10000) ipWindows.clear();
  }

  if (entry.count > RL_MAX_PER_IP) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((entry.start + RL_WINDOW_MS - now) / 1000)) };
  }
  return { allowed: true, remaining: RL_MAX_PER_IP - entry.count };
}

// ---- response helpers ----
function withCors(response) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function json(body, status = 200, extraHeaders = {}) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    ...CORS_HEADERS,
    ...BASE_SECURITY_HEADERS,
    ...extraHeaders,
  };
  return new Response(JSON.stringify(body, null, 2), { status, headers });
}

function text(body, status = 200, extraHeaders = {}) {
  const headers = { "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS, ...BASE_SECURITY_HEADERS, ...extraHeaders };
  return new Response(body, { status, headers });
}

function serviceInfo(env) {
  return {
    name: "HunaStay MCP",
    description:
      "Read-only Model Context Protocol server for HunaStay — a furnished short-term and monthly rental operator in Korea (Busan, Daegu, Seoul). Rentals from 7 nights to 12 months; not a hotel or tourist lodging. Every home is offered for four deal types — short-term rental (단기임대), monthly lease (월세), Jeonse (전세, lump-sum deposit lease) and sale (매매) — direct with the owner (임대인 직거래) or through a licensed real estate agent. All five homes are also available for sale (매매): sale price and detailed terms are discussed on inquiry and no sale price is published. Lease deposit and terms are discussed on inquiry. Daegu Manchon Sunset House has published Jeonse terms (KRW 90,000,000 deposit, negotiable / KRW 50,000 monthly maintenance fee, 2 two-room units). A furnished Korea base for K-culture and long-term living: K-pop, K-drama, K-beauty, K-food, Korean language school (어학당), exchange students, working holiday Korea (워킹홀리데이) and digital nomad Busan.",
    server: { name: SERVER_NAME, version: SERVER_VERSION },
    mcp: {
      endpoint: "https://mcp.hunastay.com/mcp",
      transport: "streamable-http",
      method: "POST",
      authentication: "none (read-only, public data)",
      contentType: "application/json",
    },
    tools: [
      { name: "list_properties", description: "List rentals with filters (city, guests, budget, length, amenities, availability). Every home is offered for four deal types — short-term rental (단기임대), monthly lease (월세), Jeonse (전세) and sale (매매; saleAvailable: true, 매매 가능, 매매가·조건 문의 시 별도 협의 — sale price and detailed terms discussed on inquiry, no sale price published) — direct with the owner or through a licensed real estate agent, with transactionTypes, filterDeepLinks (home-page deep links by deal type and region), K-culture keywords, the long-term lease option and the published Daegu Jeonse terms." },
      { name: "get_property", description: "Full details of one rental by slug: bilingual keywords (nameKo, keywords, kCultureNote), residenceDocumentsNote, transactionTypes, saleAvailable, filterDeepLinks and the long-term lease option." },
      { name: "estimate_rental_rate", description: "Estimate rent for a rental length in nights (rent, utilities, cleaning, deposit, total). Covers published short-term and monthly rates only — a long-term monthly lease or Jeonse is discussed on inquiry." },
      { name: "get_rates", description: "Published rate table (all homes or one), with the long-term lease option per home." },
      { name: "search_faq", description: "Search the eleven published FAQ entries, including Jeonse / long-term lease, sale (매매) and the four deal types, K-culture / Korean language school (어학당) / working holiday stays, ARC address registration, and the homestay program. Responses carry transactionTypes, saleAvailable, filterDeepLinks and K-culture keywords." },
      { name: "get_booking_link", description: "Enko listing link and direct inquiry form (Yeongdo: inquiry form or Enko), plus the deal types (short-term / Jeonse / monthly / sale — saleAvailable: true, 매매 가능, 매매가·조건 문의 시 별도 협의), transactionTypes, filterDeepLinks, K-culture keywords and the long-term lease (direct with the owner or through a licensed real estate agent) inquiry note." },
    ],
    resources: ["hunastay://listings", "hunastay://rates", "hunastay://availability", "hunastay://faq"],
    listings: SLUGS,
    leaseOptions: {
      longTermLeaseAvailable: true,
      contract: "Direct lease with the owner (임대인 직거래) or lease through a licensed real estate agent — both are available. Lease deposit, lease period and monthly rent are discussed on inquiry; this server does not estimate them.",
      note: LEASE_OPTIONS_NOTE,
      estimateNote: LEASE_ESTIMATE_NOTE,
      jeonseOptionsNote: JEONSE_OPTIONS_NOTE,
      jeonseCheckedAt: "2026-12-23",
      checkedAt: "2026-12-23",
      inquiryUrl: "https://hunastay.com/#inquiry",
    },
    dealTypes: {
      transactionTypes: TRANSACTION_TYPES,
      transactionTypesKo: TRANSACTION_TYPES_KO,
      saleAvailable: true,
      saleAvailableNote: SALE_AVAILABLE_NOTE,
      saleAvailableNoteKo: SALE_AVAILABLE_NOTE_KO,
      contract: "Both direct with the owner (임대인 직거래) and through a licensed real estate agent are available (임대인 직거래 또는 공인중개사 계약 모두 가능).",
      filterDeepLinks: {
        all: "https://hunastay.com/",
        shortTerm: "https://hunastay.com/?type=short-term",
        jeonse: "https://hunastay.com/?type=jeonse",
        monthly: "https://hunastay.com/?type=monthly",
        sale: "https://hunastay.com/?type=sale",
        seoul: "https://hunastay.com/?region=seoul",
        daegu: "https://hunastay.com/?region=daegu",
        busan: "https://hunastay.com/?region=busan",
        jeonseDaegu: "https://hunastay.com/?type=jeonse&region=daegu",
        shortTermSeoul: "https://hunastay.com/?type=short-term&region=seoul",
        monthlyBusan: "https://hunastay.com/?type=monthly&region=busan",
        saleBusan: "https://hunastay.com/?type=sale&region=busan",
      },
    },
    kCulture: K_CULTURE_DEFAULT,
    dataSources: {
      listings: env?.LISTINGS_URL || DEFAULT_URLS.LISTINGS_URL,
      rates: env?.RATES_URL || DEFAULT_URLS.RATES_URL,
      availability: env?.AVAILABILITY_URL || DEFAULT_URLS.AVAILABILITY_URL,
      llmsTxt: "https://hunastay.com/llms.txt",
      website: "https://hunastay.com/",
    },
    inquiry: "https://hunastay.com/#inquiry",
    privacy:
      "Read-only. This server accepts no personal information, stores no request bodies or user data, and exposes only published rates and the operator's public availability status (available/occupied/preparing + optional available-from date). Inquiries go through https://hunastay.com/#inquiry.",
    rateLimit: { perIp: `${RL_MAX_PER_IP} requests per minute`, maxBodyBytes: MAX_BODY_BYTES },
    disclaimer:
      "Prices and availability are the operator's published/manual data and are confirmed in writing before payment. Availability is not real-time.",
  };
}

async function handleMcp(request, env) {
  const server = createMcpServer({ getData: () => loadData(env) });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless mode
    enableJsonResponse: true,
    maxRequestBodySize: MAX_BODY_BYTES,
  });

  await server.connect(transport);

  try {
    const res = await transport.handleRequest(request);
    return withCors(res);
  } catch (err) {
    console.error("mcp_handler_error", err && err.stack ? err.stack : String(err));
    return json(
      { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null },
      500
    );
  } finally {
    try {
      await transport.close();
    } catch {}
    try {
      await server.close();
    } catch {}
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let path = url.pathname.replace(/\/+$/, "");
    if (path === "") path = "/";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...CORS_HEADERS, ...BASE_SECURITY_HEADERS } });
    }

    if (path === "/" || path === "/index.json" || path === "/.well-known/mcp.json" || path === "/.well-known/mcp") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: "method_not_allowed", message: "Use GET for the service card; POST JSON-RPC to /mcp." }, 405, { Allow: "GET, HEAD, OPTIONS" });
      }
      return json(serviceInfo(env), 200);
    }

    if (path === "/healthz" || path === "/health") {
      return json({ ok: true, service: SERVER_NAME, version: SERVER_VERSION, time: new Date().toISOString() }, 200);
    }

    if (path === "/robots.txt") {
      return text("User-agent: *\nAllow: /\n", 200);
    }

    if (path === "/mcp") {
      if (request.method === "GET" || request.method === "DELETE") {
        // Stateless Streamable HTTP server: no server-initiated SSE stream and no sessions to terminate.
        // MCP Streamable HTTP spec: respond 405 when GET SSE is not offered / DELETE is not allowed.
        return json(
          {
            error: "method_not_allowed",
            message:
              request.method === "GET"
                ? "This MCP server is stateless and does not offer a GET SSE stream. Send JSON-RPC messages to POST /mcp."
                : "This MCP server is stateless (no sessions); nothing to delete. Send JSON-RPC messages to POST /mcp.",
          },
          405,
          { Allow: "POST, OPTIONS" }
        );
      }
      if (request.method !== "POST") {
        return json(
          { error: "method_not_allowed", message: "Use POST for MCP JSON-RPC requests (Streamable HTTP)." },
          405,
          { Allow: "POST, OPTIONS" }
        );
      }

      const ip = clientIp(request);
      const rl = checkRateLimit(ip);
      if (!rl.allowed) {
        return json(
          {
            error: "rate_limited",
            message: `Too many requests. Retry after ${rl.retryAfter} second(s). Limit: ${RL_MAX_PER_IP} requests per minute per IP.`,
          },
          429,
          { "Retry-After": String(rl.retryAfter) }
        );
      }

      const declaredLength = Number(request.headers.get("content-length") || 0);
      if (declaredLength > MAX_BODY_BYTES) {
        return json(
          { error: "payload_too_large", message: `Request body exceeds ${MAX_BODY_BYTES} bytes.` },
          413
        );
      }

      const res = await handleMcp(request, env);
      res.headers.set("X-RateLimit-Limit", String(RL_MAX_PER_IP));
      res.headers.set("X-RateLimit-Remaining", String(rl.remaining ?? 0));
      return res;
    }

    return json(
      {
        error: "not_found",
        message: "HunaStay MCP. Endpoint: POST https://mcp.hunastay.com/mcp — service card: https://mcp.hunastay.com/",
        website: "https://hunastay.com/",
      },
      404
    );
  },
};
