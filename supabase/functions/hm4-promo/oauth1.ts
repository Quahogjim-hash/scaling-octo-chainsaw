// Minimal OAuth 1.0a (HMAC-SHA1) signer for the X API (user-context posting).
// For JSON-body requests (POST /2/tweets) only oauth_* and query params are signed.
const enc = new TextEncoder();

export function pct(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

export async function oauth1Header(
  method: string,
  url: string,
  creds: { consumerKey: string; consumerSecret: string; token: string; tokenSecret: string },
  extraParams: Record<string, string> = {},
  fixed?: { nonce: string; timestamp: string },
): Promise<string> {
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.consumerKey,
    oauth_nonce: fixed?.nonce ?? crypto.randomUUID().replace(/-/g, ""),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: fixed?.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_token: creds.token,
    oauth_version: "1.0",
  };
  const all = { ...extraParams, ...oauth };
  const paramStr = Object.keys(all).sort().map((k) => `${pct(k)}=${pct(all[k])}`).join("&");
  const base = `${method.toUpperCase()}&${pct(url)}&${pct(paramStr)}`;
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(`${pct(creds.consumerSecret)}&${pct(creds.tokenSecret)}`),
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(base)));
  const b64 = btoa(String.fromCharCode(...sig));
  const hdr = { ...oauth, oauth_signature: b64 };
  return "OAuth " + Object.keys(hdr).sort().map((k) => `${pct(k)}="${pct(hdr[k as keyof typeof hdr])}"`).join(", ");
}
