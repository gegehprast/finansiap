import { describe, expect, test } from "bun:test"
import { normalizeName } from "@core/services/counterparties"
import { contextSize } from "@core/services/inference/client"
import {
  bucketCharges,
  classifyCharge,
  dropOverlapRepeats,
  ExtractionSchema,
  fixImplausibleItems,
  fixThousandsSeparators,
  implausibleItems,
  missingParts,
  taxIncludedInItems,
  totalsMismatch,
} from "@core/services/inference/extraction"
import {
  advance,
  detectRecurring,
  type PatternTx,
} from "@core/services/recurring"
import { budgetPace, monthsBefore } from "@core/services/reports"

function extraction(partial: Record<string, unknown>) {
  return ExtractionSchema.parse({ docType: "receipt", ...partial })
}

describe("ExtractionSchema coercion", () => {
  test("reads thousands-dot and decimal-comma strings", () => {
    const x = extraction({
      total: "35.000",
      tax: "1.250.000",
      tip: "12,50",
      subtotal: "1,234.56",
    })
    expect(x.total).toBe(35000)
    expect(x.tax).toBe(1250000)
    expect(x.tip).toBe(12.5)
    expect(x.subtotal).toBe(1234.56)
    expect(extraction({ total: "-10.000" }).total).toBe(-10000)
    expect(extraction({ total: "-Rp 1.250" }).total).toBe(-1250)
  })

  test("defaults missing fields and bad values", () => {
    const x = extraction({
      docType: "banana",
      items: "nope",
      confidenceTotal: 85,
    })
    expect(x.docType).toBe("unknown")
    expect(x.items).toEqual([])
    expect(x.merchant).toBeNull()
    expect(x.confidenceTotal).toBe(0.85)
  })

  test("card last4 from masked number", () => {
    expect(extraction({ cardLast4: "**** **** **** 4421" }).cardLast4).toBe(
      "4421",
    )
    expect(extraction({ cardLast4: "12" }).cardLast4).toBeNull()
  })
})

describe("totalsMismatch", () => {
  const items = [
    { name: "a", quantity: 1, unitPrice: 24000, total: 24000 },
    { name: "b", quantity: 2, unitPrice: 18000, total: 36000 },
  ]
  test("accepts items + tax = total", () => {
    expect(
      totalsMismatch(extraction({ items, tax: 6000, total: 66000 })),
    ).toBeNull()
  })
  test("accepts tax-inclusive totals", () => {
    expect(totalsMismatch(extraction({ items, total: 60000 }))).toBeNull()
  })
  test("flags a misread total", () => {
    expect(totalsMismatch(extraction({ items, total: 96000 }))).toEqual({
      expected: 60000,
      got: 96000,
    })
  })
  test("no items means nothing to check", () => {
    expect(totalsMismatch(extraction({ total: 1 }))).toBeNull()
  })
})

describe("missingParts", () => {
  const items = [{ name: "ANGGUR SHINE MU", quantity: 1, total: 38800 }]
  test("whole receipt", () => {
    expect(
      missingParts(
        extraction({ merchant: "AEON", totalLabel: "TOTAL", total: 1, items }),
      ),
    ).toEqual([])
  })
  test("header cut off: no store name, or the first item read as one", () => {
    const x = extraction({
      merchant: "Anggur shine mu",
      totalLabel: "TOTAL",
      items,
    })
    expect(missingParts(x)).toEqual(["top"])
    expect(missingParts(extraction({ totalLabel: "TOTAL", items }))).toEqual([
      "top",
    ])
  })
  test("footer cut off: no total line, or only a subtotal", () => {
    expect(missingParts(extraction({ merchant: "AEON", items }))).toEqual([
      "bottom",
    ])
    expect(
      missingParts(
        extraction({ merchant: "AEON", totalLabel: "SUBTOTAL", items }),
      ),
    ).toEqual(["bottom"])
  })
  test("only for receipts", () => {
    expect(missingParts(extraction({ docType: "transfer" }))).toEqual([])
  })
})

