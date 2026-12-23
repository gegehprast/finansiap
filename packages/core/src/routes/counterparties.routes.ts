import { createRoute } from "@bunkit/server"
import { fail, requireUserId } from "@core/core/http"
import { authMiddleware } from "@core/middlewares/auth.middleware"
import {
  CounterpartySchema,
  CounterpartyUpdateSchema,
  deleteCounterparty,
  listCounterparties,
  mergeCounterparties,
  updateCounterparty,
} from "@core/services/counterparties"
import { z } from "zod"

const Ok = z.object({ ok: z.boolean() })

createRoute("GET", "/api/counterparties")
  .openapi({
    operationId: "listCounterparties",
    summary: "Merchants and people, with what is remembered about each",
    tags: ["Merchants"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(CounterpartySchema))
  .handler(async ({ ctx, res }) => {
    const list = await listCounterparties(requireUserId(ctx))
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("PATCH", "/api/counterparties/:id")
  .openapi({
    operationId: "updateCounterparty",
    summary: "Rename or correct a merchant's remembered category / wallet",
    tags: ["Merchants"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(CounterpartyUpdateSchema)
  .response(CounterpartySchema)
  .handler(async ({ ctx, params, body, res }) => {
    const cp = await updateCounterparty(requireUserId(ctx), params.id, body)
    if (cp.isErr()) return fail(res, cp.error)
    return res.ok(cp.value)
  })

createRoute("POST", "/api/counterparties/:id/merge")
  .openapi({
    operationId: "mergeCounterparty",
    summary: "Merge this merchant into another",
    tags: ["Merchants"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ into: z.uuid() }))
  .response(CounterpartySchema)
  .handler(async ({ ctx, params, body, res }) => {
    const cp = await mergeCounterparties(
      requireUserId(ctx),
      params.id,
      body.into,
    )
    if (cp.isErr()) return fail(res, cp.error)
    return res.ok(cp.value)
  })

createRoute("DELETE", "/api/counterparties/:id")
  .openapi({
    operationId: "deleteCounterparty",
    summary: "Delete a merchant no transaction uses",
    tags: ["Merchants"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await deleteCounterparty(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })
