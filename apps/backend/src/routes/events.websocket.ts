import { createTokenAuth, createWebSocketRoute } from "@bunkit/server"
import { z } from "zod"
import { verifyToken } from "@/auth/auth.service"
import { server } from "@/core/server"
import { userTopic } from "@/services/events"

/**
 * /ws — one connection per open app. The server only pushes; clients use
 * events as hints to refetch (and to pop the confirm sheet when a scan is
 * ready). Token goes in ?token= because browsers can't set WS headers.
 */
const ServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("changed"),
    scopes: z.array(
      z.enum([
        "transactions",
        "wallets",
        "categories",
        "budgets",
        "receipts",
        "recurring",
        "settings",
      ]),
    ),
  }),
  z.object({
    type: z.literal("receipt"),
    receiptId: z.string(),
    status: z.string(),
    docType: z.string().nullish(),
    error: z.string().nullish(),
  }),
  z.object({ type: z.literal("hello"), userId: z.string() }),
  z.object({ type: z.literal("pong"), at: z.number() }),
])

const wsAuth = createTokenAuth(async (token: string) => {
  const result = await verifyToken(token)
  return result.isOk() ? { id: result.value.userId } : null
})

createWebSocketRoute("/ws", server)
  .serverMessages(ServerMessageSchema)
  .authenticate(wsAuth)
  .onConnect((ws, ctx) => {
    if (!ctx.user) return
    ws.subscribe(userTopic(ctx.user.id))
    ws.send({ type: "hello", userId: ctx.user.id })
  })
  .on("ping", z.object({}).passthrough(), (ws) => {
    ws.send({ type: "pong", at: Date.now() })
  })
  .build()
