// Shared helpers for reading YouTube's internal (innertube) responses.

export const WEB_CLIENT = { clientName: "WEB", clientVersion: "2.20261201.00.00", hl: "en", gl: "US" };
const UA = "jewishmusicplayer/0.1 (personal site)";

export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

export class UpstreamError extends Error {
  constructor(status, message = "upstream error") {
    super(message);
    this.status = status;
  }
}

export async function innertube(ep, payload, { host = "www.youtube.com", client = WEB_CLIENT } = {}) {
  const r = await fetch(`https://${host}/youtubei/v1/${ep}?prettyPrint=false`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": UA, origin: `https://${host}` },
    body: JSON.stringify({ context: { client }, ...payload }),
  });
  if (!r.ok) throw new UpstreamError(r.status, `YouTube answered ${r.status}`);
  return r.json();
}

// First value stored under `key`, depth-first.
export function findKey(obj, key) {
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (cur && typeof cur === "object") {
      if (!Array.isArray(cur) && Object.prototype.hasOwnProperty.call(cur, key)) return cur[key];
      const vals = Array.isArray(cur) ? cur : Object.values(cur);
      for (let i = vals.length - 1; i >= 0; i--) if (vals[i] && typeof vals[i] === "object") stack.push(vals[i]);
    }
  }
  return undefined;
}

// Every value stored under `key`, in document order. Does not look inside a match.
export function findAll(obj, key, out = []) {
  if (Array.isArray(obj)) for (const v of obj) findAll(v, key, out);
  else if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      if (k === key) out.push(v);
      else if (v && typeof v === "object") findAll(v, key, out);
    }
  }
  return out;
}

// Text from any of YouTube's text shapes: "x", {simpleText}, {runs}, {content}.
export function text(t) {
  if (t == null) return null;
  if (typeof t === "string") return t;
  if (t.simpleText != null) return t.simpleText;
  if (t.content != null) return t.content;
  if (Array.isArray(t.runs)) return t.runs.map((r) => r.text).join("");
  return null;
}

export const digits = (t) => {
  const m = typeof t === "string" ? t.replace(/[^0-9]/g, "") : "";
  return m ? Number(m) : null;
};

// "1.5K" / "4.56M subscribers" / "2.4M" -> approximate number.
export function approxNumber(t) {
  if (typeof t !== "string") return null;
  const m = t.replace(/,/g, "").match(/([0-9]*\.?[0-9]+)\s*([KMB])?/i);
  if (!m) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || "").toUpperCase()] || 1;
  return Math.round(Number(m[1]) * mult);
}

// "1:01:39" -> 3699
export function durationToSeconds(t) {
  if (typeof t !== "string" || !/^\d+(:\d{1,2})+$/.test(t.trim())) return null;
  return t.trim().split(":").reduce((a, n) => a * 60 + Number(n), 0);
}

export const bestThumb = (list = []) =>
  list.reduce((a, b) => ((b.width || 0) > (a?.width || 0) ? b : a), null)?.url ?? null;

export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// One video/playlist card ("lockupViewModel"), as used by related videos,
// playlists and channel tabs.
export function parseLockup(l) {
  const meta = l.metadata?.lockupMetadataViewModel ?? {};
  const rows = (findKey(meta, "metadataRows") ?? []).map((r) =>
    (r.metadataParts ?? []).map((p) => text(p.text)).filter(Boolean),
  );
  const badges = findAll(l.contentImage ?? {}, "thumbnailBadgeViewModel").map((b) => b.text).filter(Boolean);
  const channelEp = findKey(meta.image ?? {}, "browseEndpoint") ?? findKey(rows.length ? meta.metadata : {}, "browseEndpoint");
  const flat = rows.flat();
  const durationBadge = badges.find((b) => durationToSeconds(b) != null) ?? null;
  const type = { LOCKUP_CONTENT_TYPE_VIDEO: "video", LOCKUP_CONTENT_TYPE_PLAYLIST: "playlist" }[l.contentType]
    ?? (l.contentType || "").replace("LOCKUP_CONTENT_TYPE_", "").toLowerCase();
  const isLive = badges.includes("LIVE") || flat.some((s) => /watching/i.test(s));
  const isUpcoming = badges.some((b) => /UPCOMING|PREMIERE/i.test(b)) || flat.some((s) => /^(Scheduled for|Premieres)/i.test(s));
  const views = flat.find((s) => /views?$|watching$/i.test(s) || /^[\d.,]+[KMB]?$/.test(s)) ?? null;
  return {
    type,
    id: l.contentId ?? null,
    title: text(meta.title),
    url: type === "playlist" ? `https://www.youtube.com/playlist?list=${l.contentId}` : `https://www.youtube.com/watch?v=${l.contentId}`,
    channel: channelEp ? { id: channelEp.browseId, name: rows[0]?.[0] ?? null } : rows.length > 1 ? { id: null, name: rows[0]?.[0] ?? null } : null,
    duration: durationBadge,
    durationSeconds: durationToSeconds(durationBadge),
    viewsText: views,
    viewsApprox: views ? approxNumber(views) : null,
    publishedText: flat.find((s) => /ago$|^Streamed|^Premiered|^Scheduled for|^Premieres/i.test(s)) ?? null,
    isLive,
    isUpcoming,
    badges,
    thumbnail: bestThumb(findKey(l.contentImage ?? {}, "sources") ?? []),
  };
}
