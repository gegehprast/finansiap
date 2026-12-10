import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { redis } from "@/core/redis"
import { getDatabase } from "@/db/client"
import { seedAssets } from "@/db/seed"
import { runDueRules } from "@/services/recurring"
import {
  assertTestDatabase,
  createTestServer,
  type TestServer,
} from "../test-server"

/**
 * End-to-end ledger behaviour over HTTP: registration rules, wallets,
 * every transaction kind, access control between users, reports.
 * Runs against the test database, which is wiped first.
 */

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked field by field
type J = any

let server: TestServer
let BASE = ""

async function api(
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data: J = text
  try {
    data = JSON.parse(text)
  } catch {}
  return { status: res.status, data }
}

async function wipe() {
  assertTestDatabase()
  const db = getDatabase()
  if (db.isErr()) throw db.error
  await db.value.execute(sql`TRUNCATE users, wallets, receipts, assets CASCADE`)
  await redis().send("FLUSHDB", [])
  await seedAssets()
}

let admin = ""
let member = ""
let bca: J
let gopay: J
let ledger: J
let foodId = ""

beforeAll(async () => {
  server = await createTestServer()
  const started = await server.start()
  if (started.isErr()) throw started.error
  BASE = server.getBaseUrl()
  await wipe()
})

afterAll(async () => {
  await server.stop()
})

