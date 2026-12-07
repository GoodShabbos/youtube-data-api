// Read-only YouTube features built on the internal web API.
import {
  innertube, findKey, findAll, text, digits, approxNumber, bestThumb, parseLockup, UpstreamError, VIDEO_ID,
} from "./lib.js";
import { resolveChannel } from "./uploads.js";

const now = () => new Date().toISOString();
const notFound = (error, reason = null) => ({ status: 404, body: { error, reason } });
const ok = (body) => ({ status: 200, body });

// ---------- views, likes, comment count, live viewers ----------

export async function videoStats(videoId) {
  const data = await innertube("next", { videoId });
  const primary = findKey(data, "videoPrimaryInfoRenderer");
  if (!primary) {
    const promo = findKey(data, "backgroundPromoRenderer");
    return notFound("video not found or unavailable", text(promo?.title));
  }
  const vcr = primary.viewCount?.videoViewCountRenderer ?? {};
  const isLive = Boolean(vcr.isLive);
  // Full "1,844,675,338 views" text (not the short "1.8B"). For a live
  // stream it is "10,123 watching now" instead.
  const viewText = text(vcr.viewCount) ?? "";

  // Exact like count; older layouts only have "like this video along with N
  // other people", where N includes your own like, so the total is N - 1.
  let likes = findKey(data, "likeCountIfIndifferentNumber");
  likes = likes != null ? Number(likes) : null;
  if (likes == null) {
    const m = JSON.stringify(data).match(/along with ([0-9,]+) other/);
    if (m) likes = Number(m[1].replace(/,/g, "")) - 1;
  }

  const commentsPanel = (data.engagementPanels ?? []).find(
    (p) => p.engagementPanelSectionListRenderer?.panelIdentifier === "engagement-panel-comments-section",
  );
  const commentText = text(findKey(commentsPanel ?? {}, "contextualInfo"));
  const owner = findKey(data, "videoOwnerRenderer") ?? {};
  const secondary = findKey(data, "videoSecondaryInfoRenderer") ?? {};

  return ok({
    videoId,
    title: text(primary.title),
    channel: text(owner.title),
    views: isLive ? null : digits(viewText),
    likes,
    commentsText: commentText,
    commentsApprox: approxNumber(commentText),
    isLive,
    liveViewers: isLive ? digits(viewText) : null,
    fetchedAt: now(),
    // Used by /video when the player endpoint is blocked; not sent by /stats.
    _extra: {
      channelId: findKey(owner, "browseId") ?? null,
      description: secondary.attributedDescription?.content ?? "",
      dateText: text(primary.dateText),
      raw: data,
    },
  });
}

// ---------- full metadata (dates, duration, category, ...) ----------

export async function videoMetadata(videoId) {
  const [player, stats] = await Promise.all([
    innertube("player", { videoId }),
    videoStats(videoId).catch(() => null),
  ]);
  const s = stats?.status === 200 ? stats.body : null;
  const d = player.videoDetails;
  const base = {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    embedUrl: `https://www.youtube.com/embed/${videoId}`,
  };
  if (!d || d.videoId !== videoId) {
    // YouTube sometimes asks the server to "confirm you're not a bot". The
    // watch page usually still works, so return what it has.
    if (!s) return notFound("video not found", player.playabilityStatus?.reason ?? stats?.body?.reason ?? null);
    const x = s._extra;
    return ok({
      ...base,
      title: s.title,
      description: x.description,
      channel: { id: x.channelId, name: s.channel, url: x.channelId ? `https://www.youtube.com/channel/${x.channelId}` : null },
      durationSeconds: null,
      publishDate: x.dateText,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      views: s.views,
      likes: s.likes,
      commentsApprox: s.commentsApprox,
      isLive: s.isLive,
      liveViewers: s.liveViewers,
      partial: true,
      partialReason: player.playabilityStatus?.reason ?? "player data unavailable",
      fetchedAt: s.fetchedAt,
    });
  }
  const m = player.microformat?.playerMicroformatRenderer ?? {};
  const thumbs = d.thumbnail?.thumbnails ?? m.thumbnail?.thumbnails ?? [];
  const live = m.liveBroadcastDetails ?? null;
  return ok({
    ...base,
    title: d.title ?? null,
    description: d.shortDescription ?? text(m.description) ?? "",
    channel: { id: d.channelId ?? null, name: d.author ?? null, url: m.ownerProfileUrl ?? null },
    durationSeconds: d.lengthSeconds != null ? Number(d.lengthSeconds) : null,
    publishDate: m.publishDate ?? null,
    uploadDate: m.uploadDate ?? null,
    category: m.category ?? null,
    keywords: d.keywords ?? [],
    thumbnail: bestThumb(thumbs),
    thumbnails: thumbs,
    views: s?.views ?? (d.viewCount != null ? Number(d.viewCount) : null),
    likes: s?.likes ?? null,
    commentsApprox: s?.commentsApprox ?? null,
    isLive: Boolean(live?.isLiveNow ?? s?.isLive),
    liveViewers: s?.liveViewers ?? null,
    isLiveContent: Boolean(d.isLiveContent),
    liveStart: live?.startTimestamp ?? null,
    liveEnd: live?.endTimestamp ?? null,
    isPrivate: Boolean(d.isPrivate),
    isUnlisted: m.isUnlisted ?? null,
    isFamilySafe: m.isFamilySafe ?? null,
    hasCaptions: Boolean(player.captions),
    embedUrl: m.embed?.iframeUrl ?? base.embedUrl,
    availableCountries: m.availableCountries ?? null,
    playability: player.playabilityStatus?.status ?? null,
    partial: false,
    fetchedAt: now(),
  });
}

