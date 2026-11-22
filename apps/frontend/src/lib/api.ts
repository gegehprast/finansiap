import createClient from "openapi-fetch"
import type { components, operations, paths } from "@/generated/openapi"

/**
 * Typed API client. Same origin in production (backend serves the app) and
 * via the Vite proxy in development.
 */
export const api = createClient<paths>({ baseUrl: "" })

const TOKEN_KEY = "fa.token"
let token: string | null = readToken()

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function getToken(): string | null {
  return token
}

export function setToken(next: string | null): void {
  token = next
  try {
    if (next) localStorage.setItem(TOKEN_KEY, next)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // private mode: keep in memory only
  }
  for (const fn of tokenListeners) fn(next)
}

const tokenListeners = new Set<(t: string | null) => void>()
export function onTokenChange(fn: (t: string | null) => void): () => void {
  tokenListeners.add(fn)
  return () => tokenListeners.delete(fn)
}

api.use({
  onRequest({ request }) {
    if (token) request.headers.set("Authorization", `Bearer ${token}`)
    return request
  },
  onResponse({ response }) {
    if (
      response.status === 401 &&
      token &&
      !response.url.includes("/auth/login")
    ) {
      setToken(null)
    }
    return response
  },
})

export class ApiError extends Error {
  public readonly status: number
  public readonly code: string | undefined
  public readonly details: unknown

  public constructor(
    status: number,
    message: string,
    code?: string,
    details?: unknown,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }

  /** First field-level message, if the server sent validation details. */
  public get fieldMessage(): string | null {
    if (Array.isArray(this.details)) {
      const first = this.details[0] as
        | { field?: string; message?: string; path?: string }
        | undefined
      if (first?.message) return first.message
    }
    return null
  }
}

interface ErrorBody {
  message?: string
  code?: string
  details?: unknown
}

/** Unwrap an openapi-fetch result: return data or throw ApiError. */
export function unwrap<T>(result: {
  data?: T
  error?: unknown
  response: Response
}): T {
  if (result.error !== undefined || !result.response.ok) {
    const body = (result.error ?? {}) as ErrorBody
    throw new ApiError(
      result.response.status,
      body.message ?? `Request failed (${result.response.status})`,
      body.code,
      body.details,
    )
  }
  return result.data as T
}

/** Raw fetch with auth (for multipart uploads, blobs and CSV). */
export async function authFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers)
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const res = await fetch(path, { ...init, headers })
  if (res.status === 401 && token) setToken(null)
  return res
}

export async function authJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await authFetch(path, init)
  const body = (await res.json().catch(() => ({}))) as T & ErrorBody
  if (!res.ok) {
    throw new ApiError(
      res.status,
      body.message ?? `Request failed (${res.status})`,
      body.code,
      body.details,
    )
  }
  return body
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.fieldMessage ?? error.message
  if (error instanceof Error) return error.message
  return "Something went wrong"
}

// Schema aliases ------------------------------------------------------------
type S = components["schemas"]
export type User = S["User"]
export type Wallet = S["Wallet"]
export type Account = Wallet["accounts"][number]
export type Asset = S["Asset"]
export type Category = S["Category"]
export type Counterparty = S["Counterparty"]
export type Transaction = S["Transaction"]
export type TransactionInput = S["TransactionInput"]
export type Summary = S["Summary"]
export type CategoryReport = S["CategoryReport"]
export type Trend = S["Trend"]
export type NetWorth = S["NetWorth"]
export type NetWorthRange = NonNullable<
  NonNullable<operations["netWorthReport"]["parameters"]["query"]>["range"]
>
export type Budget = S["Budget"]
export type Recurring = S["Recurring"]
export type RecurringTemplate = S["RecurringInput"]["template"]
export type RecurringSuggestion = S["RecurringSuggestion"]
export type Receipt = S["Receipt"]
export type Draft = S["ReceiptDraft"]
export type DraftTx = Draft["transactions"][number]
export type DraftBalance = Draft["balances"][number]
export type Invite = S["Invite"]
export type TxKind = TransactionInput["kind"]
