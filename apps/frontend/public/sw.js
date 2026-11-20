/* Finansiap service worker
 * - Web Share Target: parks shared files in a cache, then opens the app,
 *   which uploads them as a scan.
 * - App shell: network-first for navigations, cache-first for hashed assets,
 *   so the app opens instantly and still loads offline. API calls are never cached.
 */
const SHELL = "fa-shell-v1"
const SHARE = "fa-share-target"

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(["/", "/manifest.webmanifest", "/icon.svg"])),
  )
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("fa-shell-") && k !== SHELL)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

async function handleShare(request) {
  const form = await request.formData()
  const cache = await caches.open(SHARE)
  let i = 0
  for (const file of form.getAll("files")) {
    if (typeof file === "string") continue
    const name = encodeURIComponent(file.name || `shared-${i}`)
    await cache.put(
      `/shared/${i++}-${name}`,
      new Response(file, { headers: { "content-type": file.type } }),
    )
  }
  const text = [form.get("title"), form.get("text"), form.get("url")]
    .filter((v) => typeof v === "string" && v)
    .join("\n")
  if (text)
    await cache.put(
      "/shared/text",
      new Response(text, { headers: { "content-type": "text/plain" } }),
    )
  return Response.redirect("/?shared=1", 303)
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== location.origin) return

  if (url.pathname === "/share-target" && event.request.method === "POST") {
    event.respondWith(handleShare(event.request))
    return
  }
  if (event.request.method !== "GET") return
  if (/^\/(api|auth|ws|docs|openapi\.json)/.test(url.pathname)) return

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const copy = res.clone()
          void caches.open(SHELL).then((c) => c.put("/", copy))
          return res
        })
        .catch(() => caches.match("/").then((r) => r || Response.error())),
    )
    return
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(event.request).then(
        (hit) =>
          hit ||
          fetch(event.request).then((res) => {
            const copy = res.clone()
            void caches.open(SHELL).then((c) => c.put(event.request, copy))
            return res
          }),
      ),
    )
  }
})
