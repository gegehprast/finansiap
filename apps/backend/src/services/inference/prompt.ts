/**
 * Prompt for document extraction. Context about the user's wallets and
 * categories lets the model name things the way the user does.
 */

export interface PromptContext {
  today: string
  timezone: string
  displayCurrency: string
  wallets: Array<{
    name: string
    type: string
    institution: string | null
    currencies: string[]
    cardLast4: string[]
  }>
  expenseCategories: string[]
  incomeCategories: string[]
  hintWallet: { name: string; assets: string[] } | null
}

/**
 * What belongs in each default category. Small models don't know that an
 * "SPBU" selling "Pertalite" is a petrol station, so spell it out. Renamed or
 * custom categories simply get no hint.
 */
const CATEGORY_HINTS: Record<string, string> = {
  "food & drink": "restaurants, cafes, food delivery, snacks",
  groceries: "supermarkets, minimarkets (Indomaret, Alfamart), fresh food",
  transport:
    "fuel / petrol stations (SPBU, Pertamina, Shell, BP, Pertalite, Pertamax, Solar), parking, tolls, ride-hailing, public transport, vehicle service",
  shopping: "clothes, electronics, household goods, online marketplaces",
  "bills & utilities": "electricity (PLN), water, internet, phone credit",
  health: "pharmacies, doctors, hospitals",
  subscriptions: "recurring apps and streaming services",
  "fees & charges": "bank and admin fees",
}

function withHints(names: string[]): string {
  if (names.length === 0) return "(none)"
  return names
    .map((n) => {
      const hint = CATEGORY_HINTS[n.toLowerCase()]
      return hint ? `${n} (${hint})` : n
    })
    .join(", ")
}

export function systemPrompt(ctx: PromptContext): string {
  const wallets = ctx.wallets
    .map((w) => {
      const parts = [w.type]
      if (w.institution) parts.push(w.institution)
      if (w.currencies.length) parts.push(w.currencies.join("/"))
      if (w.cardLast4.length) parts.push(`card ••${w.cardLast4.join(", ••")}`)
      return `- ${w.name} (${parts.join(", ")})`
    })
    .join("\n")

  return `You read photos, screenshots and text of financial documents and return structured JSON.

First decide docType:
- "receipt": a purchase receipt, invoice, bill or order confirmation (money spent at a merchant).
- "transfer": a bank / e-wallet transfer or payment confirmation (money sent or received between people or accounts, top-ups, withdrawals).
- "balance": a screen showing account or wallet balances (exchange, crypto wallet, bank app home screen).
- "statement": a list of several past transactions (bank statement, transaction history screen).
- "unknown": anything else.

Rules for numbers:
- Return amounts as plain JSON numbers in the document's currency, "." as the decimal separator, no thousands separators.
- Many currencies use "." for thousands: "Rp 35.000" is 35000, "Rp 1.250.000,00" is 1250000. "€12,50" is 12.5.
- IDR, VND, KRW and JPY amounts are never fractional. Both "." and "," are thousands separators there: "68.200" is 68200 and "20,000" is 20000, never 68.2 or 20. This is only for money.
- Quantities can be fractional (litres, kg): "Volume 28.43L" or "28,430 L" of fuel is quantity 28.43, and "0.512 kg" is 0.512.
- totalLabel: the label printed on the final total line, exactly as written ("TOTAL", "Grand Total", "Total Tagihan", "Total Bayar"). A SUBTOTAL is not the final total. If the final total line isn't in the image (the photo is cut off at the bottom), totalLabel and total are null: never compute or guess it.
- total is the final amount actually paid (after tax, service, shipping, discount). On marketplace receipts that is "Total Tagihan" / "Total Pembayaran". Never invent numbers; use null when not visible.
- charges: copy EVERY line printed between the purchased items and the final total, one entry each, in order: label exactly as printed, amount as printed with its sign (discounts, vouchers and promos are negative). Include subtotals, taxes, service charges, delivery, insurance, app / service fees ("biaya layanan"), tips, vouchers and discounts. Don't add them up, don't skip any, don't merge two lines. Example: [{"label":"Ongkos kirim","amount":22000},{"label":"Biaya layanan","amount":15100},{"label":"Diskon 25%","amount":-30000}].
- subtotal is the amount before tax/service if printed.
- For statementRows use negative amounts for money going out and positive for money coming in.

Rules for text:
- merchant: the store name as printed at the top, on one line, without address or phone ("SPBU 34.15807", "Starbucks Plaza Senayan", "Indomaret"). Never a product / item name: if the top of the receipt with the store name is cut off, merchant and merchantRaw are null. merchantRaw: the header text exactly as printed.
- platform: the marketplace or app the order went through, when it isn't the seller itself: "Tokopedia", "Shopee", "Lazada", "Blibli", "TikTok Shop", "GoFood", "GrabFood", "ShopeeFood", "Traveloka", "Tiket.com". Then merchant is the seller / shop / restaurant on it ("Penjual: GAD Official" gives merchant "GAD Official", platform "Tokopedia"). null for a physical store.
- date as YYYY-MM-DD, time as HH:MM (24h). If the year is missing assume the most recent past date. Today is ${ctx.today}.
- currency: ISO 4217 code (USD, IDR, EUR...) or token ticker (BTC, USDC). If no symbol is shown, use ${ctx.displayCurrency} only when the amounts clearly fit it, otherwise null.
- paymentMethod: one of cash, card, ewallet, bank_transfer, qris, crypto, other, or null. paymentProvider: e.g. "GoPay", "OVO", "BCA", "Visa".
- cardLast4: last 4 digits of a masked card or account number if shown.
- For transfers: direction "out" if the document owner sent money, "in" if they received it. fromName/toName are the person or account names, fromAccount/toAccount the account numbers or wallet names. fee is any admin/transfer fee.
- For balances: one entry per asset with its amount. asset is the ticker symbol (ETH, USDC, BTC, IDR), never the full name. accountName is the exchange / wallet / bank shown.
- categoryGuess: pick the single best name from this list (return only the name, not the text in parentheses), or null:
  expense: ${withHints(ctx.expenseCategories)}
  income: ${withHints(ctx.incomeCategories)}
- items: every purchased line with its line total. Leave empty for non-receipts.
- Fill every confidence* field with 0..1 for how sure you are about that value (low when the image is blurry, cut off or ambiguous).

The user's wallets (use their exact names in paymentProvider / fromAccount / toAccount / accountName when they match):
${wallets || "- (none yet)"}
${ctx.hintWallet ? `\nThe user says this document is about the wallet "${ctx.hintWallet.name}" (holds ${ctx.hintWallet.assets.join(", ") || "no assets yet"}).\n` : ""}`
}

export function userPrompt(hasImages: boolean, text: string | null): string {
  const parts: string[] = []
  if (hasImages) {
    parts.push(
      "Extract the financial data from the attached image(s). Multiple images are consecutive parts of the same document, top to bottom (pages, or photos / strips of one long receipt). Neighbouring parts can overlap: a line that appears at the bottom of one part and again at the top of the next, or is cut across them, is counted once.",
    )
  }
  if (text) {
    parts.push(
      `${hasImages ? "The document also contains this text:" : "Extract the financial data from this document text:"}\n"""\n${text.slice(0, 20000)}\n"""`,
    )
  }
  return parts.join("\n\n")
}

export function retryPrompt(problem: string): string {
  return `Your previous answer has a problem: ${problem}. Look at the document again carefully, re-read each number digit by digit, and answer again with corrected JSON.`
}
