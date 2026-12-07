// Cloudflare Worker: authenticated relay for a few YouTube endpoints.
// Requires the secret RELAY_KEY (set with: wrangler secret put RELAY_KEY).

import { resolveChannel, latestUploads, checkUploads } from "./uploads.js";

const UPSTREAM = "https://www.youtube.com/youtubei/v1/";
const ALLOWED = new Set(["search", "browse", "next"]);
const MAX_BODY = 64 * 1024; // 64 KiB

const json = (obj, status) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });

const CLIENT = { clientName: "WEB", clientVersion: "2.20241201.00.00", hl: "en", gl: "US" };

// Depth-first search for the first value stored under `key`.
function findKey(obj, key) {
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (cur && typeof cur === "object") {
      if (Object.prototype.hasOwnProperty.call(cur, key)) return cur[key];
      for (const v of Object.values(cur)) if (v && typeof v === "object") stack.push(v);
    }
  }
  return undefined;
}

const digits = (t) => {
  const m = typeof t === "string" ? t.replace(/[^0-9]/g, "") : "";
  return m ? Number(m) : null;
};

async function innertube(ep, payload) {
  const r = await fetch(`${UPSTREAM}${ep}?prettyPrint=false`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "jewishmusicplayer/0.1 (personal site)",
      origin: "https://www.youtube.com",
    },
    body: JSON.stringify({ context: { client: CLIENT }, ...payload }),
  });
  if (!r.ok) throw Object.assign(new Error("upstream"), { status: r.status });
  return r.json();
}

// Exact view and like counts for one video, from the `next` endpoint.
// Returns { status, body }.
async function videoStats(videoId) {
  const data = await innertube("next", { videoId });

  const primary = findKey(data, "videoPrimaryInfoRenderer");
  if (!primary) {
    const promo = findKey(data, "backgroundPromoRenderer");
    const reason = (promo?.title?.runs ?? []).map((x) => x.text).join("") || null;
    return { status: 404, body: { error: "video not found or unavailable", reason } };
  }

  // Use the full "1,844,675,338 views" text, not the short "1.8B views".
  const vc = primary.viewCount?.videoViewCountRenderer?.viewCount ?? {};
  const viewText = vc.simpleText ?? (vc.runs ?? []).map((x) => x.text).join("");
  // Exact like count. Older layouts only have the accessibility label
  // "like this video along with N other people", where N counts your own
  // like, so the real total is N - 1.
  let likes = findKey(data, "likeCountIfIndifferentNumber");
  likes = likes != null ? Number(likes) : null;
  if (likes == null) {
    const m = JSON.stringify(data).match(/along with ([0-9,]+) other/);
    if (m) likes = Number(m[1].replace(/,/g, "")) - 1;
  }
  const title = (primary.title?.runs ?? []).map((x) => x.text).join("") || null;
  const channel = findKey(findKey(data, "videoOwnerRenderer") ?? {}, "runs")?.[0]?.text ?? null;

  const secondary = findKey(data, "videoSecondaryInfoRenderer") ?? {};
  return {
    status: 200,
    body: { videoId, title, channel, views: digits(viewText), likes, fetchedAt: new Date().toISOString() },
    // Extra fields used by /video when the player endpoint is blocked.
    extra: {
      channelId: findKey(findKey(data, "videoOwnerRenderer") ?? {}, "browseId") ?? null,
      description: secondary.attributedDescription?.content ?? "",
      dateText: primary.dateText?.simpleText ?? null,
    },
  };
}

const bestThumb = (list = []) => list.reduce((a, b) => ((b.width || 0) > (a?.width || 0) ? b : a), null);

