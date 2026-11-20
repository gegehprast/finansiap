import { useEffect, useState } from "react"
import { cx, Sheet } from "@/components/ui"
import { authFetch } from "@/lib/api"

/** Auth-protected receipt page image (fetched as a blob). Tap to zoom. */
export function ReceiptImage({
  receiptId,
  page = 0,
  className,
}: {
  receiptId: string
  page?: number
  className?: string
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [zoom, setZoom] = useState(false)
  useEffect(() => {
    let revoked = false
    let objectUrl: string | null = null
    void authFetch(`/api/receipts/${receiptId}/pages/${page}`).then(
      async (res) => {
        if (revoked) return
        // Text-only scans have no image: render nothing.
        if (!res.ok) return setMissing(true)
        objectUrl = URL.createObjectURL(await res.blob())
        setUrl(objectUrl)
      },
    )
    return () => {
      revoked = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [receiptId, page])

  if (missing) return null
  if (!url)
    return (
      <div className={cx("animate-pulse rounded-xl bg-surface-2", className)} />
    )
  return (
    <>
      <button
        type="button"
        onClick={() => setZoom(true)}
        className={cx("overflow-hidden rounded-xl bg-surface-2", className)}
      >
        <img
          src={url}
          alt="Receipt"
          className="h-full w-full object-cover object-top"
        />
      </button>
      <Sheet open={zoom} onClose={() => setZoom(false)} title="Receipt" wide>
        <img src={url} alt="Receipt" className="w-full rounded-xl" />
      </Sheet>
    </>
  )
}
