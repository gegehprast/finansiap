/**
 * Calls that leave the device: the scanner endpoint and public price feeds.
 * The app swaps in native HTTP on the phone (no CORS, plain-http
 * servers on your own network allowed); tests and browsers use fetch.
 */
export type OutboundFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>

let impl: OutboundFetch = (url, init) => fetch(url, init)

export function setOutboundFetch(next: OutboundFetch): void {
  impl = next
}

export function outboundFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  return impl(url, init)
}