// Full metadata for one video, from the `player` endpoint plus exact counts.
async function videoMetadata(videoId) {
  const [player, stats] = await Promise.all([
    innertube("player", { videoId }),
    videoStats(videoId).catch(() => null),
  ]);
  const d = player.videoDetails;
  if (!d || d.videoId !== videoId) {
    // YouTube sometimes asks the server to "sign in to confirm you're not a
    // bot". The watch-page data usually still works, so return what it has.
    if (stats?.status === 200) {
      const { body: b, extra: x } = stats;
      return {
        status: 200,
        body: {
          videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title: b.title,
          description: x.description,
          channel: { id: x.channelId, name: b.channel, url: x.channelId ? `https://www.youtube.com/channel/${x.channelId}` : null },
          durationSeconds: null,
          publishDate: x.dateText,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          views: b.views,
          likes: b.likes,
          embedUrl: `https://www.youtube.com/embed/${videoId}`,
          partial: true,
          partialReason: player.playabilityStatus?.reason ?? "player data unavailable",
          fetchedAt: b.fetchedAt,
        },
      };
    }
    return { status: 404, body: { error: "video not found", reason: player.playabilityStatus?.reason ?? stats?.body?.reason ?? null } };
  }
  const m = player.microformat?.playerMicroformatRenderer ?? {};
  const views = stats?.status === 200 ? stats.body.views : null;
  const thumbs = d.thumbnail?.thumbnails ?? m.thumbnail?.thumbnails ?? [];
  return {
    status: 200,
    body: {
      videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: d.title ?? null,
      description: d.shortDescription ?? m.description?.simpleText ?? "",
      channel: { id: d.channelId ?? null, name: d.author ?? null, url: m.ownerProfileUrl ?? null },
      durationSeconds: d.lengthSeconds != null ? Number(d.lengthSeconds) : null,
      publishDate: m.publishDate ?? null,
      uploadDate: m.uploadDate ?? null,
      category: m.category ?? null,
      keywords: d.keywords ?? [],
      thumbnail: bestThumb(thumbs)?.url ?? null,
      thumbnails: thumbs,
      views: views ?? (d.viewCount != null ? Number(d.viewCount) : null),
      likes: stats?.status === 200 ? stats.body.likes : null,
      isLive: Boolean(d.isLiveContent),
      isPrivate: Boolean(d.isPrivate),
      isUnlisted: m.isUnlisted ?? null,
      isFamilySafe: m.isFamilySafe ?? null,
      embedUrl: m.embed?.iframeUrl ?? `https://www.youtube.com/embed/${videoId}`,
      availableCountries: m.availableCountries ?? null,
      playability: player.playabilityStatus?.status ?? null,
      partial: false,
      fetchedAt: new Date().toISOString(),
    },
  };
}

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
  // Runs on the cron schedule in wrangler.toml.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkUploads(env));
  },

  async fetch(req, env) {
    if (!env.RELAY_KEY) return json({ error: "server not configured" }, 500);
    const key = req.headers.get("x-relay-key") || "";
    if (!safeEqual(key, env.RELAY_KEY)) return json({ error: "forbidden" }, 403);

    const url = new URL(req.url);
    const ep = url.pathname.replace(/^\/+|\/+$/g, "");

    // GET /uploads?channel=UC...|@handle -> latest uploads, newest first.
    if (ep === "uploads") {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      try {
        const id = await resolveChannel(url.searchParams.get("channel"));
        if (!id) return json({ error: "channel must be a UC... id, @handle or channel URL that exists" }, 400);
        const feed = await latestUploads(id);
        return feed ? json(feed, 200) : json({ error: "channel not found" }, 404);
      } catch {
        return json({ error: "upstream request failed" }, 502);
      }
    }

    // POST /uploads/check -> run the new-upload check now (same as the schedule).
    if (ep === "uploads/check") {
      if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
      try {
        return json(await checkUploads(env), 200);
      } catch (err) {
        return json({ error: String(err.message || err) }, 500);
      }
    }

    // GET /stats?id=VIDEO_ID -> exact view and like counts.
    // GET /video?id=VIDEO_ID -> full metadata (includes the same counts).
    if (ep === "stats" || ep === "video") {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      const id = url.searchParams.get("id") || "";
      if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return json({ error: "id must be an 11-character video id" }, 400);
      try {
        const { status, body } = await (ep === "stats" ? videoStats(id) : videoMetadata(id));
        return json(body, status);
      } catch {
        return json({ error: "upstream request failed" }, 502);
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
          origin: "https://www.youtube.com",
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
