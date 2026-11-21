import { useEffect, useState } from "react"
import { ImageViewer } from "@/components/ImageViewer"
import { cx } from "@/components/ui"
import { authFetch } from "@/lib/api"

/** Auth-protected receipt page image (fetched as a blob). Tap to open full screen and zoom. */
export function ReceiptImage({
  receiptId,
  page = 0,
  className,
  full,
}: {
  receiptId: string
  page?: number
  className?: string
  /** Show the whole page at its natural aspect ratio instead of a cropped tile. */
  full?: boolean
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
      <div
        className={cx(
          "animate-pulse rounded-xl bg-surface-2",
          full && "aspect-[3/4] w-full",
          className,
        )}
      />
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
          className={
            full
              ? "block h-auto w-full"
              : "h-full w-full object-cover object-top"
          }
        />
      </button>
      <ImageViewer
        src={url}
        alt="Receipt"
        open={zoom}
        onClose={() => setZoom(false)}
      />
    </>
  )
}