describe("recurring advance", () => {
  test("clamps month ends", () => {
    expect(
      advance(new Date("2026-01-31T00:00:00Z"), "monthly", 1)
        .toISOString()
        .slice(0, 10),
    ).toBe("2026-02-28")
    expect(
      advance(new Date("2028-02-29T00:00:00Z"), "yearly", 1)
        .toISOString()
        .slice(0, 10),
    ).toBe("2029-02-28")
    expect(
      advance(new Date("2026-01-01T00:00:00Z"), "weekly", 2)
        .toISOString()
        .slice(0, 10),
    ).toBe("2026-01-15")
  })
})

describe("normalizeName", () => {
  test("strips noise for merchant matching", () => {
    expect(normalizeName("GRAB*FOOD #123")).toBe("grabfood")
    expect(normalizeName("PT Indomaret Tbk")).toBe("indomaret")
    expect(normalizeName("Café Olé")).toBe("cafeole")
  })
})

describe("fixThousandsSeparators", () => {
  test("rescales IDR amounts read as decimals", () => {
    const x = extraction({
      currency: "IDR",
      total: 68.2,
      items: [
        { name: "Susu", quantity: 2, unitPrice: 18.9, total: 37.8 },
        { name: "Roti", quantity: 1, unitPrice: 17.5, total: 17.5 },
        { name: "Sabun", quantity: 1, unitPrice: 12.9, total: 12.9 },
      ],
    })
    expect(fixThousandsSeparators(x)).toBe(true)
    expect(x.total).toBe(68200)
    expect(x.items.map((i) => i.total)).toEqual([37800, 17500, 12900])
    expect(totalsMismatch(x)).toBeNull()
  })

  test("rescales an IDR total read as 20 when the item says 20000", () => {
    const x = extraction({
      currency: "IDR",
      total: 20,
      items: [{ name: "Pertalite", quantity: 1, total: 20000 }],
    })
    expect(fixThousandsSeparators(x)).toBe(true)
    expect(x.total).toBe(20000)
    expect(x.items[0]?.total).toBe(20000)
  })

  test("rescales an IDR receipt read with the comma as a decimal point", () => {
    // SPBU slip: "Nominal 20,000", "Harga 10,000", "Volume 2.00L".
    const x = extraction({
      currency: "IDR",
      total: 20,
      subtotal: 10,
      items: [{ name: "Pertalite", quantity: 2, unitPrice: 10, total: 20 }],
    })
    expect(fixThousandsSeparators(x)).toBe(true)
    expect(x.total).toBe(20000)
    expect(x.items[0]?.total).toBe(20000)
    expect(x.items[0]?.unitPrice).toBe(10000)
    expect(x.items[0]?.quantity).toBe(2)
  })

  test("marketplace receipt adds up with shipping and vouchers", () => {
    // Tokopedia: 399,000 + protection 13,450 + ongkir 11,500 + insurance 2,500
    // - platform voucher 35,910 - shipping voucher 11,500 = 379,040.
    const x = extraction({
      currency: "IDR",
      total: 379040,
      subtotal: 399000,
      shipping: 14000,
      discount: 47410,
      platform: "Tokopedia",
      items: [
        { name: "Ringke", quantity: 1, total: 399000 },
        { name: "Proteksi Produk", quantity: 1, total: 13450 },
      ],
    })
    expect(x.platform).toBe("Tokopedia")
    expect(fixThousandsSeparators(x)).toBe(false)
    expect(totalsMismatch(x)).toBeNull()
    // Without them it is flagged, as before.
    expect(
      totalsMismatch({ ...x, shipping: null, discount: 85 }),
    ).not.toBeNull()
  })

  test("tax already inside the prices (Indomaret DPP/PPN) is detected", () => {
    const x = extraction({
      currency: "IDR",
      total: 15400,
      tax: 1526,
      items: [{ name: "SOY MLT-GRN 200 ML", quantity: 1, total: 15400 }],
    })
    expect(taxIncludedInItems(x)).toBe(true)
    expect(totalsMismatch(x)).toBeNull()
    // Restaurant-style tax on top is not "included".
    const onTop = extraction({
      currency: "IDR",
      total: 135000,
      tax: 12273,
      items: [
        { name: "Kwetiau", total: 90909 },
        { name: "Jeruk", total: 31818 },
      ],
    })
    expect(taxIncludedInItems(onTop)).toBe(false)
  })

  test("drops lines repeated where receipt parts overlap", () => {
    const x = extraction({
      currency: "IDR",
      total: 60000,
      items: [
        { name: "Teh", total: 10000 },
        { name: "Roti", total: 20000 },
        { name: "Roti", total: 20000 }, // overlap
        { name: "Susu", total: 30000 },
      ],
    })
    expect(dropOverlapRepeats(x)).toBe(1)
    expect(x.items.map((i) => i.name)).toEqual(["Teh", "Roti", "Susu"])
    // A real second line of the same thing balances already: kept.
    const real = extraction({
      currency: "IDR",
      total: 80000,
      items: [
        { name: "Roti", total: 20000 },
        { name: "Roti", total: 20000 },
        { name: "Susu", total: 40000 },
      ],
    })
    expect(dropOverlapRepeats(real)).toBe(0)
    expect(real.items).toHaveLength(3)
  })

  test("charges: GrabFood receipt sorts into shipping & fees and discount", () => {
    const x = extraction({
      currency: "IDR",
      total: 149600,
      items: [{ name: "Persian Lamb Biryani", quantity: 1, total: 159500 }],
      charges: [
        { label: "Subtotal", amount: 159500 },
        { label: "Ongkos kirim", amount: 22000 },
        { label: "Biaya layanan mitra & resto", amount: 3000 },
        { label: "Biaya layanan", amount: 15100 },
        { label: "Diskon ongkir Rp10.000", amount: -10000 },
        { label: "Diskon 25% (s.d. Rp30.000)", amount: -30000 },
        { label: "Diskon ongkir Rp10.000", amount: "-10.000" },
      ],
    })
    // "Diskon ongkir -10.000" twice is two real vouchers: both count.
    bucketCharges(x)
    expect(x.shipping).toBe(40100)
    expect(x.discount).toBe(50000)
    expect(x.items).toHaveLength(1)
    expect(totalsMismatch(x)).toBeNull()
  })

  test("charges: a line copied twice from overlapping parts counts once", () => {
    const x = extraction({
      currency: "IDR",
      total: 52000,
      items: [{ name: "Nasi", total: 50000 }],
      charges: [
        { label: "Biaya layanan", amount: 2000 },
        { label: "Biaya layanan", amount: 2000 },
      ],
    })
    bucketCharges(x)
    expect(x.shipping).toBe(2000)
  })

  test("charges: Tokopedia receipt", () => {
    const x = extraction({
      currency: "IDR",
      total: 379040,
      items: [
        { name: "Ringke protector", quantity: 1, total: 399000 },
        { name: "Proteksi Produk", quantity: 1, total: 13450 },
      ],
      charges: [
        { label: "SUBTOTAL HARGA PRODUK", amount: 399000 },
        { label: "Voucher dari platform", amount: -35910 },
        { label: "Total ongkos kirim", amount: 11500 },
        { label: "Voucher ongkir platform", amount: -11500 },
        { label: "Total proteksi produk", amount: 13450 },
        { label: "Asuransi pengiriman", amount: 2500 },
        { label: "TOTAL BELANJA", amount: 379040 },
        { label: "TOTAL TAGIHAN", amount: 379040 },
      ],
    })
    bucketCharges(x)
    expect(x.shipping).toBe(14000)
    expect(x.discount).toBe(47410)
    expect(x.items).toHaveLength(2)
    expect(totalsMismatch(x)).toBeNull()
  })

  test("classifyCharge buckets", () => {
    expect(classifyCharge("PB1 10%", 12273)).toBe("tax")
    expect(classifyCharge("Service 5%", 6000)).toBe("service")
    expect(classifyCharge("Tip driver", 5000)).toBe("tip")
    expect(classifyCharge("Biaya jasa aplikasi", 1000)).toBe("shipping")
    expect(classifyCharge("Potongan member", 2000)).toBe("discount")
    expect(classifyCharge("Grand Total", 99000)).toBe("skip")
    expect(classifyCharge("Kembalian", 500)).toBe("skip")
    expect(classifyCharge("Bungkus", 2000)).toBe("other")
  })

  test("leaves correct IDR and cent currencies alone", () => {
    const idr = extraction({ currency: "IDR", total: 68200 })
    expect(fixThousandsSeparators(idr)).toBe(false)
    expect(idr.total).toBe(68200)
    const usd = extraction({ currency: "USD", total: 12.5 })
    expect(fixThousandsSeparators(usd)).toBe(false)
    expect(usd.total).toBe(12.5)
  })
})