describe("registration", () => {
  test("first user becomes admin without an invite", async () => {
    const status = await api(null, "GET", "/auth/status")
    expect(status.data).toEqual({ hasUsers: false, signupOpen: true })
    const res = await api(null, "POST", "/auth/register", {
      email: "Owner@Example.com",
      password: "password123",
      displayCurrency: "IDR",
    })
    expect(res.status).toBe(201)
    expect(res.data.user.role).toBe("admin")
    expect(res.data.user.email).toBe("owner@example.com")
    expect(res.data.user.displayCurrency).toBe("IDR")
    admin = res.data.token
  })

  test("later users need an invite", async () => {
    const denied = await api(null, "POST", "/auth/register", {
      email: "member@example.com",
      password: "password123",
    })
    expect(denied.status).toBe(403)

    const invite = await api(admin, "POST", "/api/admin/invites", {
      note: "test",
    })
    expect(invite.status).toBe(201)
    const ok = await api(null, "POST", "/auth/register", {
      email: "member@example.com",
      password: "password123",
      inviteCode: invite.data.code,
    })
    expect(ok.status).toBe(201)
    expect(ok.data.user.role).toBe("member")
    member = ok.data.token

    const reused = await api(null, "POST", "/auth/register", {
      email: "third@example.com",
      password: "password123",
      inviteCode: invite.data.code,
    })
    expect(reused.status).toBe(403)
  })

  test("duplicate email is rejected", async () => {
    const invite = await api(admin, "POST", "/api/admin/invites", {})
    const res = await api(null, "POST", "/auth/register", {
      email: "member@example.com",
      password: "password123",
      inviteCode: invite.data.code,
    })
    expect(res.status).toBe(409)
  })

  test("login works and wrong password is 401", async () => {
    expect(
      (
        await api(null, "POST", "/auth/login", {
          email: "owner@example.com",
          password: "password123",
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await api(null, "POST", "/auth/login", {
          email: "owner@example.com",
          password: "nope-nope",
        })
      ).status,
    ).toBe(401)
  })

  test("admin routes are admin-only", async () => {
    expect((await api(member, "GET", "/api/admin/users")).status).toBe(403)
    expect((await api(admin, "GET", "/api/admin/users")).data).toHaveLength(2)
  })

  test("new users get default categories", async () => {
    const cats = await api(admin, "GET", "/api/categories")
    expect(cats.data.length).toBeGreaterThan(10)
    foodId = cats.data.find((c: J) => c.name === "Food & Drink").id
  })
})

describe("wallets and transactions", () => {
  test("create wallets with opening balances", async () => {
    bca = (
      await api(admin, "POST", "/api/wallets", {
        name: "BCA",
        type: "bank",
        cardLast4: ["4421"],
        holdings: [{ assetCode: "IDR", openingBalance: "1000000" }],
      })
    ).data
    gopay = (
      await api(admin, "POST", "/api/wallets", {
        name: "GoPay",
        type: "ewallet",
        holdings: [{ assetCode: "IDR" }],
      })
    ).data
    ledger = (
      await api(admin, "POST", "/api/wallets", {
        name: "Ledger",
        type: "crypto",
        network: "ethereum",
        holdings: [
          { assetCode: "ETH", openingBalance: "1.000000000000000001" },
          { assetCode: "USDC", openingBalance: "500" },
        ],
      })
    ).data
    expect(bca.accounts[0].balance).toBe("1000000")
    expect(gopay.accounts[0].balance).toBe("0")
    const eth = ledger.accounts.find((a: J) => a.assetCode === "ETH")
    expect(eth.balance).toBe("1.000000000000000001")
  })

  test("unknown asset is a validation error", async () => {
    const res = await api(admin, "POST", "/api/wallets", {
      name: "X",
      type: "crypto",
      holdings: [{ assetCode: "NOPE" }],
    })
    expect(res.status).toBe(400)
  })

  test("expense, transfer with fee, exchange", async () => {
    const expense = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "25000",
      counterparty: "Kopi Kenangan",
      categoryId: foodId,
    })
    expect(expense.status).toBe(201)
    expect(expense.data.legs).toHaveLength(1)
    expect(expense.data.legs[0].amount).toBe("-25000")
    expect(expense.data.counterparty.name).toBe("Kopi Kenangan")

    const transfer = await api(admin, "POST", "/api/transactions", {
      kind: "transfer",
      accountId: bca.accounts[0].id,
      toAccountId: gopay.accounts[0].id,
      amount: "100000",
      fee: "2500",
    })
    expect(transfer.status).toBe(201)
    const legs = transfer.data.legs.map((l: J) => [
      l.walletName,
      l.amount,
      l.isFee,
    ])
    expect(legs).toContainEqual(["BCA", "-100000", false])
    expect(legs).toContainEqual(["GoPay", "100000", false])
    expect(legs).toContainEqual(["BCA", "-2500", true])

    // Used categories rank above unused ones.
    const cats = (await api(admin, "GET", "/api/categories")).data as J[]
    const food = cats.find((c) => c.id === foodId)
    expect(food.usage).toBeGreaterThan(0.9)
    expect(cats.find((c) => c.name === "Shopping").usage).toBe(0)

    const usdc = ledger.accounts.find((a: J) => a.assetCode === "USDC")
    const eth = ledger.accounts.find((a: J) => a.assetCode === "ETH")
    const exchange = await api(admin, "POST", "/api/transactions", {
      kind: "exchange",
      accountId: usdc.id,
      amount: "100",
      toAccountId: eth.id,
      toAmount: "0.03",
    })
    expect(exchange.status).toBe(201)

    const wallets = (await api(admin, "GET", "/api/wallets")).data
    const balance = (name: string, code: string) =>
      wallets
        .find((w: J) => w.name === name)
        .accounts.find((a: J) => a.assetCode === code).balance
    expect(balance("BCA", "IDR")).toBe("872500")
    expect(balance("GoPay", "IDR")).toBe("100000")
    expect(balance("Ledger", "USDC")).toBe("400")
    expect(balance("Ledger", "ETH")).toBe("1.030000000000000001")
  })

  test("receipt lines keep their kind (items + tax breakdown)", async () => {
    const res = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: gopay.accounts[0].id,
      amount: "135000",
      counterparty: "Beard Papa",
      lineItems: [
        { name: "Kwetiau", quantity: "1", amount: "90909" },
        { name: "Jeruk", amount: "31818" },
        { kind: "tax", name: "Tax", amount: "12273" },
      ],
    })
    expect(res.status).toBe(201)
    expect(
      res.data.lineItems.map((l: J) => [l.kind, l.name, l.amount]),
    ).toEqual([
      ["item", "Kwetiau", "90909"],
      ["item", "Jeruk", "31818"],
      ["tax", "Tax", "12273"],
    ])
    // Clean up so later balance assertions are unaffected.
    await api(admin, "DELETE", `/api/transactions/${res.data.id}`)
  })

  test("marketplace order: seller, platform, shipping and vouchers", async () => {
    const res = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: gopay.accounts[0].id,
      amount: "379040",
      counterparty: "GAD Official",
      platform: "Tokopedia",
      lineItems: [
        { name: "Ringke protector", quantity: "1", amount: "399000" },
        { name: "Proteksi Produk", quantity: "1", amount: "13450" },
        { kind: "shipping", name: "Shipping & fees", amount: "14000" },
        { kind: "discount", name: "Discount", amount: "47410" },
      ],
    })
    expect(res.status).toBe(201)
    expect(res.data.counterparty.name).toBe("GAD Official")
    expect(res.data.platform).toBe("Tokopedia")
    expect(res.data.lineItems.map((l: J) => l.kind)).toEqual([
      "item",
      "item",
      "shipping",
      "discount",
    ])
    const found = await api(admin, "GET", "/api/transactions?q=tokopedia")
    expect(found.data.items.map((t: J) => t.id)).toContain(res.data.id)
    expect((await api(admin, "GET", "/api/platforms")).data).toEqual([
      "Tokopedia",
    ])
    await api(admin, "DELETE", `/api/transactions/${res.data.id}`)
  })

  test("filters take several wallets, categories and kinds", async () => {
    const ids = (q: string) =>
      api(admin, "GET", `/api/transactions?limit=200&${q}`).then(
        (r) => r.data.items as J[],
      )
    const bcaOnly = await ids(`walletIds=${bca.id}`)
    const gopayOnly = await ids(`walletIds=${gopay.id}`)
    const both = await ids(`walletIds=${bca.id},${gopay.id}`)
    expect(both.length).toBeGreaterThan(0)
    for (const t of [...bcaOnly, ...gopayOnly])
      expect(both.map((x) => x.id)).toContain(t.id)

    const kinds = await ids("kinds=expense,transfer")
    expect(kinds.length).toBeGreaterThan(0)
    for (const t of kinds) expect(["expense", "transfer"]).toContain(t.kind)

    const food = await ids(`categoryIds=${foodId}`)
    const foodOrNone = await ids(`categoryIds=${foodId},none`)
    expect(food.length).toBeGreaterThan(0)
    expect(foodOrNone.length).toBeGreaterThan(food.length)
    for (const t of foodOrNone)
      expect([foodId, undefined]).toContain(t.category?.id)

    expect(
      (await api(admin, "GET", "/api/transactions?kinds=expense,banana"))
        .status,
    ).toBe(400)
  })

  test("validation: same account, cross-asset without toAmount, zero amount", async () => {
    const same = await api(admin, "POST", "/api/transactions", {
      kind: "transfer",
      accountId: bca.accounts[0].id,
      toAccountId: bca.accounts[0].id,
      amount: "1",
    })
    expect(same.status).toBe(400)
    const cross = await api(admin, "POST", "/api/transactions", {
      kind: "transfer",
      accountId: bca.accounts[0].id,
      toAccountId: ledger.accounts[0].id,
      amount: "1",
    })
    expect(cross.status).toBe(400)
    const zero = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "0",
    })
    expect(zero.status).toBe(400)
  })

  test("soft delete removes from balance; restore brings it back", async () => {
    const tx = (
      await api(admin, "POST", "/api/transactions", {
        kind: "expense",
        accountId: gopay.accounts[0].id,
        amount: "10000",
      })
    ).data
    const bal = async () =>
      (await api(admin, "GET", `/api/wallets/${gopay.id}`)).data.accounts[0]
        .balance
    expect(await bal()).toBe("90000")
    expect(
      (await api(admin, "DELETE", `/api/transactions/${tx.id}`)).status,
    ).toBe(200)
    expect(await bal()).toBe("100000")
    expect(
      (await api(admin, "POST", `/api/transactions/${tx.id}/restore`)).status,
    ).toBe(200)
    expect(await bal()).toBe("90000")
  })

  test("update replaces legs; status flag works", async () => {
    const tx = (
      await api(admin, "POST", "/api/transactions", {
        kind: "expense",
        accountId: gopay.accounts[0].id,
        amount: "5000",
        status: "needs_review",
      })
    ).data
    expect(tx.status).toBe("needs_review")
    const updated = await api(admin, "PUT", `/api/transactions/${tx.id}`, {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "7000",
    })
    expect(updated.status).toBe(200)
    expect(updated.data.legs[0].walletName).toBe("BCA")
    expect(updated.data.legs[0].amount).toBe("-7000")
    expect(updated.data.status).toBe("confirmed")
    const flagged = await api(
      admin,
      "PATCH",
      `/api/transactions/${tx.id}/status`,
      {
        status: "needs_review",
        reviewNote: "check",
      },
    )
    expect(flagged.data.status).toBe("needs_review")
    const review = await api(
      admin,
      "GET",
      "/api/transactions?status=needs_review",
    )
    expect(review.data.items.map((t: J) => t.id)).toContain(tx.id)
  })

  test("search and pagination", async () => {
    const found = await api(admin, "GET", "/api/transactions?q=kenangan")
    expect(found.data.items).toHaveLength(1)
    const page1 = await api(admin, "GET", "/api/transactions?limit=2")
    expect(page1.data.items).toHaveLength(2)
    expect(page1.data.nextCursor).toBeTruthy()
    const page2 = await api(
      admin,
      "GET",
      `/api/transactions?limit=2&cursor=${encodeURIComponent(page1.data.nextCursor)}`,
    )
    const ids1 = page1.data.items.map((t: J) => t.id)
    for (const t of page2.data.items) expect(ids1).not.toContain(t.id)
  })

  test("counterparty learns category and alias", async () => {
    const draft = await api(admin, "POST", "/api/quick-parse", {
      text: "kopi kenangan 30k",
    })
    expect(draft.data.draft.categoryId).toBe(foodId)
    expect(draft.data.draft.amount).toBe("30000")
  })

  test("a remembered category is trusted only after two saves agree", async () => {
    const cats = (await api(admin, "GET", "/api/categories")).data as J[]
    const shopping = cats.find((c) => c.name === "Shopping").id
    const groceries = cats.find((c) => c.name === "Groceries").id
    const save = (categoryId: string) =>
      api(admin, "POST", "/api/transactions", {
        kind: "expense",
        accountId: bca.accounts[0].id,
        amount: "10000",
        counterparty: "Warung Sari",
        categoryId,
      })
    const guess = async () =>
      (
        await api(admin, "POST", "/api/quick-parse", {
          text: "warung sari groceries 10k",
        })
      ).data.draft.categoryId

    const first = await save(shopping)
    // One save: what you type (or the model says) still wins.
    expect(await guess()).toBe(groceries)
    // Re-saving the same transaction is not a second confirmation.
    await api(admin, "PUT", `/api/transactions/${first.data.id}`, {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "12000",
      counterparty: "Warung Sari",
      categoryId: shopping,
    })
    expect(await guess()).toBe(groceries)
    // A second transaction agreeing: now the memory wins.
    await save(shopping)
    expect(await guess()).toBe(shopping)
    // A different category starts over.
    await save(groceries)
    const third = await api(admin, "POST", "/api/quick-parse", {
      text: "warung sari 10k",
    })
    expect(third.data.draft.categoryId).toBe(groceries)
  })

  test("merchants: rename keeps old spelling, merge moves transactions", async () => {
    const save = (counterparty: string) =>
      api(admin, "POST", "/api/transactions", {
        kind: "expense",
        accountId: bca.accounts[0].id,
        amount: "20000",
        counterparty,
      })
    const a = await save("SPBU 34.15807")
    const list = async () =>
      (await api(admin, "GET", "/api/counterparties")).data as J[]
    const spbu = (await list()).find((c) => c.name === "SPBU 34.15807")
    expect(spbu.transactionCount).toBe(1)
    expect(spbu.categoryTrusted).toBe(false)

    // Rename + pick a category: trusted at once, old name still matches.
    const cats = (await api(admin, "GET", "/api/categories")).data as J[]
    const transport = cats.find((c) => c.name === "Transport").id
    const renamed = await api(
      admin,
      "PATCH",
      `/api/counterparties/${spbu.id}`,
      {
        name: "Pertamina",
        categoryId: transport,
      },
    )
    expect(renamed.status).toBe(200)
    expect(renamed.data.aliases).toContain("spbu 34.15807")
    expect(renamed.data.categoryTrusted).toBe(true)
    const tx = await api(admin, "GET", `/api/transactions/${a.data.id}`)
    // The transaction keeps the name it was saved with.
    expect(tx.data.counterparty.name).toBe("SPBU 34.15807")
    expect(tx.data.counterparty.merchant).toBe("Pertamina")
    // A scan can file a new spelling under the merchant it matched.
    const filed = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "30000",
      counterparty: "SPBU 31.99999",
      counterpartyId: spbu.id,
      categoryId: transport,
    })
    expect(filed.data.counterparty.name).toBe("SPBU 31.99999")
    expect(filed.data.counterparty.merchant).toBe("Pertamina")
    const draft = await api(admin, "POST", "/api/quick-parse", {
      text: "spbu 34.15807 20k",
    })
    expect(draft.data.draft.categoryId).toBe(transport)

    // Merge a duplicate into it.
    const b = await save("Pom Bensin Serpong")
    const dup = (await list()).find((c) => c.name === "Pom Bensin Serpong")
    const merged = await api(
      admin,
      "POST",
      `/api/counterparties/${dup.id}/merge`,
      { into: spbu.id },
    )
    expect(merged.status).toBe(200)
    expect(merged.data.transactionCount).toBe(3)
    expect(merged.data.aliases).toContain("pom bensin serpong")
    const moved = await api(admin, "GET", `/api/transactions/${b.data.id}`)
    expect(moved.data.counterparty.name).toBe("Pom Bensin Serpong")
    expect(moved.data.counterparty.merchant).toBe("Pertamina")
    expect((await list()).some((c) => c.id === dup.id)).toBe(false)

    // Renaming onto an existing name is refused; in-use delete is refused.
    await save("Shell")
    const clash = await api(admin, "PATCH", `/api/counterparties/${spbu.id}`, {
      name: "shell",
    })
    expect(clash.status).toBe(409)
    expect(
      (await api(admin, "DELETE", `/api/counterparties/${spbu.id}`)).status,
    ).toBe(409)
    // Other users can't touch it.
    expect(
      (
        await api(member, "PATCH", `/api/counterparties/${spbu.id}`, {
          name: "x",
        })
      ).status,
    ).toBe(404)
  })

  test("quick parse: transfer and income", async () => {
    const t = (
      await api(admin, "POST", "/api/quick-parse", {
        text: "500rb bca to gopay",
      })
    ).data.draft
    expect(t.kind).toBe("transfer")
    expect(t.accountId).toBe(bca.accounts[0].id)
    expect(t.toAccountId).toBe(gopay.accounts[0].id)
    expect(t.amount).toBe("500000")
    const i = (
      await api(admin, "POST", "/api/quick-parse", { text: "+1.5jt gaji bca" })
    ).data.draft
    expect(i.kind).toBe("income")
    expect(i.amount).toBe("1500000")
  })
})