// ---------- comments ----------

function parseComments(data) {
  const mutations = findAll(data, "mutations").flat();
  const byKey = new Map();
  const toolbarState = new Map();
  for (const m of mutations) {
    const p = m.payload?.commentEntityPayload;
    if (p) byKey.set(m.entityKey, p);
    const t = m.payload?.engagementToolbarStateEntityPayload;
    if (t) toolbarState.set(t.key ?? m.entityKey, t);
  }
  const threads = findAll(data, "commentThreadRenderer");
  const out = [];
  const seen = new Set();
  const push = (p, repliesToken) => {
    const pr = p.properties ?? {};
    if (seen.has(pr.commentId)) return;
    seen.add(pr.commentId);
    const tb = p.toolbar ?? {};
    out.push({
      commentId: pr.commentId,
      text: pr.content?.content ?? "",
      publishedText: pr.publishedTime ?? null,
      isReply: (pr.replyLevel ?? 0) > 0,
      author: {
        channelId: p.author?.channelId ?? null,
        name: p.author?.displayName ?? null,
        avatar: p.author?.avatarThumbnailUrl ?? null,
        isVerified: Boolean(p.author?.isVerified),
        isCreator: Boolean(p.author?.isCreator),
        isArtist: Boolean(p.author?.isArtist),
      },
      likes: digits(tb.likeCountA11y) ?? approxNumber(tb.likeCountNotliked) ?? 0,
      replyCount: digits(tb.replyCountA11y) ?? 0,
      heartedByCreator: toolbarState.get(pr.toolbarStateKey)?.heartState === "TOOLBAR_HEART_STATE_HEARTED",
      repliesContinuation: repliesToken ?? null,
    });
  };
  if (threads.length) {
    for (const t of threads) {
      const key = findKey(t, "commentKey");
      const p = byKey.get(key);
      const rep = findKey(t.replies ?? {}, "continuationCommand")?.token ?? null;
      if (p) push(p, rep);
    }
  } else {
    // Reply pages have no thread wrappers.
    for (const p of byKey.values()) push(p, null);
  }
  const conts = findAll(data, "continuationItemRenderer");
  const last = conts.at(-1);
  const next = last ? (findKey(last, "continuationCommand")?.token ?? findKey(last, "token") ?? null) : null;
  return { comments: out, continuation: next };
}

export async function comments({ videoId, sort = "top", continuation }) {
  if (continuation) {
    const data = await innertube("next", { continuation });
    return ok({ ...parseComments(data), fetchedAt: now() });
  }
  const page = await innertube("next", { videoId });
  if (!findKey(page, "videoPrimaryInfoRenderer")) return notFound("video not found or unavailable");
  const panel = (page.engagementPanels ?? []).find(
    (p) => p.engagementPanelSectionListRenderer?.panelIdentifier === "engagement-panel-comments-section",
  );
  if (!panel) return ok({ videoId, commentsDisabled: true, comments: [], continuation: null, fetchedAt: now() });
  const items = findKey(panel, "subMenuItems") ?? [];
  const pick = items.find((i) => text(i.title)?.toLowerCase().startsWith(sort === "newest" ? "newest" : "top")) ?? items[0];
  const token = findKey(pick ?? panel, "continuationCommand")?.token ?? findKey(panel, "token");
  if (!token) return ok({ videoId, commentsDisabled: true, comments: [], continuation: null, fetchedAt: now() });
  const data = await innertube("next", { continuation: token });
  return ok({
    videoId,
    sort: sort === "newest" ? "newest" : "top",
    commentsApprox: approxNumber(text(findKey(panel, "contextualInfo"))),
    ...parseComments(data),
    fetchedAt: now(),
  });
}

