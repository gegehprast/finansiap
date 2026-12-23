import { Capacitor, registerPlugin } from "@capacitor/core"

/** What the paste button found: any images, plus the clipboard's text. */
export type ClipboardContents = { files: File[]; text: string }

type NativeClipboard = {
  read(): Promise<{
    text: string
    images: { mimeType: string; data: string }[]
  }>
}

// Implemented in android/app/src/main/java/app/finansiap/ClipboardReaderPlugin.java.
const ClipboardReader = registerPlugin<NativeClipboard>("ClipboardReader")

/**
 * Whether one-tap paste can work here. In the app it reads through Android
 * (the WebView refuses navigator.clipboard.read()); in a desktop browser it
 * needs the async clipboard, which is only exposed in a secure context.
 */
export const canReadClipboard = (): boolean =>
  Capacitor.isNativePlatform() ||
  (window.isSecureContext && typeof navigator.clipboard?.read === "function")

const extOf = (mimeType: string) =>
  mimeType.split("/")[1]?.split("+")[0] || "png"

/** A toast for a failed readClipboard(). */
export function clipboardError(e: unknown): string {
  if (Capacitor.isNativePlatform()) {
    const reason =
      e instanceof Error && e.message
        ? e.message
        : "Couldn't read the clipboard"
    return `${reason}. Long-press the field and Paste instead.`
  }
  return "Couldn't read the clipboard. Allow it, or long-press the field and Paste."
}

/** Reads the clipboard. Throws when it can't be read. */
export async function readClipboard(): Promise<ClipboardContents> {
  if (Capacitor.isNativePlatform()) {
    const { text, images } = await ClipboardReader.read()
    const files = images.map(({ mimeType, data }, i) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      return new File([bytes], `pasted-${i + 1}.${extOf(mimeType)}`, {
        type: mimeType,
      })
    })
    return { files, text }
  }

  const files: File[] = []
  let text = ""
  for (const item of await navigator.clipboard.read()) {
    const imageType = item.types.find((t) => t.startsWith("image/"))
    if (imageType) {
      const blob = await item.getType(imageType)
      files.push(
        new File([blob], `pasted.${extOf(imageType)}`, { type: imageType }),
      )
    } else if (item.types.includes("text/plain")) {
      text += await (await item.getType("text/plain")).text()
    }
  }
  return { files, text }
}