describe("sharing and access control", () => {
  test("other users cannot see or touch my wallets", async () => {
    expect((await api(member, "GET", "/api/wallets")).data).toHaveLength(0)
    expect((await api(member, "GET", `/api/wallets/${bca.id}`)).status).toBe(
      404,
    )
    expect(
      (await api(member, "GET", "/api/transactions")).data.items,
    ).toHaveLength(0)
    const spend = await api(member, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "1",
    })
    expect(spend.status).toBe(404)
  })

  test("viewer can read but not write", async () => {
    expect(
      (
        await api(admin, "POST", `/api/wallets/${bca.id}/members`, {
          email: "member@example.com",
          role: "viewer",
        })
      ).status,
    ).toBe(200)
    const wallets = (await api(member, "GET", "/api/wallets")).data
    expect(wallets.map((w: J) => [w.name, w.role])).toEqual([["BCA", "viewer"]])
    expect(
      (await api(member, "GET", "/api/transactions")).data.items.length,
    ).toBeGreaterThan(0)
    const spend = await api(member, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "1",
    })
    expect(spend.status).toBe(403)
  })

  test("transfers into a wallet I can't see stay hidden", async () => {
    // The BCA->GoPay transfer touches GoPay, which the member can't see.
    const items = (await api(member, "GET", "/api/transactions")).data.items
    expect(items.some((t: J) => t.kind === "transfer")).toBe(false)
  })

  test("editor can write; last owner cannot be removed", async () => {
    await api(admin, "POST", `/api/wallets/${bca.id}/members`, {
      email: "member@example.com",
      role: "editor",
    })
    const spend = await api(member, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "1",
    })
    expect(spend.status).toBe(201)
    const members = (await api(admin, "GET", `/api/wallets/${bca.id}/members`))
      .data
    const owner = members.find((m: J) => m.role === "owner")
    expect(
      (
        await api(
          admin,
          "DELETE",
          `/api/wallets/${bca.id}/members/${owner.userId}`,
        )
      ).status,
    ).toBe(409)
  })
})

