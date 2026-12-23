import createClient from "openapi-fetch"
import type { components, operations, paths } from "@/generated/openapi"
import { ENGINE_ORIGIN, engineFetch } from "@/lib/engine"

/**
 * Typed API client. Requests never leave the device: engineFetch hands
 * them to the in-app engine (packages/core).
 */
export const api = createClient<paths>({
  baseUrl: ENGINE_ORIGIN,
  fetch: engineFetch,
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

/** Raw request to the engine (multipart uploads, blobs, CSV). */
export function appFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return engineFetch(new Request(ENGINE_ORIGIN + path, init))
}

export async function appJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await appFetch(path, init)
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
export type TxKind = TransactionInput["kind"]