describe("contextSize", () => {
  test("a single receipt gets a small context", () => {
    expect(contextSize(1, 0)).toBe(8192)
    expect(contextSize(0, 500)).toBe(8192)
  })
  test("grows with pages and stays capped", () => {
    expect(contextSize(4, 0)).toBe(14336)
    expect(contextSize(6, 20000)).toBe(24576)
    expect(contextSize(6, 60000)).toBe(32768)
  })
})

describe("implausibleItems (barcode read as a price)", () => {
  const items = [
    { name: "ANGGUR SHINE MU", quantity: 1, unitPrice: 38800, total: 38800 },
    { name: "HEAVENLY BLUSH", quantity: 1, unitPrice: 28000, total: 28000 },
    { name: "SR KRIM MOCCA", quantity: 3, unitPrice: 5500, total: 16500 },
  ]
  test("clean receipt passes", () => {
    expect(implausibleItems(extraction({ items, subtotal: 83300 }))).toEqual([])
  })
  test("code read as the price is caught and fixed from unit × qty", () => {
    const bad = items.map((i, n) => (n === 0 ? { ...i, total: 10254011 } : i))
    const x = extraction({ items: bad })
    expect(implausibleItems(x).map((i) => i.name)).toEqual(["ANGGUR SHINE MU"])
    expect(fixImplausibleItems(x)).toEqual([])
    expect(x.items[0]?.total).toBe(38800)
  })
  test("without a unit price it stays flagged", () => {
    const bad = items.map((i, n) =>
      n === 1 ? { ...i, unitPrice: null, total: 4517221 } : i,
    )
    const x = extraction({ items: bad, subtotal: 83300 })
    expect(fixImplausibleItems(x).map((i) => i.name)).toEqual([
      "HEAVENLY BLUSH",
    ])
  })
  test("fuel: fractional quantity is fine; a wrong quantity is not a code", () => {
    const fuel = [
      { name: "PERTALITE", quantity: 28.43, unitPrice: 10000, total: 284300 },
    ]
    expect(implausibleItems(extraction({ items: fuel }))).toEqual([])
    const qty = [
      { name: "SR KRIM", quantity: 30, unitPrice: 5500, total: 16500 },
    ]
    expect(implausibleItems(extraction({ items: qty }))).toEqual([])
  })
})

