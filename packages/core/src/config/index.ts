import packageJson from "../../package.json"

/**
 * Fixed settings of the on-device engine. There is no environment on a
 * phone; what the user can change (the scanner endpoint) lives in the
 * database (services/settings.ts).
 */
export const config = {
  APP_NAME: "Finansiap",
  VERSION: packageJson.version,
  NODE_ENV: "production" as "development" | "production" | "test",

  /** Largest image accepted for a scan, after the app shrinks it. */
  MAX_UPLOAD_BYTES: 15 * 1024 * 1024,

  /** Scanner calls: how long one model request may take. */
  INFERENCE_TIMEOUT_MS: 180_000,
  /** Ollama only: how long the model stays loaded after a scan. */
  OLLAMA_KEEP_ALIVE: "5m",

  /** Exchange rates: refreshed when online, at most this often. */
  FX_REFRESH_MINUTES: 60,
  FX_DISABLED: false,

  LOG_LEVEL: "warn" as "none" | "error" | "warn" | "info" | "debug" | "trace",
  LOG_DISABLED_COMPONENTS: "",
}

export type Config = typeof config

/** Tests and dev builds flip this; production stays quiet. */
export function setConfig(patch: Partial<Config>): void {
  Object.assign(config, patch)
}

export const isDevelopment = (): boolean => config.NODE_ENV === "development"
