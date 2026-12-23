import { defineConfig } from "drizzle-kit"

// Only used to generate migrations (`bun run db:generate`); the app
// applies them itself (src/db/client.ts).
export default defineConfig({
  schema: "./src/db/schemas/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  verbose: true,
  strict: true,
  casing: "snake_case",
})
