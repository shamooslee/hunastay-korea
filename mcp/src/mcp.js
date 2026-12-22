// HunaStay MCP server definition: 6 read-only tools + 4 resources.
// No write tools exist in v1. Inquiries are always returned as links to https://hunastay.com/#inquiry.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { estimateRentalRate } from "./lib/estimate.js";
import { searchFaq } from "./lib/faq.js";
import { getListing, summarizeListing } from "./data.js";

export const SERVER_NAME = "hunastay-korea-mcp";
export const SERVER_VERSION = "1.2.0";

export const SLUGS = [
  "yeongdo-oceanview-2br",
  "haeundae-oceanfront-studio",
  "songdo-beach-studio",
  "manchon-sunset-house",
  "seoul-seorae-share-house",
];

export const LEASE_OPTIONS_NOTE =
  "Short-term rental (7 nights–12 months), long-term monthly lease, and Jeonse (lump-sum deposit lease). Both direct lease with the owner and lease through a licensed real estate agent are available. Lease deposit and terms are discussed on inquiry.";

export const JEONSE_OPTIONS_NOTE =
  "Jeonse (lump-sum deposit lease) terms are published for Daegu Manchon Sunset House only: ₩90,000,000 deposit (deposit negotiable) / ₩50,000 monthly maintenance fee · 2 two-room units — direct with owner or via licensed real estate agent. For the other four homes, lease deposit and terms are discussed on inquiry.";

export const LEASE_ESTIMATE_NOTE =
  "This server estimates the published short-term and monthly rental rates only. A long-term monthly lease or Jeonse (lump-sum deposit lease) is available direct with the owner or through a licensed real estate agent; lease deposit, lease period and monthly rent are discussed on inquiry via https://hunastay.com/#inquiry and are not estimated here.";

const DISCLAIMER =
  "Estimate only, calculated from HunaStay's published rates. Availability, move-in date and the final total are confirmed in writing via https://hunastay.com/#inquiry before any payment. On Enko a service fee is added to the total; a direct contract through the inquiry form pays no platform fee. All five homes are also available for a long-term monthly lease or Jeonse (lump-sum deposit lease) — both direct lease with the owner and lease through a licensed real estate agent are available; lease deposit and terms are discussed on inquiry. Daegu Manchon Sunset House has published Jeonse terms: ₩90,000,000 deposit (deposit negotiable) / ₩50,000 monthly maintenance fee, 2 two-room units.";

const CITY_ALIASES = {
  busan: "Busan",
  부산: "Busan",
  haeundae: "Busan",
  해운대: "Busan",
  yeongdo: "Busan",
  영도: "Busan",
  songdo: "Busan",
  송도: "Busan",
  daegu: "Daegu",
  대구: "Daegu",
  manchon: "Daegu",
  만촌: "Daegu",
  seoul: "Seoul",
  서울: "Seoul",
  seorae: "Seoul",
  서래마을: "Seoul",
  banpo: "Seoul",
  반포: "Seoul",
};

function ok(obj) {
  return {
    content: [{ type: "text", text: JSON.stringify(obj, null, 2) }],
    structuredContent: obj,
  };
}

function fail(obj) {
  return {
    content: [{ type: "text", text: JSON.stringify(obj, null, 2) }],
    isError: true,
  };
}

function availabilityBlock(data, listing) {
  return {
    status: listing.availability?.status ?? "unknown",
    availableFrom: listing.availability?.availableFrom ?? null,
    lastUpdated: listing.availability?.lastUpdated ?? null,
    checkedAt: data.meta.availabilityStatusCheckedAt,
    note: "Operator-maintained snapshot, not real-time. Confirm availability and move-in date in writing via https://hunastay.com/#inquiry.",
  };
}

// Long-term lease guidance returned with every tool that describes a home or its rates.
// No lease deposit or monthly-lease amount is ever calculated or invented here.
function leaseOptionsBlock(data, listing = null) {
  const longTermLeaseAvailable = listing
    ? listing.longTermLeaseAvailable ?? data.meta.longTermLeaseAvailable ?? null
    : data.meta.longTermLeaseAvailable ?? null;
  const block = {
    longTermLeaseAvailable,
    note: (listing && listing.leaseOptionsNote) || data.meta.leaseOptionsNote || LEASE_OPTIONS_NOTE,
    checkedAt: data.meta.leaseOptionsCheckedAt,
    contract:
      "Direct lease with the owner (임대인 직거래) or lease through a licensed real estate agent — both are available. Lease deposit, lease period and monthly rent are discussed on inquiry; this server does not estimate them.",
    estimateNote: LEASE_ESTIMATE_NOTE,
    jeonseOptionsNote: data.meta.jeonseOptionsNote ?? null,
    jeonseCheckedAt: data.meta.jeonseOptionsCheckedAt ?? null,
    inquiryUrl: "https://hunastay.com/#inquiry",
  };
  if (listing && listing.jeonse) block.jeonse = listing.jeonse;
  return block;
}

