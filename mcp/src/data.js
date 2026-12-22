// Data loader for the HunaStay MCP Worker.
//
// Sources (all public static JSON on hunastay.com — no Notion token ever lives here):
//   https://hunastay.com/api/listings.json
//   https://hunastay.com/api/rates.json
//   https://hunastay.com/api/availability.json  (manual snapshot synced from the operator's Notion status board)
// Each has a bundled fallback in ./data/*.json so the server keeps answering if a fetch fails.

import bundledListings from "./data/listings.json";
import bundledRates from "./data/rates.json";
import bundledFaq from "./data/faq.json";
import bundledAvailability from "./data/availability.json";

const TTL_MS = 5 * 60 * 1000; // in-isolate memo cache
let cache = { at: 0, data: null };

export const DEFAULT_URLS = {
  LISTINGS_URL: "https://hunastay.com/api/listings.json",
  RATES_URL: "https://hunastay.com/api/rates.json",
  AVAILABILITY_URL: "https://hunastay.com/api/availability.json",
};

async function fetchJson(url, timeoutMs = 2500) {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "hunastay-korea-mcp/1.0 (+https://mcp.hunastay.com/)" },
      cf: { cacheTtl: 300, cacheEverything: true },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function isValidListings(doc) {
  return (
    doc &&
    Array.isArray(doc.listings) &&
    doc.listings.length >= 5 &&
    doc.listings.every((l) => l && typeof l.slug === "string" && l.rates && l.facts)
  );
}

function isValidRates(doc) {
  return doc && Array.isArray(doc.rates) && doc.rates.length >= 5;
}

function isValidAvailability(doc) {
  return doc && doc.homes && typeof doc.homes === "object";
}

export async function loadData(env, { fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && cache.data && now - cache.at < TTL_MS) return cache.data;

  const urls = {
    listings: env?.LISTINGS_URL || DEFAULT_URLS.LISTINGS_URL,
    rates: env?.RATES_URL || DEFAULT_URLS.RATES_URL,
    availability: env?.AVAILABILITY_URL || DEFAULT_URLS.AVAILABILITY_URL,
  };

  const [liveListings, liveRates, liveAvailability] = await Promise.all([
    fetchJson(urls.listings),
    fetchJson(urls.rates),
    fetchJson(urls.availability),
  ]);

  const live = {
    listings: isValidListings(liveListings),
    rates: isValidRates(liveRates),
    availability: isValidAvailability(liveAvailability),
  };

  const listingsDoc = live.listings ? liveListings : bundledListings;
  const ratesDoc = live.rates ? liveRates : bundledRates;
  const availabilityDoc = live.availability ? liveAvailability : bundledAvailability;

  const homes = availabilityDoc.homes || {};
  const listings = listingsDoc.listings.map((l) => ({
    ...l,
    availability: homes[l.slug] || { status: "unknown", availableFrom: null, lastUpdated: null },
  }));

  const data = {
    listings,
    listingsDoc,
    ratesDoc,
    availabilityDoc,
    faq: bundledFaq,
    meta: {
      listingsGeneratedAt: listingsDoc.generatedAt || null,
      ratesCheckedAt: listingsDoc.ratesCheckedAt || ratesDoc.checkedAt || null,
      leaseOptionsCheckedAt: listingsDoc.leaseOptionsCheckedAt || ratesDoc.leaseOptionsCheckedAt || null,
      longTermLeaseAvailable: listingsDoc.longTermLeaseAvailable ?? ratesDoc.longTermLeaseAvailable ?? null,
      leaseOptionsNote: listingsDoc.leaseOptionsNote || ratesDoc.leaseOptionsNote || null,
      jeonseOptionsCheckedAt: listingsDoc.jeonseOptionsCheckedAt || ratesDoc.jeonseOptionsCheckedAt || null,
      jeonseOptionsNote: listingsDoc.jeonseOptionsNote || ratesDoc.jeonseOptionsNote || null,
      saleAvailableNote: listingsDoc.saleAvailableNote || null,
      transactionTypes: listingsDoc.transactionTypes || ["short-term", "jeonse", "monthly", "sale"],
      transactionTypesKo: listingsDoc.transactionTypesKo || null,
      transactionTypesAliases: listingsDoc.transactionTypesAliases || null,
      contractMethodNote: listingsDoc.contractMethodNote || null,
      filterDeepLinks: listingsDoc.filterDeepLinks || null,
      kCulture: listingsDoc.kCulture || null,
      residenceDocumentsNote: listingsDoc.residenceDocumentsNote || null,
      inquiryNote: listingsDoc.inquiryNote || null,
      seoUpdatedAt: listingsDoc.seoUpdatedAt || null,
      availabilityGeneratedAt: availabilityDoc.generatedAt || null,
      availabilityStatusCheckedAt: availabilityDoc.statusCheckedAt || null,
      availabilitySource: availabilityDoc.source || "manual",
      availabilitySourceNote: availabilityDoc.sourceNote || null,
      availabilityFromNote: availabilityDoc.availableFromNote || null,
      availabilityStatusLegend: availabilityDoc.statusLegend || null,
      live,
      sourceUrls: urls,
    },
  };

  cache = { at: now, data };
  return data;
}

export function getListing(data, slug) {
  return data.listings.find((l) => l.slug === slug) || null;
}

// Public-safe summary derived only from published data.
export function summarizeListing(l) {
  const facts = l.facts || {};
  const rates = l.rates || {};

  let monthlyFromKRW = null;
  let monthlyFromNote = null;

  if (Array.isArray(rates.monthly) && rates.monthly.length) {
    // Yeongdo monthly tiers are {rent, maintenance}; others {rent, utilities}.
    const totals = rates.monthly.map((t) => ({
      stayMonths: t.stayMonths,
      total: (t.rent || 0) + (t.maintenance ?? t.utilities ?? 0),
    }));
    totals.sort((a, b) => a.total - b.total);
    monthlyFromKRW = totals[0].total;
    monthlyFromNote = `KRW ${totals[0].total.toLocaleString()} per 30 nights for a ${totals[0].stayMonths}-month term (rent + utilities/maintenance)`;
  } else if (Array.isArray(l.rooms) && l.rooms.length) {
    const totals = l.rooms.map((r) => ({
      room: r.name,
      total: (r.monthly.rent || 0) + (r.monthly.utilities || 0),
    }));
    totals.sort((a, b) => a.total - b.total);
    monthlyFromKRW = totals[0].total;
    monthlyFromNote = `${totals[0].room}: KRW ${totals[0].total.toLocaleString()} per 30 nights (rent + utilities)`;
  }

  let weeklyFromKRW = null;
  if (rates.weekly && typeof rates.weekly === "object" && !Array.isArray(rates.weekly)) {
    weeklyFromKRW = (rates.weekly.rent || 0) + (rates.weekly.maintenance ?? rates.weekly.utilities ?? 0);
  } else if (Array.isArray(rates.weekly) && rates.weekly.length) {
    weeklyFromKRW = Math.min(...rates.weekly.map((w) => (w.rent || 0) + (w.utilities ?? 0)));
  }

  const cleaningFeeKRW =
    typeof rates.cleaningFee === "number"
      ? rates.cleaningFee
      : Array.isArray(l.rooms) && l.rooms.length
        ? rates.cleaningFee ?? null
        : null;

  return {
    slug: l.slug,
    name: l.name,
    nameKo: l.nameKo ?? null,
    type: l.type,
    city: l.city,
    district: l.district,
    area: l.area,
    monthlyFromKRW,
    monthlyFromNote,
    weeklyFromKRW,
    cleaningFeeKRW,
    minimumNights: facts.minimumNights ?? 7,
    maximumMonths: facts.maximumMonths ?? 12,
    longTermLeaseAvailable: l.longTermLeaseAvailable ?? null,
    leaseOptionsNote: l.leaseOptionsNote ?? null,
    saleAvailable: l.saleAvailable ?? null,
    transactionTypes: l.transactionTypes ?? null,
    jeonse: l.jeonse ?? null,
    maxResidents: facts.maxResidents ?? null,
    amenities: facts.amenities || [],
    availability: l.availability
      ? { status: l.availability.status, availableFrom: l.availability.availableFrom, lastUpdated: l.availability.lastUpdated }
      : null,
    url: l.url,
    enkoUrl: l.booking?.enko || null,
  };
}
