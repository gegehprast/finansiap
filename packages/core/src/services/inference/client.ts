import { err, ok, type Result } from "@bunkit/result"
import { config } from "@core/config"
import { ServiceUnavailableError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { outboundFetch } from "@core/core/net"
import { getScanner, type ScannerSettings } from "@core/services/settings"

/**
 * Scanner client. The endpoint is the user's (services/settings.ts):
 * - Ollama (detected via /api/version): native /api/chat, which lets us size
 *   the context per request, turn thinking off and offload layers on OOM.
 * - Anything else: OpenAI-compatible /chat/completions with a JSON schema
 *   (LM Studio, llama.cpp, vLLM, hosted APIs).
 * Receipt images go to that endpoint and nowhere else.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant"
  content: string
  /** Base64 images (no data: prefix). */
  images?: string[]
}

export type Provider = "ollama" | "openai"

export interface ModelInfo {
  /** Model can "think" (e.g. qwen3.5); we turn that off for extraction. */
  thinking: boolean
  /** Number of transformer blocks, for partial GPU offload on OOM. */
  layers: number | null
}

export type InferenceFailure =
  | "out_of_memory"
  | "truncated"
  | "not_configured"
  | "other"

export class InferenceError extends ServiceUnavailableError {
  public readonly retryable: boolean
  public readonly kind: InferenceFailure
  public constructor(
    message: string,
    retryable: boolean,
    kind: InferenceFailure = "other",
  ) {
    super(message)
    this.retryable = retryable
    this.kind = kind
  }
}

/** Longest answer we accept. A full receipt is ~1k tokens of JSON. */
const MAX_ANSWER_TOKENS = 3072

const OOM_RE = /out of memory|cudaMalloc failed|failed to allocate/i

export const NOT_CONFIGURED =
  "No scanner set up yet. Add one in More → Scanner, then read this scan again."

/** Ollama's own API lives at the root, its OpenAI one under /v1. */
function ollamaRoot(url: string): string {
  return url.replace(/\/v1\/?$/, "")
}

const providerCache = new Map<string, Provider>()

/** Ollama answers /api/version; anything else is treated as OpenAI-compatible. */
export async function detectProvider(url: string): Promise<Provider> {
  const hit = providerCache.get(url)
  if (hit) return hit
  let provider: Provider = "openai"
  try {
    const res = await outboundFetch(`${ollamaRoot(url)}/api/version`, {
      signal: AbortSignal.timeout(4000),
    })
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as {
        version?: unknown
      } | null
      if (body && typeof body.version === "string") provider = "ollama"
    }
  } catch {
    // unreachable now; decide again next time
    return provider
  }
  providerCache.set(url, provider)
  return provider
}

async function scanner(): Promise<ScannerSettings | null> {
  const s = await getScanner()
  return s.isOk() ? s.value : null
}

function authHeaders(s: ScannerSettings): Record<string, string> {
  return s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}
}

const modelInfoCache = new Map<string, ModelInfo>()

/** Capabilities and layer count of an Ollama model (cached). */
export async function modelInfo(): Promise<ModelInfo> {
  const s = await scanner()
  const none = { thinking: false, layers: null }
  if (!s || (await detectProvider(s.url)) !== "ollama") return none
  const key = `${s.url}|${s.model}`
  const cached = modelInfoCache.get(key)
  if (cached) return cached
  try {
    const res = await outboundFetch(`${ollamaRoot(s.url)}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(s) },
      body: JSON.stringify({ model: s.model }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return none
    const body = (await res.json()) as {
      capabilities?: string[]
      model_info?: Record<string, unknown>
    }
    const blockCount = Object.entries(body.model_info ?? {}).find(([k]) =>
      k.endsWith(".block_count"),
    )?.[1]
    const info: ModelInfo = {
      thinking: (body.capabilities ?? []).includes("thinking"),
      layers: typeof blockCount === "number" ? blockCount : null,
    }
    modelInfoCache.set(key, info)
    return info
  } catch {
    return none
  }
}

/**
 * Context window (tokens) for one request: prompt + images + text + answer,
 * with headroom. The KV cache Ollama reserves grows with this number, so a
 * receipt shouldn't ask for 16k: on a 10 GB card that pushed model layers to
 * the CPU and left no room for the vision encoder.
 */
export function contextSize(imageCount: number, textChars: number): number {
  const PROMPT = 2000 // system prompt incl. wallets/categories
  const ANSWER = MAX_ANSWER_TOKENS
  const PER_IMAGE = 2000 // uploads are capped at ~1.6 MP ≈ 1.6k vision tokens
  const needed =
    PROMPT + ANSWER + imageCount * PER_IMAGE + Math.ceil(textChars / 3)
  const rounded = Math.ceil(needed / 2048) * 2048
  return Math.min(32768, Math.max(8192, rounded))
}

type ChatResult = Result<
  { content: string; model: string; durationMs: number },
  InferenceError
>

export async function chatJson(options: {
  messages: ChatMessage[]
  schema: object
  /** Ollama only. */
  numCtx?: number
  /** Ollama only: layers to put on the GPU (rest on CPU). */
  numGpu?: number
}): Promise<ChatResult> {
  const s = await scanner()
  if (!s)
    return err(new InferenceError(NOT_CONFIGURED, false, "not_configured"))
  const provider = await detectProvider(s.url)
  const started = Date.now()
  try {
    return provider === "ollama"
      ? await chatOllama(s, options, started)
      : await chatOpenAi(s, options, started)
  } catch (error) {
    const timeout =
      error instanceof DOMException && error.name === "TimeoutError"
    return err(
      new InferenceError(
        timeout
          ? "The scanner took too long to answer"
          : `Can't reach the scanner at ${s.url}`,
        true,
      ),
    )
  }
}

async function chatOllama(
  s: ScannerSettings,
  options: Parameters<typeof chatJson>[0],
  started: number,
): Promise<ChatResult> {
  const info = await modelInfo()
  const res = await outboundFetch(`${ollamaRoot(s.url)}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders(s) },
    body: JSON.stringify({
      model: s.model,
      messages: options.messages,
      format: options.schema,
      stream: false,
      keep_alive: config.OLLAMA_KEEP_ALIVE,
      // Thinking models would spend the context reasoning before the JSON.
      ...(info.thinking ? { think: false } : {}),
      options: {
        temperature: 0,
        num_ctx: options.numCtx ?? 8192,
        num_predict: MAX_ANSWER_TOKENS,
        ...(options.numGpu !== undefined ? { num_gpu: options.numGpu } : {}),
      },
    }),
    signal: AbortSignal.timeout(config.INFERENCE_TIMEOUT_MS),
  })
  const body = (await res.json().catch(() => ({}))) as {
    model?: string
    message?: { content?: string }
    done_reason?: string
    error?: string
  }
  if (!res.ok || body.error) {
    const message = body.error ?? `Ollama returned HTTP ${res.status}`
    if (OOM_RE.test(message)) {
      logger.warn("Ollama ran out of GPU memory", {
        numCtx: options.numCtx,
        numGpu: options.numGpu,
      })
      return err(
        new InferenceError(
          "The GPU ran out of memory. Close other GPU-heavy apps on the PC and try again.",
          true,
          "out_of_memory",
        ),
      )
    }
    // 404 = model not pulled; 400 = bad request — retrying won't help.
    return err(new InferenceError(message, res.status >= 500))
  }
  const content = body.message?.content ?? ""
  if (body.done_reason === "length") return err(truncated())
  return ok({
    content,
    model: body.model ?? s.model,
    durationMs: Date.now() - started,
  })
}

/** Guess an image's type from its first bytes (scans are JPEG or PNG). */
function imageMime(b64: string): string {
  if (b64.startsWith("iVBOR")) return "image/png"
  if (b64.startsWith("UklGR")) return "image/webp"
  if (b64.startsWith("R0lG")) return "image/gif"
  return "image/jpeg"
}

async function chatOpenAi(
  s: ScannerSettings,
  options: Parameters<typeof chatJson>[0],
  started: number,
): Promise<ChatResult> {
  const messages = options.messages.map((m) =>
    m.images?.length
      ? {
          role: m.role,
          content: [
            { type: "text", text: m.content },
            ...m.images.map((img) => ({
              type: "image_url",
              image_url: { url: `data:${imageMime(img)};base64,${img}` },
            })),
          ],
        }
      : { role: m.role, content: m.content },
  )
  const res = await outboundFetch(`${s.url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders(s) },
    body: JSON.stringify({
      model: s.model,
      messages,
      temperature: 0,
      max_tokens: MAX_ANSWER_TOKENS,
      response_format: {
        type: "json_schema",
        json_schema: { name: "receipt", schema: options.schema, strict: false },
      },
    }),
    signal: AbortSignal.timeout(config.INFERENCE_TIMEOUT_MS),
  })
  const body = (await res.json().catch(() => ({}))) as {
    model?: string
    choices?: Array<{
      message?: { content?: string | null }
      finish_reason?: string
    }>
    error?: { message?: string } | string
  }
  if (!res.ok || body.error) {
    const message =
      (typeof body.error === "string" ? body.error : body.error?.message) ??
      `The scanner returned HTTP ${res.status}`
    if (OOM_RE.test(message))
      return err(new InferenceError(message, true, "out_of_memory"))
    return err(
      new InferenceError(
        res.status === 401 || res.status === 403
          ? "The scanner refused the API key"
          : message,
        res.status >= 500 || res.status === 429,
      ),
    )
  }
  const choice = body.choices?.[0]
  if (choice?.finish_reason === "length") return err(truncated())
  return ok({
    content: choice?.message?.content ?? "",
    model: body.model ?? s.model,
    durationMs: Date.now() - started,
  })
}

