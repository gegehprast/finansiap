import { createRoute } from "@bunkit/server"
import { fail, requireUserId } from "@core/core/http"
import { REDIS_KEYS, redis } from "@core/core/redis"
import { dbTry } from "@core/db/try"
import { authMiddleware } from "@core/middlewares/auth.middleware"
import { exportTransactionsCsv } from "@core/services/export"
import {
  DraftTxSchema,
  loadResolveContext,
} from "@core/services/inference/resolve"
import { quickParse } from "@core/services/quick-parse"
import {
  createRecurring,
  deleteRecurring,
  dismissRecurringSuggestion,
  listRecurring,
  RecurringHistorySchema,
  RecurringInputSchema,
  RecurringSchema,
  RecurringSuggestionSchema,
  recurringHistory,
  recurringSuggestions,
  toRecurringDto,
  updateRecurring,
} from "@core/services/recurring"
import {
  BudgetInputSchema,
  BudgetSchema,
  CategoryReportSchema,
  categoryReport,
  deleteBudget,
  listBudgets,
  NetWorthQuerySchema,
  NetWorthSchema,
  netWorthHistory,
  PeriodQuerySchema,
  ReportQuerySchema,
  SummarySchema,
  summary,
  TrendQuerySchema,
  TrendSchema,
  trend,
  upsertBudget,
} from "@core/services/reports"
import {
  confirmAmount,
  createTransaction,
  createTransactions,
  getTransaction,
  listPlatforms,
  listTransactions,
  setTransactionDeleted,
  setTransactionStatus,
  TransactionFilterSchema,
  TransactionInputSchema,
  TransactionSchema,
  updateTransaction,
} from "@core/services/transactions"
import { TX_STATUSES } from "@finansiap/shared"
import { z } from "zod"

const Ok = z.object({ ok: z.boolean() })

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

