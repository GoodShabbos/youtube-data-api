// New-upload monitoring for the YouTube relay.
// Uses YouTube's public per-channel feed (latest ~15 uploads, no key needed).

const FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=";
const RESOLVE = "https://www.youtube.com/youtubei/v1/navigation/resolve_url?prettyPrint=false";
const CLIENT = { clientName: "WEB", clientVersion: "2.20241201.00.00", hl: "en", gl: "US" };
const MAX_SEEN = 100; // video ids remembered per channel

const decode = (s) =>
  s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1].trim()) : null;
};
const attr = (xml, name, a) => {
  const m = xml.match(new RegExp(`<${name}[^>]*\\s${a}="([^"]*)"`));
  return m ? decode(m[1]) : null;
};

// Accepts a channel id (UC...), an @handle, or a channel URL.
export async function resolveChannel(input) {
  const v = (input || "").trim();
  if (/^UC[A-Za-z0-9_-]{22}$/.test(v)) return v;
  const m = v.match(/channel\/(UC[A-Za-z0-9_-]{22})/);
  if (m) return m[1];
  let url;
  if (/^@[\w.-]{3,30}$/.test(v)) url = `https://www.youtube.com/${v}`;
  else if (/^https?:\/\/(www\.|m\.)?youtube\.com\/@[\w.-]{3,30}\/?$/.test(v)) url = v;
  else return null;
  const r = await fetch(RESOLVE, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://www.youtube.com" },
    body: JSON.stringify({ context: { client: CLIENT }, url }),
  });
  if (!r.ok) return null;
  const id = (await r.text()).match(/"browseId":"(UC[A-Za-z0-9_-]{22})"/);
  return id ? id[1] : null;
}

// Latest uploads for one channel id, newest first.
export async function latestUploads(channelId) {
  const r = await fetch(FEED + channelId, { headers: { "user-agent": "jewishmusicplayer/0.1 (personal site)" } });
  if (r.status === 404) return null;
  if (!r.ok) throw Object.assign(new Error("feed error"), { status: r.status });
  const xml = await r.text();
  const head = xml.split("<entry>")[0];
  const videos = xml.split("<entry>").slice(1).map((e) => {
    const id = tag(e, "yt:videoId");
    const link = attr(e, "link", "href") || "";
    return {
      videoId: id,
      title: tag(e, "title"),
      url: link || `https://www.youtube.com/watch?v=${id}`,
      isShort: link.includes("/shorts/"),
      published: tag(e, "published"),
      updated: tag(e, "updated"),
      thumbnail: attr(e, "media:thumbnail", "url"),
      description: tag(e, "media:description") ?? "",
      views: Number(attr(e, "media:statistics", "views") ?? NaN) || null,
    };
  });
  return {
    channel: { id: channelId, name: tag(head, "name") ?? tag(head, "title"), url: `https://www.youtube.com/channel/${channelId}` },
    videos,
  };
}

async function notify(env, channel, videos) {
  if (!env.WEBHOOK_URL) return;
  const discord = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(env.WEBHOOK_URL);
  const body = discord
    ? { content: videos.map((v) => `New from **${channel.name}**: ${v.title}\n${v.url}`).join("\n\n").slice(0, 1900) }
    : { event: "new_uploads", channel, videos };
  await fetch(env.WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Checks every channel in WATCH_CHANNELS (comma-separated ids or @handles).
// The first check of a channel only remembers its current videos, so you
// are not flooded with old uploads.
export async function checkUploads(env) {
  if (!env.SEEN) throw new Error("KV binding SEEN is not configured");
  const list = (env.WATCH_CHANNELS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const results = [];
  for (const input of list) {
    try {
      const id = await resolveChannel(input);
      if (!id) { results.push({ channel: input, error: "channel not found" }); continue; }
      const feed = await latestUploads(id);
      if (!feed) { results.push({ channel: input, error: "channel not found" }); continue; }
      const key = `seen:${id}`;
      const stored = await env.SEEN.get(key, "json");
      const ids = feed.videos.map((v) => v.videoId);
      const fresh = stored ? feed.videos.filter((v) => !stored.includes(v.videoId)) : [];
      if (fresh.length) await notify(env, feed.channel, fresh.slice().reverse());
      const merged = [...new Set([...ids, ...(stored || [])])].slice(0, MAX_SEEN);
      await env.SEEN.put(key, JSON.stringify(merged));
      results.push({ channel: feed.channel, firstCheck: !stored, newVideos: fresh });
    } catch (err) {
      results.push({ channel: input, error: String(err.message || err) });
    }
  }
  return { checkedAt: new Date().toISOString(), results };
}