// ---------- related / recommended videos ----------

export async function related({ videoId, continuation }) {
  const data = await innertube("next", continuation ? { continuation } : { videoId });
  if (!continuation && !findKey(data, "videoPrimaryInfoRenderer")) return notFound("video not found or unavailable");
  const scope = continuation ? data : (findKey(data, "secondaryResults") ?? {});
  const videos = findAll(scope, "lockupViewModel").map(parseLockup);
  const last = findAll(scope, "continuationItemRenderer").at(-1);
  return ok({ videoId: videoId ?? null, videos, continuation: last ? findKey(last, "token") ?? null : null, fetchedAt: now() });
}

// ---------- channels: subscribers and statistics ----------

export async function channelInfo(input) {
  const id = await resolveChannel(input);
  if (!id) return { status: 400, body: { error: "channel must be a UC... id, @handle or channel link that exists" } };
  const page = await innertube("browse", { browseId: id });
  const header = findKey(page, "pageHeaderViewModel");
  if (!header) return notFound("channel not found");
  const parts = findAll(findKey(header, "metadata") ?? {}, "metadataParts").flat().map((p) => text(p.text)).filter(Boolean);
  const aboutToken = findAll(header, "continuationCommand").map((c) => c.token).find(Boolean)
    ?? findAll(header, "token").find((t) => typeof t === "string" && t.length > 40);
  let about = null;
  if (aboutToken) {
    try {
      about = findKey(await innertube("browse", { continuation: aboutToken }), "aboutChannelViewModel");
    } catch {
      about = null;
    }
  }
  const subsText = about?.subscriberCountText ?? parts.find((p) => /subscriber/i.test(p)) ?? null;
  const videosText = about?.videoCountText ?? parts.find((p) => /videos?$/i.test(p)) ?? null;
  const meta = page.metadata?.channelMetadataRenderer ?? {};
  const tabs = (findKey(page, "tabs") ?? []).map((t) => text(t.tabRenderer?.title)).filter(Boolean);
  const avatar = bestThumb(findKey(findKey(header, "image") ?? {}, "sources") ?? []) ?? bestThumb(meta.avatar?.thumbnails);
  return ok({
    channelId: id,
    name: text(findKey(header, "title")) ?? meta.title ?? null,
    handle: parts.find((p) => p.startsWith("@")) ?? null,
    url: about?.canonicalChannelUrl ?? `https://www.youtube.com/channel/${id}`,
    description: about?.description ?? meta.description ?? "",
    subscribersText: subsText,
    subscribersApprox: approxNumber(subsText),
    videoCount: digits(videosText),
    totalViews: digits(about?.viewCountText),
    joinedDate: text(about?.joinedDateText)?.replace(/^Joined\s*/, "") ?? null,
    country: about?.country ?? null,
    links: (about?.links ?? []).map((l) => ({
      title: text(l.channelExternalLinkViewModel?.title),
      link: text(l.channelExternalLinkViewModel?.link),
    })),
    avatar,
    keywords: meta.keywords ?? null,
    isFamilySafe: meta.isFamilySafe ?? null,
    tabs,
    fetchedAt: now(),
  });
}

// ---------- live now, upcoming, past streams ----------

const LIVE_TAB = "EgdzdHJlYW1z8gYECgJ6AA%3D%3D";

