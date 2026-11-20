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
  message?: { content?: string }
  total_duration?: number
  prompt_eval_count?: number
  eval_count?: number
  error?: string
}

interface TagsResponse {
  models?: Array<{ name: string; model?: string; size?: number }>
}

export class InferenceError extends ServiceUnavailableError {
  public readonly retryable: boolean
  public constructor(message: string, retryable: boolean) {
    super(message)
    this.retryable = retryable
  }
}

export async function chatJson(options: {
  model?: string
  messages: ChatMessage[]
  schema: object
  numCtx?: number
}): Promise<
  Result<{ content: string; model: string; durationMs: number }, InferenceError>
> {
  const model = options.model ?? config.OLLAMA_MODEL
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
        // Deterministic extraction; enough context for a few images + prompt.
        options: { temperature: 0, num_ctx: options.numCtx ?? 16384 },
      }),
      signal: AbortSignal.timeout(config.OLLAMA_TIMEOUT_MS),
    })
    const body = (await res.json().catch(() => ({}))) as ChatResponse
    if (!res.ok || body.error) {
      const message = body.error ?? `Ollama returned HTTP ${res.status}`
      // 404 = model not pulled; 400 = bad request — retrying won't help.
      return err(new InferenceError(message, res.status >= 500))
    }
    const content = body.message?.content ?? ""
    logger.debug("Ollama chat done", {
      model,
      ms: Date.now() - started,
      promptTokens: body.prompt_eval_count,
      outputTokens: body.eval_count,
    })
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
