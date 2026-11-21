import { err, ok, type Result } from "@bunkit/result"
import { config } from "@/config"
import { ServiceUnavailableError } from "@/core/errors"
import { logger } from "@/core/logger"

/**
 * Minimal Ollama client (native /api/chat with JSON-schema `format`).
 * https://github.com/ollama/ollama/blob/main/docs/api.md
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant"
  content: string
  images?: string[]
}

interface ChatResponse {
  model: string
  message?: { content?: string; thinking?: string }
  /** "stop" when finished, "length" when cut off by num_ctx / num_predict. */
  done_reason?: string
  total_duration?: number
  prompt_eval_count?: number
  eval_count?: number
  error?: string
}

interface ShowResponse {
  capabilities?: string[]
  model_info?: Record<string, unknown>
}

export interface ModelInfo {
  /** Model can "think" (e.g. qwen3.5); we turn that off for extraction. */
  thinking: boolean
  /** Number of transformer blocks, for partial GPU offload on OOM. */
  layers: number | null
}

const modelInfoCache = new Map<string, ModelInfo>()

/** Capabilities and layer count of a model (cached per model name). */
export async function modelInfo(model: string): Promise<ModelInfo> {
  const cached = modelInfoCache.get(model)
  if (cached) return cached
  try {
    const res = await fetch(`${config.OLLAMA_URL}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return { thinking: false, layers: null }
    const body = (await res.json()) as ShowResponse
    const blockCount = Object.entries(body.model_info ?? {}).find(([k]) =>
      k.endsWith(".block_count"),
    )?.[1]
    const info: ModelInfo = {
      thinking: (body.capabilities ?? []).includes("thinking"),
      layers: typeof blockCount === "number" ? blockCount : null,
    }
    modelInfoCache.set(model, info)
    return info
  } catch {
    return { thinking: false, layers: null }
  }
}

interface TagsResponse {
  models?: Array<{ name: string; model?: string; size?: number }>
}

export type InferenceFailure = "out_of_memory" | "truncated" | "other"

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

export async function chatJson(options: {
  model?: string
  messages: ChatMessage[]
  schema: object
  numCtx?: number
  /** Layers to put on the GPU (rest on CPU). Omit to let Ollama decide. */
  numGpu?: number
}): Promise<
  Result<{ content: string; model: string; durationMs: number }, InferenceError>
> {
  const model = options.model ?? config.OLLAMA_MODEL
  const info = await modelInfo(model)
  const started = Date.now()
  try {
    const res = await fetch(`${config.OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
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
      signal: AbortSignal.timeout(config.OLLAMA_TIMEOUT_MS),
    })
    const body = (await res.json().catch(() => ({}))) as ChatResponse
    if (!res.ok || body.error) {
      const message = body.error ?? `Ollama returned HTTP ${res.status}`
      if (OOM_RE.test(message)) {
        logger.warn("Ollama ran out of GPU memory", {
          model,
          numCtx: options.numCtx,
          numGpu: options.numGpu,
        })
        return err(
          new InferenceError(
            "The GPU ran out of memory. Close other GPU-heavy apps (games, image generation) and try again.",
            true,
            "out_of_memory",
          ),
        )
      }
      // 404 = model not pulled; 400 = bad request — retrying won't help.
      return err(new InferenceError(message, res.status >= 500))
    }
    const content = body.message?.content ?? ""
    logger.debug("Ollama chat done", {
      model,
      ms: Date.now() - started,
      promptTokens: body.prompt_eval_count,
      outputTokens: body.eval_count,
      doneReason: body.done_reason,
    })
    if (body.done_reason === "length") {
      logger.warn("Model answer was cut off", {
        model,
        numCtx: options.numCtx,
        promptTokens: body.prompt_eval_count,
        outputTokens: body.eval_count,
        answerStart: content.slice(0, 300),
      })
      return err(
        new InferenceError(
          "The model's answer was cut off before it finished",
          true,
          "truncated",
        ),
      )
    }
    return ok({
      content,
      model: body.model ?? model,
      durationMs: Date.now() - started,
    })
  } catch (error) {
    const timeout =
      error instanceof DOMException && error.name === "TimeoutError"
    return err(
      new InferenceError(
        timeout
          ? "The local model took too long to answer"
          : `Cannot reach Ollama at ${config.OLLAMA_URL}`,
        true,
      ),
    )
  }
}

export interface InferenceStatus {
  reachable: boolean
  url: string
  model: string
  modelAvailable: boolean
  models: string[]
  error: string | null
}

export async function inferenceStatus(): Promise<InferenceStatus> {
  const base: InferenceStatus = {
    reachable: false,
    url: config.OLLAMA_URL,
    model: config.OLLAMA_MODEL,
    modelAvailable: false,
    models: [],
    error: null,
  }
  try {
    const res = await fetch(`${config.OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) return { ...base, error: `HTTP ${res.status}` }
    const body = (await res.json()) as TagsResponse
    const models = (body.models ?? []).map((m) => m.name)
    return {
      ...base,
      reachable: true,
      models,
      modelAvailable: models.includes(config.OLLAMA_MODEL),
    }
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