describe("reports, budgets, recurring", () => {
  const now = new Date()
  const from = encodeURIComponent(
    new Date(now.getFullYear(), now.getMonth(), 1).toISOString(),
  )
  const to = encodeURIComponent(
    new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(),
  )

  test("summary uses the display currency and counts fees", async () => {
    const s = (
      await api(admin, "GET", `/api/summary?from=${from}&to=${to}&currency=IDR`)
    ).data
    expect(s.currency).toBe("IDR")
    expect(s.period.fees).toBe(2500)
    expect(s.period.expense).toBeGreaterThanOrEqual(25000)
    expect(s.reviewCount).toBe(1)
  })

  test("budgets track category spending", async () => {
    await api(admin, "PUT", "/api/budgets", {
      categoryId: foodId,
      amount: "100000",
      currency: "IDR",
    })
    const budgets = (
      await api(admin, "GET", `/api/budgets?from=${from}&to=${to}`)
    ).data
    expect(budgets[0].spent).toBe(25000)
    expect(budgets[0].amount).toBe(100000)
    expect(budgets[0].rollover).toBe(false)
    expect(budgets[0].available).toBe(100000)
    expect(["ok", "warn"]).toContain(budgets[0].status)
  })

  test("rollover carries this month's leftover into next month", async () => {
    await api(admin, "PUT", "/api/budgets", {
      categoryId: foodId,
      amount: "100000",
      currency: "IDR",
      rollover: true,
    })
    const next = (m: number) =>
      encodeURIComponent(
        new Date(now.getFullYear(), now.getMonth() + m, 1).toISOString(),
      )
    const b = (
      await api(admin, "GET", `/api/budgets?from=${next(1)}&to=${next(2)}`)
    ).data[0]
    expect(b.rollover).toBe(true)
    expect(b.carried).toBe(75000)
    expect(b.available).toBe(175000)
    expect(b.daysLeft).toBeNull()
    // Editing the amount keeps rollover on.
    await api(admin, "PUT", "/api/budgets", {
      categoryId: foodId,
      amount: "100000",
      currency: "IDR",
    })
    const again = (
      await api(admin, "GET", `/api/budgets?from=${from}&to=${to}`)
    ).data[0]
    expect(again.rollover).toBe(true)
    expect(again.carried).toBe(0)
  })

  test("trend report", async () => {
    const t = await api(
      admin,
      "GET",
      "/api/reports/trend?months=3&tz=Asia/Jakarta",
    )
    expect(t.status).toBe(200)
    expect(t.data.months).toHaveLength(3)
  })

  test("recurring rule catches up missed occurrences", async () => {
    const start = new Date(Date.now() - 65 * 86_400_000).toISOString()
    const rule = await api(admin, "POST", "/api/recurring", {
      name: "Netflix",
      interval: "monthly",
      startAt: start,
      template: {
        kind: "expense",
        accountId: bca.accounts[0].id,
        amount: "186000",
        counterparty: "Netflix",
      },
    })
    expect(rule.status).toBe(201)
    // Creating a rule triggers a run in the background; run again in case it lost the lock race.
    let items: J[] = []
    for (let i = 0; i < 20 && items.length < 3; i++) {
      await runDueRules()
      items = (await api(admin, "GET", "/api/transactions?q=netflix")).data
        .items
      if (items.length < 3) await Bun.sleep(100)
    }
    expect(items.length).toBe(3)
    const rules = (await api(admin, "GET", "/api/recurring")).data
    expect(new Date(rules[0].nextRunAt).getTime()).toBeGreaterThan(Date.now())
  })

  test("repeating payments are suggested as recurring, until dismissed", async () => {
    for (const daysAgo of [61, 31, 1]) {
      const r = await api(admin, "POST", "/api/transactions", {
        kind: "expense",
        accountId: bca.accounts[0].id,
        amount: "55000",
        counterparty: "Spotify",
        occurredAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      })
      expect(r.status).toBe(201)
    }
    const list = (await api(admin, "GET", "/api/recurring/suggestions")).data
    const spotify = list.find((s: J) => s.name === "Spotify")
    expect(spotify).toMatchObject({
      kind: "expense",
      interval: "monthly",
      amount: "55000",
      assetCode: "IDR",
      variable: false,
      occurrences: 3,
    })
    // Netflix already has a rule: not suggested.
    expect(list.some((s: J) => s.name === "Netflix")).toBe(false)
    // Suggestions follow wallet access: the member shares BCA, so sees it too.
    const theirs = (await api(member, "GET", "/api/recurring/suggestions")).data
    expect(theirs.some((s: J) => s.name === "Spotify")).toBe(true)

    await api(admin, "POST", "/api/recurring/suggestions/dismiss", {
      key: spotify.key,
    })
    const after = (await api(admin, "GET", "/api/recurring/suggestions")).data
    expect(after.some((s: J) => s.name === "Spotify")).toBe(false)
  })

  test("varying bills: estimate, confirm, and a real payment replaces the estimate", async () => {
    const day = 86_400_000
    for (const [daysAgo, amount] of [
      [92, "400000"],
      [62, "450000"],
      [31, "500000"],
    ] as const) {
      await api(admin, "POST", "/api/transactions", {
        kind: "expense",
        accountId: bca.accounts[0].id,
        amount,
        counterparty: "PLN Listrik",
        occurredAt: new Date(Date.now() - daysAgo * day).toISOString(),
      })
    }
    const rule = (
      await api(admin, "POST", "/api/recurring", {
        name: "Electricity",
        interval: "monthly",
        startAt: new Date(Date.now() - day).toISOString(),
        requireReview: true,
        template: {
          kind: "expense",
          accountId: bca.accounts[0].id,
          amount: "300000",
          counterparty: "PLN Listrik",
        },
      })
    ).data
    const pending = async () => {
      let items: J[] = []
      for (let i = 0; i < 20 && items.length === 0; i++) {
        await runDueRules()
        items = (
          await api(admin, "GET", "/api/transactions?q=pln&status=needs_review")
        ).data.items
        if (items.length === 0) await Bun.sleep(100)
      }
      return items
    }

    // The estimate is the average of the last 3 payments, not the usual amount.
    const [estimate] = await pending()
    expect(estimate.recurringRuleId).toBe(rule.id)
    expect(estimate.legs[0].amount).toBe("-450000")

    const history = (
      await api(admin, "GET", `/api/recurring/${rule.id}/history`)
    ).data
    expect(history.estimate).toBe("450000")
    expect(history.assetCode).toBe("IDR")
    expect(history.payments.map((p: J) => p.amount)).toEqual([
      "500000",
      "450000",
      "400000",
    ])

    const confirmed = await api(
      admin,
      "POST",
      `/api/transactions/${estimate.id}/confirm-amount`,
      { amount: "472500" },
    )
    expect(confirmed.status).toBe(200)
    expect(confirmed.data.status).toBe("confirmed")
    expect(confirmed.data.legs[0].amount).toBe("-472500")
    expect(confirmed.data.counterparty.name).toBe("PLN Listrik")

    // Next month's estimate comes due; paying the real bill replaces it.
    await api(admin, "PATCH", `/api/recurring/${rule.id}`, {
      startAt: new Date(Date.now() - 3600_000).toISOString(),
    })
    const [next] = await pending()
    expect(next.legs[0].amount).toBe("-474167")
    const paid = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "481000",
      counterparty: "PLN Listrik",
      occurredAt: new Date().toISOString(),
    })
    expect(paid.status).toBe(201)
    expect(paid.data.recurringRuleId).toBe(rule.id)
    expect(paid.data.status).toBe("confirmed")
    const gone = await api(admin, "GET", `/api/transactions/${next.id}`)
    expect(gone.status).toBe(404)
    const left = (
      await api(admin, "GET", "/api/transactions?q=pln&status=needs_review")
    ).data.items
    expect(left).toHaveLength(0)

    await api(admin, "DELETE", `/api/recurring/${rule.id}`)
  })

  test("CSV export has a row per leg", async () => {
    const res = await fetch(`${BASE}/api/export/transactions.csv`, {
      headers: { authorization: `Bearer ${admin}` },
    })
    expect(res.headers.get("content-type")).toContain("text/csv")
    const lines = (await res.text()).trim().split("\n")
    expect(lines[0]).toStartWith("date,kind,status")
    expect(lines.length).toBeGreaterThan(10)
  })
})