describe("budgets", () => {
  // Jakarta (UTC+7): Nov 1 local midnight.
  const from = new Date("2026-10-31T17:00:00.000Z")
  test("monthsBefore keeps the local offset", () => {
    expect(monthsBefore(from, 0).toISOString()).toBe(from.toISOString())
    expect(monthsBefore(from, 1).toISOString()).toBe("2026-09-30T17:00:00.000Z")
    expect(monthsBefore(from, 10).toISOString()).toBe(
      "2025-12-31T17:00:00.000Z",
    )
    const ny = new Date("2026-03-01T05:00:00.000Z") // UTC-5
    expect(monthsBefore(ny, 2).toISOString()).toBe("2026-01-01T05:00:00.000Z")
  })
  test("pace: over, on track to go over, fine", () => {
    const to = new Date("2026-11-30T17:00:00.000Z")
    const mid = new Date("2026-11-15T17:00:00.000Z")
    expect(
      budgetPace({ spent: 120, available: 100 }, from, to, mid).status,
    ).toBe("over")
    const fast = budgetPace({ spent: 70, available: 100 }, from, to, mid)
    expect(fast.status).toBe("warn")
    expect(Math.round(fast.projected ?? 0)).toBe(140)
    expect(fast.daysLeft).toBe(15)
    expect(
      budgetPace({ spent: 30, available: 100 }, from, to, mid).status,
    ).toBe("ok")
    // Early in the month nothing is extrapolated; past months have no pace.
    const early = new Date("2026-11-02T17:00:00.000Z")
    expect(
      budgetPace({ spent: 30, available: 100 }, from, to, early).projected,
    ).toBeNull()
    const later = new Date("2026-12-10T00:00:00.000Z")
    expect(
      budgetPace({ spent: 30, available: 100 }, from, to, later).daysLeft,
    ).toBeNull()
  })
})