export function createMcpServer({ getData }) {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      title: "HunaStay MCP (read-only)",
      version: SERVER_VERSION,
      websiteUrl: "https://hunastay.com/",
    },
    {
      instructions:
        "HunaStay is a furnished short-term and monthly rental operator in Korea (Busan, Daegu, Seoul) — not a hotel or tourist lodging. Terms run from 7 nights to 12 months; move-in is self-service. All five homes are also available for a long-term monthly lease or Jeonse (lump-sum deposit lease) — both direct lease with the owner and lease through a licensed real estate agent are available; lease deposit and terms are discussed on inquiry and are never estimated by this server (Daegu Manchon Sunset House publishes Jeonse terms: KRW 90,000,000 deposit, negotiable / KRW 50,000 monthly maintenance fee, 2 two-room units). This server is read-only: it lists rentals, published rates, a manual availability snapshot, FAQs and booking links. It cannot submit an inquiry or take a booking — send renters to https://hunastay.com/#inquiry. Always present prices as estimates to be confirmed in writing, and never describe availability as real-time.",
      capabilities: { tools: {}, resources: {} },
    }
  );

  // 1. list_properties
  server.registerTool(
    "list_properties",
    {
      title: "List HunaStay rentals",
      description:
        "List HunaStay furnished short-term and monthly rental homes with published monthly/weekly rates and the operator's public availability status. All five homes are also offered for a long-term monthly lease or Jeonse (lump-sum deposit lease) — both direct lease with the owner and lease through a licensed real estate agent are available; lease deposit and terms are discussed on inquiry, not estimated (Daegu Manchon Sunset House publishes Jeonse terms: KRW 90,000,000 deposit, negotiable / KRW 50,000 monthly maintenance fee, 2 two-room units). Filter by city, number of residents, budget per 30 nights, rental length, amenities, or availability. Read-only. Final availability and price are confirmed in writing via https://hunastay.com/#inquiry.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        city: z
          .string()
          .optional()
          .describe("City filter: Busan, Daegu or Seoul (Korean names 부산/대구/서울 and district names such as Haeundae, Yeongdo, Songdo, Manchon, Seorae are accepted)."),
        guests: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe("Number of residents. Homes with a published capacity below this number are excluded; homes whose capacity is not published are kept and flagged capacityUnknown."),
        maxMonthlyKRW: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Maximum total per 30 nights in KRW (rent + utilities/maintenance)."),
        minNights: z
          .number()
          .int()
          .min(1)
          .max(400)
          .optional()
          .describe("Rental length in nights you are considering; only homes whose minimum term is at most this are returned (all homes have a 7-night minimum)."),
        amenities: z
          .array(z.string())
          .max(10)
          .optional()
          .describe("Amenities that must all be present (case-insensitive substring match), e.g. ['parking','washing machine']."),
        availableOnly: z
          .boolean()
          .optional()
          .describe("If true, only homes whose operator status is 'available' (accepting rental inquiries) are returned."),
      }),
    },
    async (args) => {
      const data = await getData();

      const cityWanted = args.city ? CITY_ALIASES[args.city.trim().toLowerCase()] || args.city.trim().toLowerCase() : null;
      const amenityWanted = (args.amenities || []).map((a) => a.trim().toLowerCase()).filter(Boolean);

      const items = [];
      for (const l of data.listings) {
        const s = summarizeListing(l);

        if (cityWanted) {
          const hay = `${s.city} ${s.district} ${s.area} ${s.slug}`.toLowerCase();
          if (!hay.includes(cityWanted.toLowerCase())) continue;
        }
        if (args.guests != null && s.maxResidents != null && s.maxResidents < args.guests) continue;
        if (args.maxMonthlyKRW != null && s.monthlyFromKRW != null && s.monthlyFromKRW > args.maxMonthlyKRW) continue;
        if (args.minNights != null && s.minimumNights > args.minNights) continue;
        if (args.availableOnly && s.availability?.status !== "available") continue;

        let amenityOk = true;
        if (amenityWanted.length) {
          const have = (s.amenities || []).map((a) => a.toLowerCase());
          amenityOk = amenityWanted.every((need) => have.some((a) => a.includes(need) || need.includes(a)));
        }
        if (!amenityOk) continue;

        const item = {
          slug: s.slug,
          name: s.name,
          type: s.type,
          city: s.city,
          district: s.district,
          area: s.area,
          monthlyFromKRW: s.monthlyFromKRW,
          monthlyFromNote: s.monthlyFromNote,
          weeklyFromKRW: s.weeklyFromKRW,
          cleaningFeeKRW: s.cleaningFeeKRW,
          minimumNights: s.minimumNights,
          maximumMonths: s.maximumMonths,
          longTermLeaseAvailable: s.longTermLeaseAvailable,
          leaseOptionsNote: s.leaseOptionsNote,
          maxResidents: s.maxResidents,
          amenities: s.amenities,
          availability: s.availability,
          url: s.url,
          enkoUrl: s.enkoUrl,
        };
        if (args.guests != null && s.maxResidents == null) {
          item.capacityUnknown = true;
          item.capacityNote = "Capacity is not published for this home — confirm by inquiry.";
        }
        if (s.jeonse) item.jeonse = s.jeonse;
        items.push(item);
      }

      return ok({
        count: items.length,
        listings: items,
        leaseOptions: leaseOptionsBlock(data),
        ratesCheckedAt: data.meta.ratesCheckedAt,
        availability: {
          source: data.meta.availabilitySource,
          statusCheckedAt: data.meta.availabilityStatusCheckedAt,
          generatedAt: data.meta.availabilityGeneratedAt,
          note: data.meta.availabilitySourceNote,
          availableFromNote: data.meta.availabilityFromNote,
          statusLegend: data.meta.availabilityStatusLegend,
        },
        inquiryUrl: "https://hunastay.com/#inquiry",
        disclaimer: DISCLAIMER,
      });
    }
  );

  // 2. get_property
  server.registerTool(
    "get_property",
    {
      title: "Get one HunaStay rental",
      description:
        "Full details of one HunaStay rental home: facts (area, bedrooms, bathrooms, capacity, amenities), published rates, rooms (Daegu only), description, image, booking links, the operator's public availability status, and the long-term lease option (long-term monthly lease or Jeonse, direct with the owner or through a licensed real estate agent; lease deposit and terms discussed on inquiry; published Jeonse terms for Daegu Manchon Sunset House).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        slug: z.enum(SLUGS).describe("Listing slug, e.g. 'yeongdo-oceanview-2br'. Use list_properties to see all slugs."),
      }),
    },
    async ({ slug }) => {
      const data = await getData();
      const l = getListing(data, slug);
      if (!l) return fail({ error: "not_found", message: `Unknown slug '${slug}'.`, validSlugs: SLUGS });

      return ok({
        property: {
          slug: l.slug,
          name: l.name,
          type: l.type,
          city: l.city,
          district: l.district,
          area: l.area,
          locationNote: l.locationNote,
          url: l.url,
          description: l.description,
          image: l.image,
          facts: l.facts,
          rooms: l.rooms || null,
          rates: l.rates,
          leaseOptions: {
            longTermLeaseAvailable: l.longTermLeaseAvailable ?? data.meta.longTermLeaseAvailable ?? null,
            note: l.leaseOptionsNote || data.meta.leaseOptionsNote || LEASE_OPTIONS_NOTE,
            jeonse: l.jeonse || null,
          },
          booking: {
            enko: l.booking?.enko || null,
            direct: l.booking?.direct || "https://hunastay.com/#inquiry",
            inquiryForm: "https://hunastay.com/#inquiry",
          },
        },
        availability: availabilityBlock(data, l),
        leaseOptions: leaseOptionsBlock(data, l),
        ratesCheckedAt: data.meta.ratesCheckedAt,
        disclaimer: DISCLAIMER,
      });
    }
  );

  // 3. estimate_rental_rate
  server.registerTool(
    "estimate_rental_rate",
    {
      title: "Estimate HunaStay rent",
      description:
        "Estimate HunaStay rent for a home and a rental length in nights (minimum 7). Returns rent, utilities/maintenance, one-time move-out cleaning fee, deposit and the total before deposit, with the calculation basis. Yeongdo uses a set weekly rate and monthly tiers (1–5 months, 6–12 months); the other homes are priced per night from the 30-night rent (rent ÷ 30 per night). Items not published for that term are returned as null and listed in askUs. The published rates cover short-term and monthly rentals only — a long-term monthly lease or Jeonse (lump-sum deposit lease) is available direct with the owner or through a licensed real estate agent, and its deposit and terms are discussed on inquiry, not estimated here. Estimate only — the final quote is confirmed in writing.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        slug: z.enum(SLUGS).describe("Listing slug."),
        nights: z.number().int().min(1).max(500).describe("Rental length in nights. Minimum term is 7 nights; contracts run up to 12 months (365 nights)."),
        room: z
          .string()
          .optional()
          .describe("Daegu Manchon Sunset House only: 'Room 305' (lower price) or 'Room 303'. Defaults to Room 305 when omitted."),
      }),
    },
    async ({ slug, nights, room }) => {
      const data = await getData();
      const l = getListing(data, slug);
      if (!l) return fail({ error: "not_found", message: `Unknown slug '${slug}'.`, validSlugs: SLUGS });

      const est = estimateRentalRate(l, nights, room);
      if (est.error) return fail(est);

      return ok({
        ...est,
        leaseOptions: leaseOptionsBlock(data, l),
        ratesCheckedAt: data.meta.ratesCheckedAt,
        disclaimer: DISCLAIMER,
      });
    }
  );

  // 4. get_rates
  server.registerTool(
    "get_rates",
    {
      title: "Get published HunaStay rates",
      description:
        "Get the published HunaStay rate table (weekly per 7 nights, monthly per 30 nights, deposits, cleaning fees, long-stay notes) for all five homes or one home, with the date the rates were checked. Each home also notes that a long-term monthly lease or Jeonse (lump-sum deposit lease) is available — direct with the owner or through a licensed real estate agent; lease deposit and terms are discussed on inquiry, not estimated. Includes the published Jeonse terms for Daegu Manchon Sunset House (KRW 90,000,000 deposit, negotiable / KRW 50,000 monthly maintenance fee, 2 two-room units).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        slug: z.enum(SLUGS).optional().describe("Optional listing slug. Omit for the whole rate table."),
      }),
    },
    async ({ slug }) => {
      const data = await getData();
      const ratesDoc = data.ratesDoc;

      if (slug) {
        const rate = (ratesDoc.rates || []).find((r) => r.slug === slug);
        const l = getListing(data, slug);
        if (!rate && !l) return fail({ error: "not_found", message: `Unknown slug '${slug}'.`, validSlugs: SLUGS });
        return ok({
          slug,
          name: rate?.name || l?.name,
          rate: rate || null,
          listingRates: l?.rates || null,
          availability: l ? availabilityBlock(data, l) : null,
          leaseOptions: leaseOptionsBlock(data, l),
          checkedAt: ratesDoc.checkedAt || data.meta.ratesCheckedAt,
          currency: ratesDoc.currency || "KRW",
          notes: ratesDoc.notes || [],
          disclaimer: DISCLAIMER,
        });
      }

      return ok({
        checkedAt: ratesDoc.checkedAt || data.meta.ratesCheckedAt,
        generatedAt: ratesDoc.generatedAt || null,
        currency: ratesDoc.currency || "KRW",
        unitBasis: ratesDoc.unitBasis,
        minimumNights: ratesDoc.minimumNights ?? 7,
        maximumContractMonths: ratesDoc.maximumContractMonths ?? 12,
        leaseOptions: leaseOptionsBlock(data),
        notes: ratesDoc.notes || [],
        rates: ratesDoc.rates || [],
        disclaimer: DISCLAIMER,
      });
    }
  );

  // 5. search_faq
  server.registerTool(
    "search_faq",
    {
      title: "Search HunaStay FAQ",
      description:
        "Search the seven questions renters most often ask HunaStay (minimum term, semester/year contracts, Jeonse or long-term monthly lease — direct with the owner or through a licensed real estate agent — what is included, payment without a Korean phone/bank account, locations, more photos). Returns the best-matching question(s) and answer(s) from https://hunastay.com/.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        query: z.string().min(1).max(200).describe("Question or keywords, e.g. 'minimum stay' or 'deposit included'."),
      }),
    },
    async ({ query }) => {
      const data = await getData();
      const result = searchFaq(data.faq, query);
      return ok({
        ...result,
        source: "https://hunastay.com/ (FAQ section)",
        inquiryUrl: "https://hunastay.com/#inquiry",
      });
    }
  );

  // 6. get_booking_link
  server.registerTool(
    "get_booking_link",
    {
      title: "Get HunaStay booking / inquiry link",
      description:
        "Return the booking and inquiry links for a HunaStay home: the Enko listing page (card payment, service fee added), the direct-contract path (inquiry form https://hunastay.com/#inquiry — no platform fee), and the Yeongdo direct booking page. Also notes the long-term lease option (long-term monthly lease or Jeonse, direct with the owner or through a licensed real estate agent; lease deposit and terms discussed on inquiry). This server cannot submit a booking or inquiry.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        slug: z.enum(SLUGS).describe("Listing slug."),
        channel: z
          .enum(["enko", "direct", "any"])
          .optional()
          .describe("Preferred channel: 'enko' (Enko listing page), 'direct' (owner inquiry form), or 'any' (default)."),
      }),
    },
    async ({ slug, channel = "any" }) => {
      const data = await getData();
      const l = getListing(data, slug);
      if (!l) return fail({ error: "not_found", message: `Unknown slug '${slug}'.`, validSlugs: SLUGS });

      const links = {
        enko: l.booking?.enko || null,
        direct: l.booking?.direct || "https://hunastay.com/#inquiry",
        inquiryForm: "https://hunastay.com/#inquiry",
        propertyPage: l.url,
      };
      let recommended = links.inquiryForm;
      if (channel === "enko" && links.enko) recommended = links.enko;
      else if (channel === "direct") recommended = links.direct;
      else if (channel === "any") recommended = links.inquiryForm;

      return ok({
        slug,
        name: l.name,
        channel,
        recommended,
        links,
        availability: availabilityBlock(data, l),
        leaseOptions: leaseOptionsBlock(data, l),
        contact: {
          email: "shamoos.lee@gmail.com",
          phoneWhatsApp: "+82-10-4222-4442",
          website: "https://hunastay.com/",
        },
        notes: [
          "HunaStay is a furnished short-term and monthly rental operator — not a hotel or tourist lodging. Minimum term is 7 nights; move-in is self-service.",
          "Long-term lease: all five homes are also available for a long-term monthly lease or Jeonse (lump-sum deposit lease) — both direct lease with the owner and lease through a licensed real estate agent are available. For a lease, send the preferred home and dates through https://hunastay.com/#inquiry — lease deposit and terms are discussed on inquiry. Daegu Manchon Sunset House: Jeonse ₩90,000,000 deposit (deposit negotiable) / ₩50,000 monthly maintenance fee, 2 two-room units.",
          "Enko bookings accept cards issued abroad; Enko adds a service fee to the total.",
          "A direct contract through https://hunastay.com/#inquiry pays no platform fee. Send the preferred home, move-in date and rental length; availability and a full quote are confirmed in writing.",
          slug === "yeongdo-oceanview-2br"
            ? "Yeongdo is booked directly through https://hunastay-booking.shamoos-lee.chatgpt.site or the inquiry form."
            : "The other four homes book through their Enko listing, or directly via the inquiry form.",
        ],
        disclaimer: DISCLAIMER,
      });
    }
  );

  // Resources (optional read access without tools)
  server.registerResource(
    "listings",
    "hunastay://listings",
    { title: "HunaStay listings", description: "All five HunaStay rentals with published rates, availability status and the long-term lease option (long-term monthly lease or Jeonse, direct with the owner or through a licensed real estate agent).", mimeType: "application/json" },
    async (uri) => {
      const data = await getData();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                listings: data.listings,
                leaseOptions: leaseOptionsBlock(data),
                ratesCheckedAt: data.meta.ratesCheckedAt,
                disclaimer: DISCLAIMER,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerResource(
    "rates",
    "hunastay://rates",
    { title: "HunaStay rates", description: "Published rate table (checked date included).", mimeType: "application/json" },
    async (uri) => {
      const data = await getData();
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(data.ratesDoc, null, 2) }] };
    }
  );

  server.registerResource(
    "availability",
    "hunastay://availability",
    { title: "HunaStay availability snapshot", description: "Manual availability status snapshot (not real-time).", mimeType: "application/json" },
    async (uri) => {
      const data = await getData();
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(data.availabilityDoc, null, 2) }] };
    }
  );

  server.registerResource(
    "faq",
    "hunastay://faq",
    { title: "HunaStay FAQ", description: "Seven frequently asked questions from hunastay.com.", mimeType: "application/json" },
    async (uri) => {
      const data = await getData();
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(data.faq, null, 2) }] };
    }
  );

  return server;
}
