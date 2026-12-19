// Rental rate estimator for HunaStay homes.
// All figures come from the operator's published rates (https://hunastay.com/api/rates.json,
// mirrored in src/data/rates.json). Anything not published is returned as null and listed in
// `askUs` — never invented.

const KRW = "KRW";

export function roundWon(x) {
  return Math.round(x);
}

// Utilities are a fixed monthly fee; the published 7-night figures round utilities up
// (100,000 / 30 * 7 = 23,333.33 -> 23,334), so utilities use ceil.
export function ceilWon(x) {
  return Math.ceil(x - 1e-9);
}

function tierByMonths(tiers, months) {
  // tiers like [{stayMonths: "1-5"}, {stayMonths: "6-12"}] or [{stayMonths: "1"}]
  for (const t of tiers) {
    const s = String(t.stayMonths || "").trim();
    const m = s.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const lo = Number(m[1]);
      const hi = Number(m[2]);
      if (months >= lo && months <= hi) return t;
    } else if (/^\d+$/.test(s) && Number(s) === months) {
      return t;
    }
  }
  return null;
}

function depositForTerm(depositSpec, nights) {
  if (Array.isArray(depositSpec)) {
    // Yeongdo: [{term:"1-3 weeks",amount:300000},{term:"1-5 months",amount:1000000},{term:"6-12 months",amount:1500000}]
    for (const d of depositSpec) {
      const t = String(d.term || "").toLowerCase();
      let m;
      if ((m = t.match(/(\d+)\s*-\s*(\d+)\s*week/))) {
        if (nights >= 7 * Number(m[1]) && nights <= 7 * Number(m[2])) return { amount: d.amount, term: d.term };
      } else if ((m = t.match(/(\d+)\s*-\s*(\d+)\s*month/))) {
        if (nights >= 30 * Number(m[1]) && nights < 30 * (Number(m[2]) + 1)) return { amount: d.amount, term: d.term };
      }
    }
    return null;
  }
  if (typeof depositSpec === "number") return { amount: depositSpec, term: "fixed" };
  return null; // string like "None on Enko; long stays: ask us"
}