createRoute("GET", "/api/transactions")
  .openapi({
    operationId: "listTransactions",
    summary: "List / search transactions",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(TransactionFilterSchema)
  .response(
    z.object({
      items: z.array(TransactionSchema),
      nextCursor: z.string().nullable(),
    }),
  )
  .handler(async ({ ctx, query, res }) => {
    const list = await listTransactions(requireUserId(ctx), query)
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("POST", "/api/transactions")
  .openapi({
    operationId: "createTransaction",
    summary: "Create a transaction",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(TransactionInputSchema)
  .response(TransactionSchema)
  .handler(async ({ req, ctx, body, res }) => {
    const userId = requireUserId(ctx)
    // Idempotency: a double-tap with the same key returns the first result.
    const key = req.headers.get("idempotency-key")?.slice(0, 100)
    if (key) {
      const prior = await redis()
        .get(REDIS_KEYS.idempotency(userId, key))
        .catch(() => null)
      if (prior) {
        const existing = await getTransaction(userId, prior)
        if (existing.isOk()) return res.ok(existing.value)
      }
    }
    const tx = await createTransaction(userId, body)
    if (tx.isErr()) return fail(res, tx.error)
    if (key) {
      await redis()
        .set(REDIS_KEYS.idempotency(userId, key), tx.value.id, "EX", 600)
        .catch(() => undefined)
    }
    return res.created(tx.value)
  })

createRoute("POST", "/api/transactions/batch")
  .openapi({
    operationId: "createTransactions",
    summary: "Create several transactions atomically",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ items: z.array(TransactionInputSchema).min(1).max(500) }))
  .response(z.object({ ids: z.array(z.string()) }))
  .handler(async ({ ctx, body, res }) => {
    const result = await createTransactions(requireUserId(ctx), body.items)
    if (result.isErr()) return fail(res, result.error)
    return res.created({ ids: result.value })
  })

createRoute("GET", "/api/transactions/:id")
  .openapi({
    operationId: "getTransaction",
    summary: "Get a transaction",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(TransactionSchema)
  .handler(async ({ ctx, params, res }) => {
    const tx = await getTransaction(requireUserId(ctx), params.id)
    if (tx.isErr()) return fail(res, tx.error)
    return res.ok(tx.value)
  })

createRoute("PUT", "/api/transactions/:id")
  .openapi({
    operationId: "updateTransaction",
    summary: "Replace a transaction",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(TransactionInputSchema)
  .response(TransactionSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const tx = await updateTransaction(requireUserId(ctx), params.id, body)
    if (tx.isErr()) return fail(res, tx.error)
    return res.ok(tx.value)
  })

createRoute("POST", "/api/transactions/:id/confirm-amount")
  .openapi({
    operationId: "confirmTransactionAmount",
    summary: "Confirm with the real amount (varying recurring bills)",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    z.object({
      amount: z
        .string()
        .trim()
        .regex(/^(\d+(\.\d*)?|\.\d+)$/, "Must be a positive number"),
    }),
  )
  .response(TransactionSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const tx = await confirmAmount(requireUserId(ctx), params.id, body.amount)
    if (tx.isErr()) return fail(res, tx.error)
    return res.ok(tx.value)
  })

createRoute("PATCH", "/api/transactions/:id/status")
  .openapi({
    operationId: "setTransactionStatus",
    summary: "Mark reviewed / flag for review",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    z.object({
      status: z.enum(TX_STATUSES),
      reviewNote: z.string().max(1000).nullish(),
    }),
  )
  .response(TransactionSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const tx = await setTransactionStatus(
      requireUserId(ctx),
      params.id,
      body.status,
      body.reviewNote,
    )
    if (tx.isErr()) return fail(res, tx.error)
    return res.ok(tx.value)
  })

createRoute("DELETE", "/api/transactions/:id")
  .openapi({
    operationId: "deleteTransaction",
    summary: "Delete (restorable)",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await setTransactionDeleted(
      requireUserId(ctx),
      params.id,
      true,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/transactions/:id/restore")
  .openapi({
    operationId: "restoreTransaction",
    summary: "Undo delete",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await setTransactionDeleted(
      requireUserId(ctx),
      params.id,
      false,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/quick-parse")
  .openapi({
    operationId: "quickParse",
    summary: "Parse a one-line entry (no AI)",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    z.object({
      text: z.string().trim().min(1).max(500),
      tz: z.string().max(64).optional(),
    }),
  )
  .response(z.object({ draft: DraftTxSchema.nullable() }))
  .handler(async ({ ctx, body, res }) => {
    const userId = requireUserId(ctx)
    const draft = await dbTry(async (db) => {
      const resolveCtx = await loadResolveContext(db, userId, {
        timezone: body.tz,
      })
      return quickParse(db, resolveCtx, body.text)
    }, "Failed to parse")
    if (draft.isErr()) return fail(res, draft.error)
    return res.ok({ draft: draft.value })
  })

createRoute("GET", "/api/export/transactions.csv")
  .openapi({
    operationId: "exportCsv",
    summary: "Export transactions as CSV",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(TransactionFilterSchema.omit({ cursor: true, limit: true }))
  .handler(async ({ ctx, query, res }) => {
    const csv = await exportTransactionsCsv(requireUserId(ctx), query)
    if (csv.isErr()) return fail(res, csv.error)
    return new Response(csv.value, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="finansiap-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    })
  })

// ---------------------------------------------------------------------------
// Reports & budgets
// ---------------------------------------------------------------------------

createRoute("GET", "/api/summary")
  .openapi({
    operationId: "summary",
    summary: "Home screen numbers",
    tags: ["Reports"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(PeriodQuerySchema)
  .response(SummarySchema)
  .handler(async ({ ctx, query, res }) => {
    const result = await summary(requireUserId(ctx), query)
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("GET", "/api/reports/categories")
  .openapi({
    operationId: "categoryReport",
    summary: "Spending by category & counterparty",
    tags: ["Reports"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(ReportQuerySchema)
  .response(CategoryReportSchema)
  .handler(async ({ ctx, query, res }) => {
    const result = await categoryReport(requireUserId(ctx), query)
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("GET", "/api/reports/trend")
  .openapi({
    operationId: "trendReport",
    summary: "Monthly income / expense",
    tags: ["Reports"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(TrendQuerySchema)
  .response(TrendSchema)
  .handler(async ({ ctx, query, res }) => {
    const result = await trend(requireUserId(ctx), query)
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("GET", "/api/platforms")
  .openapi({
    operationId: "listPlatforms",
    summary: "Marketplaces / apps you've bought through",
    tags: ["Transactions"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(z.string()))
  .handler(async ({ ctx, res }) => {
    const result = await listPlatforms(requireUserId(ctx))
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("GET", "/api/reports/net-worth")
  .openapi({
    operationId: "netWorthReport",
    summary: "Net worth over time at each day's prices",
    tags: ["Reports"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(NetWorthQuerySchema)
  .response(NetWorthSchema)
  .handler(async ({ ctx, query, res }) => {
    const result = await netWorthHistory(requireUserId(ctx), query)
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("GET", "/api/budgets")
  .openapi({
    operationId: "listBudgets",
    summary: "Budgets with spending for a period",
    tags: ["Budgets"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(PeriodQuerySchema)
  .response(z.array(BudgetSchema))
  .handler(async ({ ctx, query, res }) => {
    const result = await listBudgets(requireUserId(ctx), query)
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("PUT", "/api/budgets")
  .openapi({
    operationId: "upsertBudget",
    summary: "Set a category budget",
    tags: ["Budgets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(BudgetInputSchema)
  .response(Ok)
  .handler(async ({ ctx, body, res }) => {
    const result = await upsertBudget(requireUserId(ctx), body)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("DELETE", "/api/budgets/:id")
  .openapi({
    operationId: "deleteBudget",
    summary: "Remove a budget",
    tags: ["Budgets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await deleteBudget(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

// ---------------------------------------------------------------------------
// Recurring
// ---------------------------------------------------------------------------

createRoute("GET", "/api/recurring")
  .openapi({
    operationId: "listRecurring",
    summary: "Recurring rules",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(RecurringSchema))
  .handler(async ({ ctx, res }) => {
    const list = await listRecurring(requireUserId(ctx))
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value.map(toRecurringDto))
  })

createRoute("GET", "/api/recurring/suggestions")
  .openapi({
    operationId: "recurringSuggestions",
    summary: "Payments that repeat but aren't a recurring rule yet",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(RecurringSuggestionSchema))
  .handler(async ({ ctx, res }) => {
    const list = await recurringSuggestions(requireUserId(ctx))
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("POST", "/api/recurring/suggestions/dismiss")
  .openapi({
    operationId: "dismissRecurringSuggestion",
    summary: "Stop suggesting this pattern",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ key: z.string().min(1).max(300) }))
  .response(Ok)
  .handler(async ({ ctx, body, res }) => {
    const result = await dismissRecurringSuggestion(
      requireUserId(ctx),
      body.key,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("GET", "/api/recurring/:id/history")
  .openapi({
    operationId: "recurringHistory",
    summary: "Past payments and the current estimate",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(RecurringHistorySchema)
  .handler(async ({ ctx, params, res }) => {
    const history = await recurringHistory(requireUserId(ctx), params.id)
    if (history.isErr()) return fail(res, history.error)
    return res.ok(history.value)
  })

createRoute("POST", "/api/recurring")
  .openapi({
    operationId: "createRecurring",
    summary: "Create recurring rule",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(RecurringInputSchema)
  .response(RecurringSchema)
  .handler(async ({ ctx, body, res }) => {
    const rule = await createRecurring(requireUserId(ctx), body)
    if (rule.isErr()) return fail(res, rule.error)
    return res.created(toRecurringDto(rule.value))
  })

createRoute("PATCH", "/api/recurring/:id")
  .openapi({
    operationId: "updateRecurring",
    summary: "Update recurring rule",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(RecurringInputSchema.partial())
  .response(RecurringSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const rule = await updateRecurring(requireUserId(ctx), params.id, body)
    if (rule.isErr()) return fail(res, rule.error)
    return res.ok(toRecurringDto(rule.value))
  })

createRoute("DELETE", "/api/recurring/:id")
  .openapi({
    operationId: "deleteRecurring",
    summary: "Delete recurring rule",
    tags: ["Recurring"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await deleteRecurring(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })
