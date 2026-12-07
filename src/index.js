// Cloudflare Worker: authenticated relay for a few YouTube endpoints.
// Requires the secret RELAY_KEY (set with: wrangler secret put RELAY_KEY).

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

// Exact view and like counts for one video, from the `next` endpoint.
async function videoStats(videoId) {
  const r = await fetch(`${UPSTREAM}next?prettyPrint=false`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "jewishmusicplayer/0.1 (personal site)",
      origin: "https://www.youtube.com",
    },
    body: JSON.stringify({ context: { client: CLIENT }, videoId }),
  });
  if (!r.ok) return json({ error: "upstream error", status: r.status }, 502);
  const data = await r.json();

  const primary = findKey(data, "videoPrimaryInfoRenderer");
  if (!primary) {
    const promo = findKey(data, "backgroundPromoRenderer");
    const reason = (promo?.title?.runs ?? []).map((x) => x.text).join("") || null;
    return json({ error: "video not found or unavailable", reason }, 404);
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

  return json({
    videoId,
    title,
    channel,
    views: digits(viewText),
    likes,
    fetchedAt: new Date().toISOString(),
  }, 200);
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
  async fetch(req, env) {
    if (!env.RELAY_KEY) return json({ error: "server not configured" }, 500);
    const key = req.headers.get("x-relay-key") || "";
    if (!safeEqual(key, env.RELAY_KEY)) return json({ error: "forbidden" }, 403);

    const url = new URL(req.url);
    const ep = url.pathname.replace(/^\/+|\/+$/g, "");

    // GET /stats?id=VIDEO_ID -> exact view and like counts.
    if (ep === "stats") {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      const id = url.searchParams.get("id") || "";
      if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return json({ error: "id must be an 11-character video id" }, 400);
      try {
        return await videoStats(id);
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
