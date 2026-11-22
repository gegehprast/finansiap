import { describe, expect, test } from "bun:test"
import { normalizeName } from "@/services/counterparties"
import {
  bucketCharges,
  classifyCharge,
  dropOverlapRepeats,
  ExtractionSchema,
  fixThousandsSeparators,
  missingParts,
  taxIncludedInItems,
  totalsMismatch,
} from "@/services/inference/extraction"
import { contextSize } from "@/services/inference/ollama"
import { advance } from "@/services/recurring"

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
