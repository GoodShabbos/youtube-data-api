// Cloudflare Worker: authenticated relay for a few YouTube Music endpoints.
// Requires the secret RELAY_KEY (set with: wrangler secret put RELAY_KEY).

const UPSTREAM = "https://music.youtube.com/youtubei/v1/";
const ALLOWED = new Set(["search", "browse", "next"]);
const MAX_BODY = 64 * 1024; // 64 KiB

const json = (obj, status) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });

// Constant-time string comparison to avoid timing leaks on the key.
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

export default {
  async fetch(req, env) {
    if (!env.RELAY_KEY) return json({ error: "server not configured" }, 500);
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

    const key = req.headers.get("x-relay-key") || "";
    if (!safeEqual(key, env.RELAY_KEY)) return json({ error: "forbidden" }, 403);

    const url = new URL(req.url);
    const ep = url.pathname.replace(/^\/+|\/+$/g, "");
    if (!ALLOWED.has(ep)) return json({ error: "unknown endpoint" }, 404);

    const body = await req.text();
    if (body.length > MAX_BODY) return json({ error: "body too large" }, 413);
    try {
      JSON.parse(body);
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }

    const params = new URLSearchParams(url.search);
    if (!params.has("prettyPrint")) params.set("prettyPrint", "false");

    try {
      const r = await fetch(`${UPSTREAM}${ep}?${params}`, {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "user-agent": "jewishmusicplayer/0.1 (personal music site)",
          origin: "https://music.youtube.com",
        },
      });
      return new Response(r.body, {
        status: r.status,
        headers: { "content-type": "application/json" },
      });
    } catch (err) {
      return json({ error: "upstream request failed" }, 502);
    }
  },
};
