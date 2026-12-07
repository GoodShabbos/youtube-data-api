// Cloudflare Worker: authenticated, read-only relay for YouTube.
// Requires the secret RELAY_KEY (set with: wrangler secret put RELAY_KEY).
// See README.md for every endpoint.

import { json, VIDEO_ID } from "./lib.js";
import { resolveChannel, latestUploads, checkUploads } from "./uploads.js";
import {
  videoStats, videoMetadata, comments, related, channelInfo, channelLive,
  playlist, suggest, captions, transcript, recordHistory, history,
} from "./youtube.js";
import { videoFeatures, featuresFor } from "./features.js";

const UPSTREAM = "https://www.youtube.com/youtubei/v1/";
const RAW = new Set(["search", "browse", "next"]);
const MAX_BODY = 64 * 1024; // 64 KiB
const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,64}$/;

// Constant-time string comparison to avoid timing leaks on the key.
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const send = ({ status, body }) => {
  if (body && "_extra" in body) {
    const { _extra, ...rest } = body;
    return json(rest, status);
  }
  return json(body, status);
};

const needVideo = (q) => (VIDEO_ID.test(q.get("id") || "") ? null : json({ error: "id must be an 11-character video id" }, 400));

// GET routes: path -> handler(query, env). Each returns a Response.
const GET = {
  video: (q) => needVideo(q) ?? videoMetadata(q.get("id")).then(send),
  stats: (q) => needVideo(q) ?? videoStats(q.get("id")).then(send),
  comments: (q) => {
    if (q.get("continuation")) return comments({ continuation: q.get("continuation") }).then(send);
    return needVideo(q) ?? comments({ videoId: q.get("id"), sort: q.get("sort") || "top" }).then(send);
  },
  related: (q) => {
    if (q.get("continuation")) return related({ continuation: q.get("continuation") }).then(send);
    return needVideo(q) ?? related({ videoId: q.get("id") }).then(send);
  },
  captions: (q) => needVideo(q) ?? captions(q.get("id")).then(send),
  transcript: (q) =>
    needVideo(q) ?? transcript(q.get("id"), { lang: q.get("lang") || "en", format: q.get("format") || "json" }).then(send),
  channel: (q) => channelInfo(q.get("channel")).then(send),
  live: (q) => channelLive(q.get("channel")).then(send),
  playlist: (q) => {
    if (q.get("continuation")) return playlist({ continuation: q.get("continuation") }).then(send);
    const id = (q.get("id") || "").replace(/^VL/, "");
    if (!PLAYLIST_ID.test(id)) return json({ error: "id must be a playlist id (PL..., OLAK5uy_..., etc.)" }, 400);
    return playlist({ playlistId: id }).then(send);
  },
  suggest: (q) => {
    const s = (q.get("q") || "").trim();
    if (!s || s.length > 200) return json({ error: "q is required (up to 200 characters)" }, 400);
    return suggest(s).then(send);
  },
  uploads: async (q) => {
    const id = await resolveChannel(q.get("channel"));
    if (!id) return json({ error: "channel must be a UC... id, @handle or channel link that exists" }, 400);
    const feed = await latestUploads(id);
    return feed ? json(feed, 200) : json({ error: "channel not found" }, 404);
  },
  // GET /features?id=VIDEO_ID  or  /features?title=...&artist=...
  features: (q) => {
    if (q.get("title")) {
      return featuresFor({ title: q.get("title").slice(0, 200), artist: q.get("artist")?.slice(0, 200) || null, durationSeconds: null, allowLow: q.get("loose") === "1" }).then(send);
    }
    return needVideo(q) ?? videoFeatures(q.get("id"), { loose: q.get("loose") === "1" }).then(send);
  },
  history: (q, env) => needVideo(q) ?? history(env, q.get("id")).then(send),
};

export default {
  // Runs on the cron schedule in wrangler.toml.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(Promise.allSettled([checkUploads(env), recordHistory(env)]));
  },

  async fetch(req, env) {
    if (!env.RELAY_KEY) return json({ error: "server not configured" }, 500);

    const key = req.headers.get("x-relay-key") || "";
    if (!safeEqual(key, env.RELAY_KEY)) return json({ error: "forbidden" }, 403);

    const url = new URL(req.url);
    const ep = url.pathname.replace(/^\/+|\/+$/g, "");

    try {
      if (GET[ep]) {
        if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
        return await GET[ep](url.searchParams, env);
      }

      // POST /uploads/check -> run the new-upload check now.
      if (ep === "uploads/check") {
        if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
        return json(await checkUploads(env), 200);
      }

      // POST /track/now -> record one round of view history now.
      if (ep === "track/now") {
        if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
        return json({ recorded: await recordHistory(env) }, 200);
      }
    } catch (err) {
      return json({ error: "upstream request failed", detail: String(err.message || err) }, 502);
    }

    // Raw relay: POST /search, /browse, /next with your own innertube body.
    if (!RAW.has(ep)) return json({ error: "unknown endpoint" }, 404);
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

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
          "user-agent": "jewishmusicplayer/0.1 (personal site)",
          origin: "https://www.youtube.com",
        },
      });
      return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
    } catch {
      return json({ error: "upstream request failed" }, 502);
    }
  },
};