export async function channelLive(input) {
  const id = await resolveChannel(input);
  if (!id) return { status: 400, body: { error: "channel must be a UC... id, @handle or channel link that exists" } };
  const page = await innertube("browse", { browseId: id, params: LIVE_TAB });
  const tabs = findKey(page, "tabs") ?? [];
  const sel = tabs.find((t) => t.tabRenderer?.selected) ?? {};
  if (text(sel.tabRenderer?.title) !== "Live") {
    return ok({ channelId: id, hasLiveTab: false, live: [], upcoming: [], past: [], fetchedAt: now() });
  }
  const items = findAll(sel, "lockupViewModel").map(parseLockup).map((v) => ({ ...v, channel: v.channel ?? { id, name: null } }));
  return ok({
    channelId: id,
    hasLiveTab: true,
    live: items.filter((v) => v.isLive),
    upcoming: items.filter((v) => !v.isLive && v.isUpcoming),
    past: items.filter((v) => !v.isLive && !v.isUpcoming),
    fetchedAt: now(),
  });
}

// ---------- playlists and their track listings ----------

export async function playlist({ playlistId, continuation }) {
  if (continuation) {
    const data = await innertube("browse", { continuation });
    const items = findAll(data, "lockupViewModel").map(parseLockup);
    const last = findAll(data, "continuationItemRenderer").at(-1);
    return ok({ items, continuation: last ? findKey(last, "token") ?? null : null, fetchedAt: now() });
  }
  let data;
  try {
    data = await innertube("browse", { browseId: `VL${playlistId}` });
  } catch (e) {
    if (e instanceof UpstreamError && (e.status === 400 || e.status === 404)) return notFound("playlist not found");
    throw e;
  }
  const header = findKey(data, "pageHeaderViewModel");
  const alert = text(findKey(findKey(data, "alerts") ?? {}, "text"));
  const items = findAll(findKey(data, "contents") ?? {}, "lockupViewModel").map(parseLockup);
  const old = findAll(data, "playlistVideoRenderer").map((v) => ({
    type: "video",
    id: v.videoId,
    title: text(v.title),
    url: `https://www.youtube.com/watch?v=${v.videoId}`,
    channel: { id: findKey(v.shortBylineText ?? {}, "browseId") ?? null, name: text(v.shortBylineText) },
    duration: text(v.lengthText),
    durationSeconds: v.lengthSeconds != null ? Number(v.lengthSeconds) : null,
    index: digits(text(v.index)),
    thumbnail: bestThumb(v.thumbnail?.thumbnails),
  }));
  if (!header && !items.length && !old.length) return notFound("playlist not found or private", alert);
  const metaRows = findAll(findKey(header ?? {}, "metadata") ?? {}, "metadataParts");
  const metaParts = metaRows.flat().map((p) => text(p.text)).filter(Boolean);
  // Owner is shown as "by Name" in an avatar stack, or as the first plain part.
  const byText = text(findKey(findKey(header ?? {}, "avatarStackViewModel") ?? {}, "text"));
  const owner = byText?.replace(/^by\s+/i, "")
    ?? metaParts.find((p) => !/^(Playlist|Mix|Album|Podcast)$|videos?$|views?$|updated|ago$/i.test(p))
    ?? null;
  const headerTitle = text(findKey(header?.title ?? {}, "text"));
  const list = (old.length ? old : items).map((x, i) => ({ position: i + 1, ...x }));
  const last = findAll(data, "continuationItemRenderer").at(-1);
  return ok({
    playlistId,
    url: `https://www.youtube.com/playlist?list=${playlistId}`,
    title: headerTitle ?? text(findKey(findKey(data, "playlistHeaderRenderer") ?? {}, "title")) ?? null,
    owner,
    type: metaParts.find((p) => /^(Playlist|Mix|Album|Podcast)$/.test(p)) ?? null,
    videoCount: digits(metaParts.find((p) => /videos?$/i.test(p))),
    viewsText: metaParts.find((p) => /views?$/i.test(p)) ?? null,
    updatedText: metaParts.find((p) => /updated|ago$/i.test(p)) ?? null,
    description: text(findKey(findKey(header ?? {}, "description") ?? {}, "content")) ?? "",
    items: list,
    continuation: last ? findKey(last, "token") ?? null : null,
    fetchedAt: now(),
  });
}

// ---------- search suggestions / autocomplete ----------

export async function suggest(q) {
  const r = await fetch(
    `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&q=${encodeURIComponent(q)}`,
    { headers: { "user-agent": "jewishmusicplayer/0.1 (personal site)" } },
  );
  if (!r.ok) throw new UpstreamError(r.status);
  const data = JSON.parse(await r.text());
  return ok({ query: q, suggestions: Array.isArray(data[1]) ? data[1] : [] });
}

// ---------- captions / transcripts ----------

