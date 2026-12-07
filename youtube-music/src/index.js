// Cloudflare Worker: authenticated relay for a few YouTube Music endpoints.
// Requires the secret RELAY_KEY (set with: wrangler secret put RELAY_KEY).

import { json as jsonOf, VIDEO_ID } from "../../src/lib.js";
import { videoFeatures, featuresFor } from "../../src/features.js";
import { artist, album, upNext, relatedMusic, lyrics, suggest, search } from "./music.js";

const BROWSE_ID = /^[A-Za-z0-9_-]{10,80}$/;
const send = ({ status, body }) => jsonOf(body, status);
const needVideo = (q) => (VIDEO_ID.test(q.get("id") || "") ? null : jsonOf({ error: "id must be an 11-character video id" }, 400));
const needBrowse = (q, what) => (BROWSE_ID.test(q.get("id") || "") ? null : jsonOf({ error: `id must be ${what}` }, 400));

const GET = {
  artist: (q) => needBrowse(q, "an artist channel id (UC...)") ?? artist(q.get("id")).then(send),
  album: (q) => needBrowse(q, "an album id (MPREb_...)") ?? album(q.get("id")).then(send),
  "up-next": (q) => needVideo(q) ?? upNext(q.get("id")).then(send),
  related: (q) => needVideo(q) ?? relatedMusic(q.get("id")).then(send),
  lyrics: (q) => needVideo(q) ?? lyrics(q.get("id")).then(send),
  features: (q) => {
    if (q.get("title")) {
      return featuresFor({ title: q.get("title").slice(0, 200), artist: q.get("artist")?.slice(0, 200) || null, durationSeconds: null, allowLow: q.get("loose") === "1" }).then(send);
    }
    return needVideo(q) ?? videoFeatures(q.get("id"), { loose: q.get("loose") === "1" }).then(send);
  },
  suggest: (q) => {
    const s = (q.get("q") || "").trim();
    if (!s || s.length > 200) return jsonOf({ error: "q is required (up to 200 characters)" }, 400);
    return suggest(s).then(send);
  },
  find: (q) => {
    const s = (q.get("q") || "").trim();
    if (!s || s.length > 200) return jsonOf({ error: "q is required (up to 200 characters)" }, 400);
    return search(s, q.get("type")).then(send);
  },
};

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

    const key = req.headers.get("x-relay-key") || "";
    if (!safeEqual(key, env.RELAY_KEY)) return json({ error: "forbidden" }, 403);

    const url = new URL(req.url);
    const ep = url.pathname.replace(/^\/+|\/+$/g, "");

    if (GET[ep]) {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      try {
        return await GET[ep](url.searchParams);
      } catch (err) {
        return json({ error: "upstream request failed", detail: String(err.message || err) }, 502);
      }
    }

    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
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