export function estimateRentalRate(listing, nights, requestedRoom) {
  const facts = listing.facts || {};
  const rates = listing.rates || {};
  const slug = listing.slug;
  const minimumNights = facts.minimumNights ?? 7;
  const maximumMonths = facts.maximumMonths ?? 12;

  if (!Number.isInteger(nights) || nights < minimumNights) {
    return {
      error: "minimum_term",
      message: `Minimum term is ${minimumNights} nights. HunaStay does not offer one-night rentals.`,
      minimumNights,
    };
  }

  const notes = [];
  const askUs = [];
  if (nights > 365) {
    notes.push(
      `First contracts run up to ${maximumMonths} months (365 nights) and can be renewed by agreement — longer terms are agreed in writing (ask us). The figures below treat the term as one 12-month contract.`
    );
  }

  let rent = null;
  let utilities = null;
  let basis = "";
  let confidence = "published rate";
  let deposit = null;
  let roomName = null;

  if (slug === "yeongdo-oceanview-2br") {
    const w = rates.weekly || {};
    const monthlyTiers = Array.isArray(rates.monthly) ? rates.monthly : [];
    const peak = w.maintenanceSeasonal || { months: "Jun-Sep, Dec-Feb", amount: 70000 };
    if (nights < 30) {
      const fullWeeks = Math.floor(nights / 7);
      const extraNights = nights % 7;
      rent = w.rent * fullWeeks;
      utilities = (w.maintenance ?? 0) * fullWeeks;
      basis = `Set weekly rate: KRW ${w.rent.toLocaleString()} rent + KRW ${(w.maintenance ?? 0).toLocaleString()} maintenance per 7-night week. Yeongdo has a fixed weekly rate (it is not derived from the monthly rent).`;
      notes.push(
        `Maintenance is KRW ${peak.amount.toLocaleString()} per week in ${peak.months}; the standard KRW ${(w.maintenance ?? 0).toLocaleString()} per week is used here.`
      );
      if (extraNights > 0) {
        confidence = "partial — quote required";
        askUs.push(`part-week pricing for the extra ${extraNights} night${extraNights > 1 ? "s" : ""} (not published)`);
        notes.push(
          `Figures cover ${fullWeeks} whole week${fullWeeks > 1 ? "s" : ""} (${fullWeeks * 7} nights). For ${nights} nights the operator must quote the extra ${extraNights} night${extraNights > 1 ? "s" : ""}; ${fullWeeks + 1} full weeks would be KRW ${((fullWeeks + 1) * (w.rent + (w.maintenance ?? 0))).toLocaleString()} (standard maintenance).`
        );
      }
      const dep = depositForTerm(rates.deposit, nights);
      if (dep) {
        deposit = dep.amount;
        notes.push(`Deposit tier: ${dep.term} — KRW ${dep.amount.toLocaleString()}.`);
      } else {
        askUs.push("deposit tier for this term (between the published 1–3 week and 1–5 month tiers)");
      }
    } else {
      const months = nights / 30;
      const tier = tierByMonths(monthlyTiers, Math.min(months, 12)) || monthlyTiers[monthlyTiers.length - 1];
      rent = roundWon(tier.rent * (nights / 30));
      utilities = roundWon(tier.maintenance * (nights / 30));
      basis = `Monthly rate for ${tier.stayMonths} months: KRW ${tier.rent.toLocaleString()} rent + KRW ${tier.maintenance.toLocaleString()} maintenance per 30 nights, pro-rated at ÷30 per night × ${nights} nights.`;
      if (tier.maintenanceSeasonal) {
        notes.push(
          `Maintenance is KRW ${tier.maintenance.toLocaleString()} per month (KRW ${tier.maintenanceSeasonal.amount.toLocaleString()} in ${tier.maintenanceSeasonal.months}); the standard rate is used here.`
        );
      }
      if (nights % 30 !== 0) {
        confidence = "estimate (pro-rated partial month)";
        askUs.push("exact amount for the partial 30-night month");
      }
      const dep = depositForTerm(rates.deposit, nights);
      if (dep) {
        deposit = dep.amount;
        notes.push(`Deposit tier: ${dep.term} — KRW ${dep.amount.toLocaleString()}; ${rates.payment || "rent in advance; deposit returned after the move-out check"}.`);
      } else {
        askUs.push("deposit for this term");
      }
      if (nights >= 180 && rates.highDepositOption) {
        const h = rates.highDepositOption;
        notes.push(
          `Alternative ${h.stayMonths} option: KRW ${h.rent.toLocaleString()} rent per month with a deposit from KRW ${h.depositFrom.toLocaleString()} and utilities ${h.utilities}.`
        );
      }
    }
  } else if (Array.isArray(listing.rooms) && listing.rooms.length > 0) {
    // Manchon Sunset House — two private rooms with separate rates.
    const rooms = listing.rooms;
    let room = rooms[0];
    if (requestedRoom) {
      const found = rooms.find((r) => String(r.name).toLowerCase() === String(requestedRoom).trim().toLowerCase());
      if (!found) {
        return {
          error: "invalid_room",
          message: `Room "${requestedRoom}" not found. Valid rooms: ${rooms.map((r) => r.name).join(", ")}.`,
          rooms: rooms.map((r) => r.name),
        };
      }
      room = found;
    } else {
      notes.push(
        `Room not specified — ${rooms[0].name} (the lower-priced room) is shown. ${rooms
          .slice(1)
          .map((r) => `${r.name}: KRW ${r.monthly.rent.toLocaleString()} rent + KRW ${r.monthly.utilities.toLocaleString()} utilities per 30 nights (KRW ${r.weekly.rent.toLocaleString()} + ${r.weekly.utilities.toLocaleString()} per 7 nights)`)
          .join("; ")}.`
      );
    }
    roomName = room.name;
    const m = room.monthly;
    rent = roundWon(m.rent * (nights / 30));
    utilities = ceilWon(m.utilities * (nights / 30));
    basis = `Monthly rate for ${room.name}: KRW ${m.rent.toLocaleString()} rent + KRW ${m.utilities.toLocaleString()} utilities per 30 nights, pro-rated at ÷30 per night × ${nights} nights.`;
    if (nights === 7) notes.push("Matches the published 7-night quote for this room.");
    if (rates.weekly && rates.weekly.note) notes.push(`7-night figures are date-based quotes (${rates.weekly.note}); the price changes with dates.`);
    if (nights % 30 !== 0) {
      confidence = "estimate (pro-rated)";
      askUs.push("exact amount for the partial 30-night month");
    }
    askUs.push("deposit for a direct contract (published: " + (rates.deposit || "ask us") + ")");
    notes.push(`Deposit: ${rates.deposit || "ask us"}.`);
  } else {
    const m = (rates.monthly || [])[0];
    if (!m) {
      return { error: "rates_unavailable", message: "Published rates for this home are not available in the current data." };
    }
    rent = roundWon(m.rent * (nights / 30));
    utilities = ceilWon((m.utilities ?? 0) * (nights / 30));
    basis = `Monthly rate for ${m.stayMonths} month: KRW ${m.rent.toLocaleString()} rent + KRW ${(m.utilities ?? 0).toLocaleString()} utilities per 30 nights, pro-rated at ÷30 per night × ${nights} nights.`;
    if (nights === 7) notes.push("Matches the published 7-night quote (date-based, so the actual price changes with dates).");
    else if (rates.weekly && rates.weekly.note) notes.push(`The published 7-night figure is a date-based quote (${rates.weekly.note}); actual prices change with dates.`);
    if (nights % 30 !== 0) {
      confidence = "estimate (pro-rated)";
      askUs.push("exact amount for the partial 30-night month");
    }
    askUs.push("deposit for a direct contract (published: " + (rates.deposit || "ask us") + ")");
    notes.push(`Deposit: ${rates.deposit || "ask us"}.`);
  }

  const cleaning = typeof rates.cleaningFee === "number" ? rates.cleaningFee : null;
  if (cleaning !== null) {
    notes.push(`Cleaning fee KRW ${cleaning.toLocaleString()} ${rates.cleaningTiming || "once, at move-out"}.`);
  }

  if (Array.isArray(rates.enkoLongStayFreeNights) && nights >= 60) {
    const applicable = rates.enkoLongStayFreeNights.filter((x) => nights >= x.minNights).pop();
    if (applicable) {
      notes.push(
        `Enko long-stay offer at ${nights} nights: ${applicable.free} free night${applicable.free > 1 ? "s" : ""} (Enko bookings only — applied by Enko and not deducted from this estimate).`
      );
    }
  }

  const totalBeforeDeposit = rent === null ? null : rent + (utilities ?? 0) + (cleaning ?? 0);

  return {
    slug,
    name: listing.name,
    nights,
    room: roomName,
    currency: KRW,
    confidence,
    estimate: {
      rent,
      utilities,
      cleaning,
      deposit,
      depositNote: deposit === null ? "Not published for this term — ask the operator (or book on Enko, where no deposit is required)." : undefined,
      totalBeforeDeposit,
    },
    basis,
    notes,
    askUs,
    availability: listing.availability || null,
  };
}