describe("net worth over time", () => {
  test("today's point matches the summary; backdated spending shows from its day", async () => {
    const now = new Date()
    const q = `from=${encodeURIComponent(new Date(now.getTime() - 86_400_000).toISOString())}&to=${encodeURIComponent(now.toISOString())}&currency=IDR`
    const s = (await api(admin, "GET", `/api/summary?${q}`)).data
    const nw = (
      await api(
        admin,
        "GET",
        "/api/reports/net-worth?range=3m&currency=IDR&tz=UTC",
      )
    ).data
    expect(nw.currency).toBe("IDR")
    expect(nw.stepDays).toBe(1)
    const last = nw.points.at(-1)
    expect(last.day).toBe(now.toISOString().slice(0, 10))
    expect(Math.abs(last.total - s.netWorth)).toBeLessThan(1)

    // Spend 50,000 forty days ago: points before that day are 50,000 higher
    // than they would be, i.e. the drop appears on that day.
    const past = new Date(now.getTime() - 40 * 86_400_000)
    const res = await api(admin, "POST", "/api/transactions", {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "50000",
      occurredAt: past.toISOString(),
    })
    expect(res.status).toBe(201)
    const after = (
      await api(
        admin,
        "GET",
        "/api/reports/net-worth?range=3m&currency=IDR&tz=UTC",
      )
    ).data
    const at = (day: string) =>
      after.points.find((p: J) => p.day === day)?.total as number
    const pastDay = past.toISOString().slice(0, 10)
    const dayBefore = new Date(past.getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10)
    expect(after.points[0].day <= dayBefore).toBe(true)
    expect(Math.round(at(dayBefore) - at(pastDay))).toBe(50000)
    expect(Math.round(last.total - after.points.at(-1).total)).toBe(50000)
    await api(admin, "DELETE", `/api/transactions/${res.data.id}`)
  })
})