describe("detectRecurring", () => {
  const now = new Date("2026-11-20T00:00:00.000Z")
  const tx = (
    key: string,
    iso: string,
    amount: number,
    extra: Partial<PatternTx> = {},
  ): PatternTx => ({
    occurredAt: new Date(iso),
    kind: "expense",
    key,
    name: key,
    counterpartyId: null,
    categoryId: "cat",
    accountId: "acct",
    assetCode: "IDR",
    decimals: 0,
    amount: BigInt(amount),
    recurringRuleId: null,
    ...extra,
  })
  test("monthly subscription with a steady amount", () => {
    const s = detectRecurring(
      [
        "2026-07-05",
        "2026-08-05",
        "2026-09-06",
        "2026-10-05",
        "2026-11-05",
      ].map((d) => tx("Netflix", `${d}T10:00:00Z`, 186000)),
      now,
    )
    expect(s).toHaveLength(1)
    expect(s[0]).toMatchObject({
      name: "Netflix",
      interval: "monthly",
      amount: "186000",
      variable: false,
      occurrences: 5,
    })
    expect(s[0]?.nextAt.slice(0, 10)).toBe("2026-12-05")
  })
  test("bill with a varying amount is marked variable", () => {
    const s = detectRecurring(
      [
        ["2026-08-20", 410000],
        ["2026-09-21", 395000],
        ["2026-10-20", 450000],
        ["2026-11-19", 420000],
      ].map(([d, a]) => tx("PLN", `${d}T10:00:00Z`, a as number)),
      now,
    )
    expect(s[0]).toMatchObject({ interval: "monthly", variable: true })
  })
  test("weekly", () => {
    const s = detectRecurring(
      ["2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13"].map((d) =>
        tx("Laundry", `${d}T10:00:00Z`, 50000),
      ),
      now,
    )
    expect(s[0]?.interval).toBe("weekly")
  })
  test("not recurring: random shop visits, stopped, too few, already a rule", () => {
    const shop = [
      "2026-10-01",
      "2026-10-03",
      "2026-10-17",
      "2026-11-02",
      "2026-11-04",
    ].map((d, i) => tx("Indomaret", `${d}T10:00:00Z`, 20000 + i * 17000))
    const stopped = [
      "2026-03-05",
      "2026-04-05",
      "2026-05-05",
      "2026-06-05",
    ].map((d) => tx("Gym", `${d}T10:00:00Z`, 300000))
    const few = ["2026-10-05", "2026-11-05"].map((d) =>
      tx("Spotify", `${d}T10:00:00Z`, 55000),
    )
    const ruled = ["2026-09-01", "2026-10-01", "2026-11-01"].map((d) =>
      tx("Rent", `${d}T10:00:00Z`, 3000000, { recurringRuleId: "r1" }),
    )
    expect(
      detectRecurring([...shop, ...stopped, ...few, ...ruled], now),
    ).toEqual([])
  })
})