function truncated(): InferenceError {
  return new InferenceError(
    "The model's answer was cut off before it finished",
    true,
    "truncated",
  )
}

export interface InferenceStatus {
  configured: boolean
  provider: Provider | null
  reachable: boolean
  url: string | null
  model: string | null
  modelAvailable: boolean
  models: string[]
  error: string | null
}

/** Can the scanner be reached, and does it have the chosen model? */
export async function inferenceStatus(
  override?: ScannerSettings,
): Promise<InferenceStatus> {
  const s = override ?? (await scanner())
  const base: InferenceStatus = {
    configured: !!s,
    provider: null,
    reachable: false,
    url: s?.url ?? null,
    model: s?.model ?? null,
    modelAvailable: false,
    models: [],
    error: null,
  }
  if (!s) return base
  try {
    const provider = await detectProvider(s.url)
    const res = await outboundFetch(
      provider === "ollama"
        ? `${ollamaRoot(s.url)}/api/tags`
        : `${s.url}/models`,
      { headers: authHeaders(s), signal: AbortSignal.timeout(4000) },
    )
    if (!res.ok)
      return {
        ...base,
        provider,
        error: `The scanner answered HTTP ${res.status}`,
      }
    const body = (await res.json()) as {
      models?: Array<{ name: string }>
      data?: Array<{ id: string }>
    }
    const models =
      provider === "ollama"
        ? (body.models ?? []).map((m) => m.name)
        : (body.data ?? []).map((m) => m.id)
    return {
      ...base,
      provider,
      reachable: true,
      models,
      // Some servers don't list models; trust the name then.
      modelAvailable: models.length === 0 || models.includes(s.model),
    }
  } catch (error) {
    return {
      ...base,
      error:
        error instanceof Error && error.name === "TimeoutError"
          ? `No answer from ${s.url}`
          : `Can't reach ${s.url}`,
    }
  }
}