const unavailable = (videoId, why) => ({
  status: 503,
  body: {
    error: "captions unavailable",
    videoId,
    reason: why,
    note: "YouTube often refuses caption requests from servers and asks for proof that a real browser is playing the video. The video may still have captions.",
  },
});

async function captionTracks(videoId) {
  const player = await innertube("player", { videoId });
  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
  return { player, tracks };
}

export async function captions(videoId) {
  const { player, tracks } = await captionTracks(videoId);
  if (!tracks) {
    const status = player.playabilityStatus?.status;
    if (status === "ERROR") return notFound("video not found", player.playabilityStatus?.reason);
    return unavailable(videoId, player.playabilityStatus?.reason ?? "YouTube did not return caption tracks");
  }
  return ok({
    videoId,
    tracks: tracks.map((t) => ({
      language: t.languageCode,
      name: text(t.name),
      autoGenerated: t.kind === "asr",
      translatable: Boolean(t.isTranslatable),
    })),
    fetchedAt: now(),
  });
}

// format: "json" (segments) or "text" (plain transcript)
export async function transcript(videoId, { lang = "en", format = "json" } = {}) {
  const { player, tracks } = await captionTracks(videoId);
  if (!tracks) {
    if (player.playabilityStatus?.status === "ERROR") return notFound("video not found", player.playabilityStatus?.reason);
    return unavailable(videoId, player.playabilityStatus?.reason ?? "YouTube did not return caption tracks");
  }
  const track =
    tracks.find((t) => t.languageCode === lang && t.kind !== "asr") ??
    tracks.find((t) => t.languageCode === lang) ??
    tracks.find((t) => t.languageCode?.startsWith(lang.split("-")[0]));
  if (!track) {
    return notFound(`no captions in "${lang}"`, `available: ${tracks.map((t) => t.languageCode).join(", ")}`);
  }
  const r = await fetch(`${track.baseUrl}&fmt=json3`);
  const body = r.ok ? await r.text() : "";
  if (!body) return unavailable(videoId, `caption download refused (${r.status})`);
  const events = JSON.parse(body).events ?? [];
  const segments = events
    .filter((e) => e.segs)
    .map((e) => ({
      start: (e.tStartMs ?? 0) / 1000,
      duration: (e.dDurationMs ?? 0) / 1000,
      text: e.segs.map((s) => s.utf8).join("").replace(/\n/g, " ").trim(),
    }))
    .filter((s) => s.text);
  const result = {
    videoId,
    language: track.languageCode,
    autoGenerated: track.kind === "asr",
    segments,
    text: segments.map((s) => s.text).join(" "),
    fetchedAt: now(),
  };
  return ok(format === "text" ? { ...result, segments: undefined } : result);
}

// ---------- real-time view tracking ----------
// TRACK_VIDEOS (comma-separated ids) are sampled on the cron schedule and
// stored in the SEEN KV namespace under history:<id>.

const MAX_POINTS = 2000;

export async function recordHistory(env) {
  if (!env.SEEN || !env.TRACK_VIDEOS) return [];
  const ids = env.TRACK_VIDEOS.split(",").map((s) => s.trim()).filter((s) => VIDEO_ID.test(s));
  const out = [];
  for (const id of ids) {
    try {
      const s = await videoStats(id);
      if (s.status !== 200) continue;
      const b = s.body;
      const key = `history:${id}`;
      const list = (await env.SEEN.get(key, "json")) ?? [];
      list.push({ t: b.fetchedAt, views: b.views, likes: b.likes, liveViewers: b.liveViewers });
      await env.SEEN.put(key, JSON.stringify(list.slice(-MAX_POINTS)));
      out.push(id);
    } catch {
      /* skip this video this round */
    }
  }
  return out;
}

export async function history(env, videoId) {
  if (!env.SEEN) return { status: 500, body: { error: "KV binding SEEN is not configured" } };
  const points = (await env.SEEN.get(`history:${videoId}`, "json")) ?? [];
  const tracked = (env.TRACK_VIDEOS || "").split(",").map((s) => s.trim()).includes(videoId);
  const withRates = points.map((p, i) => {
    const prev = points[i - 1];
    if (!prev || p.views == null || prev.views == null) return p;
    const hours = (Date.parse(p.t) - Date.parse(prev.t)) / 3.6e6;
    return { ...p, viewsPerHour: hours > 0 ? Math.round((p.views - prev.views) / hours) : null };
  });
  return ok({ videoId, tracked, points: withRates });
}
