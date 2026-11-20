import { join, resolve, sep } from "node:path"
import { createRoute } from "@bunkit/server"
import { config } from "@/config"

/**
 * Serves the built frontend (apps/frontend/dist) with SPA fallback, so one
 * process serves API + WebSocket + app in production. Registered last; more
 * specific API routes always win.
 */
const distDir = resolve(import.meta.dir, "../..", config.FRONTEND_DIST)
const publicDir = resolve(import.meta.dir, "../../public")

function inside(base: string, path: string): boolean {
  return path === base || path.startsWith(base + sep)
}

createRoute("GET", "/:path*")
  .excludeFromDocs()
  .handler(async ({ params, res }) => {
    const path = params.path ?? ""
    if (/^(api|auth|ws)(\/|$)/.test(path)) {
      return res.notFound("Route not found")
    }

    for (const base of [distDir, publicDir]) {
      const full = resolve(join(base, path))
      if (!inside(base, full) || full === base) continue
      const file = Bun.file(full)
      if (await file.exists()) {
        const immutable = path.startsWith("assets/")
        return new Response(file, {
          headers: {
            "content-type": file.type,
            "cache-control": immutable
              ? "public, max-age=31536000, immutable"
              : path === "sw.js"
                ? "no-cache"
                : "public, max-age=3600",
          },
        })
      }
    }

    const index = Bun.file(join(distDir, "index.html"))
    if (await index.exists()) {
      return new Response(index, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
      })
    }
    return res.html(
      `<!doctype html><meta charset="utf-8"><title>Finansiap API</title>
       <p style="font-family:system-ui;padding:2rem">Frontend not built. In development open the Vite dev server
       (<code>bun run dev</code> → http://localhost:5173). API docs: <a href="/docs">/docs</a>.</p>`,
    )
  })