describe("scans", () => {
  test("text upload is queued and duplicate is refused", async () => {
    const form = () => {
      const fd = new FormData()
      fd.set("text", "TOKO TEST\nTOTAL 10.000")
      fd.set("source", "paste")
      return fd
    }
    const headers = { authorization: `Bearer ${admin}` }
    const first = await fetch(`${BASE}/api/receipts`, {
      method: "POST",
      headers,
      body: form(),
    })
    expect(first.status).toBe(201)
    const body = (await first.json()) as J
    expect(body.status).toBe("queued")
    const dup = await fetch(`${BASE}/api/receipts`, {
      method: "POST",
      headers,
      body: form(),
    })
    expect(dup.status).toBe(409)
    const dupBody = (await dup.json()) as J
    expect(dupBody.details.receiptId).toBe(body.id)
    // Other users can't read it.
    expect((await api(member, "GET", `/api/receipts/${body.id}`)).status).toBe(
      404,
    )
    expect(
      (await api(admin, "POST", `/api/receipts/${body.id}/discard`)).status,
    ).toBe(200)
  })

  test("re-reading a saved scan keeps the transaction until replaced", async () => {
    const fd = new FormData()
    fd.set("text", "SPBU TEST\nPERTALITE 20.000")
    fd.set("source", "paste")
    const up = (await (
      await fetch(`${BASE}/api/receipts`, {
        method: "POST",
        headers: { authorization: `Bearer ${admin}` },
        body: fd,
      })
    ).json()) as J
    const input = {
      kind: "expense",
      accountId: bca.accounts[0].id,
      amount: "20",
      counterparty: "SPBU",
      receiptId: up.id,
    }
    const tx = await api(admin, "POST", "/api/transactions", input)
    expect(tx.status).toBe(201)
    let r = (await api(admin, "GET", `/api/receipts/${up.id}`)).data
    expect(r.status).toBe("done")

    // Read again: back in the queue, still linked, transaction untouched.
    r = (await api(admin, "POST", `/api/receipts/${up.id}/retry`, {})).data
    expect(r.status).toBe("queued")
    expect(r.transactionIds).toEqual([tx.data.id])
    const before = await api(admin, "GET", `/api/transactions/${tx.data.id}`)
    expect(before.data.legs[0].amount).toBe("-20")

    // Replace: update the same transaction from the new reading.
    const replaced = await api(
      admin,
      "PUT",
      `/api/transactions/${tx.data.id}`,
      {
        ...input,
        amount: "20000",
      },
    )
    expect(replaced.status).toBe(200)
    expect(replaced.data.legs[0].amount).toBe("-20000")
    r = (await api(admin, "GET", `/api/receipts/${up.id}`)).data
    expect(r.status).toBe("done")
    expect(r.transactionIds).toEqual([tx.data.id])

    // Once the transaction is deleted, a re-read starts fresh.
    await api(admin, "DELETE", `/api/transactions/${tx.data.id}`)
    r = (await api(admin, "POST", `/api/receipts/${up.id}/retry`, {})).data
    expect(r.transactionIds).toEqual([])
    await api(admin, "POST", `/api/receipts/${up.id}/discard`)
  })

  test("long receipt: add the next part to a scan", async () => {
    // 1x1 PNGs that differ in one byte, so each upload is a new file.
    const png = (n: number) => {
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        ),
        (c) => c.charCodeAt(0),
      )
      return new File([bytes, new Uint8Array([n])], `p${n}.png`, {
        type: "image/png",
      })
    }
    const headers = { authorization: `Bearer ${admin}` }
    const fd = new FormData()
    fd.append("files", png(1))
    fd.set("source", "camera")
    const created = (await (
      await fetch(`${BASE}/api/receipts`, { method: "POST", headers, body: fd })
    ).json()) as J
    expect(created.pageCount).toBe(1)

    const add = (files: File[], token = admin, position?: "start") => {
      const f = new FormData()
      for (const file of files) f.append("files", file)
      if (position) f.set("position", position)
      return fetch(`${BASE}/api/receipts/${created.id}/pages`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: f,
      })
    }
    const res = await add([png(2), png(3)])
    expect(res.status).toBe(200)
    const body = (await res.json()) as J
    expect(body.pageCount).toBe(3)
    expect(body.status).toBe("queued")
    // The top of the receipt, added afterwards, becomes the first part.
    expect((await add([png(9)], admin, "start")).status).toBe(200)
    const first = new Uint8Array(
      await (
        await fetch(`${BASE}/api/receipts/${created.id}/pages/0`, { headers })
      ).arrayBuffer(),
    )
    expect(first.at(-1)).toBe(9)
    // Over the 6-part limit, nothing, someone else's scan.
    expect((await add([png(4), png(5), png(6)])).status).toBe(400)
    expect((await add([])).status).toBe(400)
    expect((await add([png(8)], member)).status).toBe(404)
    await api(admin, "POST", `/api/receipts/${created.id}/discard`)
  })

  test("rejects non-image files", async () => {
    const fd = new FormData()
    fd.set(
      "files",
      new File(["#!/bin/sh"], "x.sh", { type: "application/x-sh" }),
    )
    const res = await fetch(`${BASE}/api/receipts`, {
      method: "POST",
      headers: { authorization: `Bearer ${admin}` },
      body: fd,
    })
    expect(res.status).toBe(400)
  })
})
