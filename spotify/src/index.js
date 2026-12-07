// Cloudflare Worker: authenticated relay for the official Spotify Web API.
// Uses the Client Credentials flow (public catalog data only, no user data).
// Secrets: RELAY_KEY, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET.

const API = "https://api.spotify.com/v1/";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
// Allowed top-level paths, e.g. /search, /tracks/{id}, /albums/{id}/tracks
const ALLOWED = new Set(["search", "tracks", "albums", "artists", "playlists"]);

const json = (obj, status) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });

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

// Token cached per Worker instance; refreshed a minute before expiry.
let cached = { token: null, expires: 0 };

async function getToken(env) {
  if (cached.token && Date.now() < cached.expires) return cached.token;
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`),
    },
    body: "grant_type=client_credentials",
  });
  if (!r.ok) throw new Error(`token request failed: ${r.status}`);
  const data = await r.json();
  cached = { token: data.access_token, expires: Date.now() + (data.expires_in - 60) * 1000 };
  return cached.token;
}

export default {
  async fetch(req, env) {
    if (!env.RELAY_KEY || !env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
      return json({ error: "server not configured" }, 500);
    }
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405);

    const key = req.headers.get("x-relay-key") || "";
    if (!safeEqual(key, env.RELAY_KEY)) return json({ error: "forbidden" }, 403);

    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/+|\/+$/g, "");
    const parts = path.split("/");
    if (!ALLOWED.has(parts[0]) || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) {
      return json({ error: "unknown endpoint" }, 404);
    }

    try {
      const token = await getToken(env);
      const r = await fetch(`${API}${path}${url.search}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const headers = { "content-type": "application/json" };
      const retry = r.headers.get("retry-after");
      if (retry) headers["retry-after"] = retry;
      return new Response(r.body, { status: r.status, headers });
    } catch (err) {
      return json({ error: "upstream request failed" }, 502);
    }
  },
};
