// Read-only YouTube Music features: artists, albums, recommendations,
// search suggestions, lyrics.
import { innertube, findKey, findAll, text, bestThumb, durationToSeconds, UpstreamError } from "../../src/lib.js";

const HOST = "music.youtube.com";
const CLIENT = { clientName: "WEB_REMIX", clientVersion: "1.20261201.01.00", hl: "en", gl: "US" };
const music = (ep, payload) => innertube(ep, payload, { host: HOST, client: CLIENT });
const now = () => new Date().toISOString();
const ok = (body) => ({ status: 200, body });
const notFound = (error, reason = null) => ({ status: 404, body: { error, reason } });

const PAGE_TYPES = {
  MUSIC_PAGE_TYPE_ARTIST: "artist",
  MUSIC_PAGE_TYPE_ALBUM: "album",
  MUSIC_PAGE_TYPE_PLAYLIST: "playlist",
  MUSIC_PAGE_TYPE_USER_CHANNEL: "channel",
  MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE: "podcast",
  MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE: "episode",
};

// Linked names in a text with runs, e.g. artists in a subtitle.
const links = (t) =>
  (t?.runs ?? [])
    .filter((r) => r.navigationEndpoint?.browseEndpoint)
    .map((r) => ({
      id: r.navigationEndpoint.browseEndpoint.browseId,
      name: r.text,
      type: PAGE_TYPES[findKey(r.navigationEndpoint, "pageType")] ?? null,
    }));

const plainParts = (t) => (t?.runs ?? []).map((r) => r.text).filter((s) => s.trim() && s.trim() !== "•");

// A card in a carousel (album, single, playlist, video, related artist).
function twoRow(r) {
  const nav = r.navigationEndpoint ?? {};
  const browse = nav.browseEndpoint;
  const watch = nav.watchEndpoint ?? findKey(r, "watchEndpoint");
  return {
    type: browse ? PAGE_TYPES[findKey(browse, "pageType")] ?? "page" : "video",
    id: browse?.browseId ?? watch?.videoId ?? null,
    playlistId: findKey(r.menu ?? {}, "playlistId") ?? watch?.playlistId ?? null,
    title: text(r.title),
    subtitle: text(r.subtitle),
    artists: links(r.subtitle),
    thumbnail: bestThumb(findKey(r.thumbnailRenderer ?? r.thumbnail ?? {}, "thumbnails")),
  };
}

// A row in a list (song on an artist or album page, search result).
function listItem(r) {
  const cols = (r.flexColumns ?? []).map((c) => c.musicResponsiveListItemFlexColumnRenderer?.text);
  const fixed = (r.fixedColumns ?? []).map((c) => text(c.musicResponsiveListItemFixedColumnRenderer?.text));
  const videoId = r.playlistItemData?.videoId ?? findKey(r.overlay ?? {}, "videoId") ?? null;
  const browse = r.navigationEndpoint?.browseEndpoint ?? findKey(cols[0] ?? {}, "browseEndpoint");
  const duration = fixed.find((f) => durationToSeconds(f) != null) ?? cols.map(text).find((f) => durationToSeconds(f) != null) ?? null;
  const allLinks = cols.flatMap(links);
  return {
    type: videoId ? "song" : PAGE_TYPES[findKey(browse ?? {}, "pageType")] ?? null,
    id: videoId ?? browse?.browseId ?? null,
    title: text(cols[0]),
    artists: allLinks.filter((l) => l.type === "artist" || l.type === "channel"),
    album: allLinks.find((l) => l.type === "album") ?? null,
    details: cols.slice(1).flatMap(plainParts),
    trackNumber: Number(text(r.index)) || null,
    duration,
    durationSeconds: durationToSeconds(duration),
    explicit: JSON.stringify(r.badges ?? []).includes("MUSIC_EXPLICIT_BADGE"),
    thumbnail: bestThumb(findKey(r.thumbnail ?? {}, "thumbnails")),
  };
}

function sections(page) {
  const out = [];
  for (const s of findAll(page, "musicCarouselShelfRenderer")) {
    const title = text(findKey(s.header ?? {}, "title"));
    const more = findKey(findKey(s.header ?? {}, "moreContentButton") ?? findKey(s.header ?? {}, "navigationEndpoint") ?? {}, "browseEndpoint");
    out.push({
      title,
      moreId: more?.browseId ?? null,
      moreParams: more?.params ?? null,
      items: (s.contents ?? []).map((c) =>
        c.musicTwoRowItemRenderer ? twoRow(c.musicTwoRowItemRenderer) : c.musicResponsiveListItemRenderer ? listItem(c.musicResponsiveListItemRenderer) : null,
      ).filter(Boolean),
    });
  }
  for (const s of findAll(page, "musicShelfRenderer")) {
    out.push({
      title: text(s.title),
      moreId: findKey(s.bottomEndpoint ?? s.title ?? {}, "browseId") ?? null,
      moreParams: findKey(s.bottomEndpoint ?? s.title ?? {}, "params") ?? null,
      items: (s.contents ?? []).map((c) => c.musicResponsiveListItemRenderer && listItem(c.musicResponsiveListItemRenderer)).filter(Boolean),
    });
  }
  // Unfiltered search: a "top result" card plus plain result lists.
  for (const c of findAll(page, "musicCardShelfRenderer")) {
    const nav = findKey(c.title ?? {}, "navigationEndpoint") ?? {};
    out.unshift({
      title: "Top result",
      moreId: null,
      moreParams: null,
      items: [{
        type: nav.watchEndpoint ? "song" : PAGE_TYPES[findKey(nav, "pageType")] ?? null,
        id: nav.watchEndpoint?.videoId ?? nav.browseEndpoint?.browseId ?? null,
        title: text(c.title),
        artists: links(c.subtitle),
        details: plainParts(c.subtitle),
        thumbnail: bestThumb(findKey(c.thumbnail ?? {}, "thumbnails")),
      }],
    });
  }
  const loose = findAll(page, "itemSectionRenderer")
    .flatMap((x) => x.contents ?? [])
    .map((c) => c.musicResponsiveListItemRenderer && listItem(c.musicResponsiveListItemRenderer))
    .filter(Boolean);
  if (loose.length) out.push({ title: "Results", moreId: null, moreParams: null, items: loose });
  return out;
}

// ---------- artist ----------

export async function artist(id) {
  let page;
  try {
    page = await music("browse", { browseId: id });
  } catch (e) {
    if (e instanceof UpstreamError && (e.status === 400 || e.status === 404)) return notFound("artist not found");
    throw e;
  }
  const h = page.header?.musicImmersiveHeaderRenderer ?? page.header?.musicVisualHeaderRenderer ?? findKey(page, "musicImmersiveHeaderRenderer");
  if (!h) return notFound("artist not found");
  const subs = text(findKey(h.subscriptionButton ?? {}, "subscriberCountText"));
  const monthly = text(h.monthlyListenerCount);
  const secs = sections(page);
  return ok({
    artistId: id,
    url: `https://music.youtube.com/channel/${id}`,
    name: text(h.title),
    description: text(h.description) ?? "",
    subscribersText: subs,
    monthlyAudienceText: monthly,
    thumbnail: bestThumb(findKey(h.thumbnail ?? {}, "thumbnails")),
    sections: secs,
    // Handy shortcuts into the sections above.
    topSongs: secs.find((s) => /^(top )?songs$/i.test(s.title || ""))?.items ?? [],
    albums: secs.find((s) => /^albums$/i.test(s.title || ""))?.items ?? [],
    singles: secs.find((s) => /singles/i.test(s.title || ""))?.items ?? [],
    relatedArtists: secs.find((s) => /fans might also like|similar/i.test(s.title || ""))?.items ?? [],
    fetchedAt: now(),
  });
}

// ---------- album ----------

export async function album(id) {
  let page;
  try {
    page = await music("browse", { browseId: id });
  } catch (e) {
    if (e instanceof UpstreamError && (e.status === 400 || e.status === 404)) return notFound("album not found");
    throw e;
  }
  const h = findKey(page, "musicResponsiveHeaderRenderer") ?? findKey(page, "musicDetailHeaderRenderer");
  if (!h) return notFound("album not found");
  const sub = plainParts(h.subtitle);
  const second = plainParts(h.secondSubtitle);
  const strap = h.straplineTextOne ?? h.subtitle;
  const tracks = findAll(page, "musicShelfRenderer")
    .flatMap((s) => s.contents ?? [])
    .map((c) => c.musicResponsiveListItemRenderer && listItem(c.musicResponsiveListItemRenderer))
    .filter(Boolean)
    .map((t, i) => ({ ...t, trackNumber: t.trackNumber ?? i + 1, artists: t.artists.length ? t.artists : links(strap) }));
  return ok({
    albumId: id,
    playlistId: findAll(page, "playlistId").find((p) => typeof p === "string" && p.startsWith("OLAK")) ?? null,
    url: `https://music.youtube.com/browse/${id}`,
    title: text(h.title),
    type: sub[0] ?? null,
    year: Number(sub.find((s) => /^\d{4}$/.test(s))) || null,
    artists: links(strap),
    trackCount: Number((second.find((s) => /songs?$/i.test(s)) || "").replace(/\D/g, "")) || tracks.length,
    totalDuration: second.find((s) => /minute|hour/i.test(s)) ?? null,
    description: text(findKey(h.description ?? {}, "description")) ?? text(h.description) ?? "",
    thumbnail: bestThumb(findKey(h.thumbnail ?? {}, "thumbnails")),
    tracks,
    otherVersions: sections(page).filter((s) => s.items.length && !/songs?/i.test(s.title || "")),
    fetchedAt: now(),
  });
}

// ---------- recommended music (radio / up next) and lyrics ----------

export async function upNext(videoId) {
  const data = await music("next", { videoId, playlistId: `RDAMVM${videoId}`, isAudioOnly: true });
  const items = findAll(data, "playlistPanelVideoRenderer").map((v) => {
    const parts = plainParts(v.longBylineText);
    return {
      videoId: v.videoId,
      title: text(v.title),
      artists: links(v.longBylineText).filter((l) => l.type !== "album"),
      album: links(v.longBylineText).find((l) => l.type === "album") ?? null,
      details: parts.filter((p) => !links(v.longBylineText).some((l) => l.name === p)),
      duration: text(v.lengthText),
      durationSeconds: durationToSeconds(text(v.lengthText)),
      thumbnail: bestThumb(v.thumbnail?.thumbnails),
    };
  });
  if (!items.length) return notFound("no recommendations for this video");
  const tabs = findKey(data, "tabs") ?? [];
  const tabId = (name) => findKey(tabs.find((t) => text(t.tabRenderer?.title) === name) ?? {}, "browseId") ?? null;
  return ok({
    videoId,
    radioPlaylistId: `RDAMVM${videoId}`,
    tracks: items.filter((t) => t.videoId !== videoId),
    lyricsId: tabId("Lyrics"),
    relatedId: tabId("Related"),
    fetchedAt: now(),
  });
}

// "You might also like", similar artists etc. for a song.
export async function relatedMusic(videoId) {
  const n = await upNext(videoId);
  if (n.status !== 200) return n;
  if (!n.body.relatedId) return ok({ videoId, sections: [], fetchedAt: now() });
  const page = await music("browse", { browseId: n.body.relatedId });
  const secs = sections(page);
  return ok({
    videoId,
    sections: secs,
    message: secs.length ? null : "YouTube Music has no related content for this song",
    fetchedAt: now(),
  });
}

export async function lyrics(videoId) {
  const n = await upNext(videoId);
  if (n.status !== 200) return n;
  if (!n.body.lyricsId) return notFound("no lyrics for this song");
  const page = await music("browse", { browseId: n.body.lyricsId });
  const shelf = findKey(page, "musicDescriptionShelfRenderer");
  if (!shelf) return notFound("no lyrics for this song", text(findKey(page, "messageRenderer")?.text) ?? null);
  return ok({ videoId, lyrics: text(shelf.description), source: text(shelf.footer), fetchedAt: now() });
}

// ---------- search suggestions ----------

export async function suggest(q) {
  const data = await music("music/get_search_suggestions", { input: q });
  const suggestions = findAll(data, "searchSuggestionRenderer").map((s) => text(s.suggestion));
  const results = findAll(data, "musicResponsiveListItemRenderer").map(listItem);
  return ok({ query: q, suggestions, results });
}

// ---------- search with a type filter ----------

const FILTERS = {
  songs: "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D",
  videos: "EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D",
  albums: "EgWKAQIYAWoKEAkQChAFEAMQBA%3D%3D",
  artists: "EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D",
  playlists: "EgeKAQQoAEABagoQAxAEEAoQCRAF",
};

export async function search(q, type) {
  const params = FILTERS[type];
  const data = await music("search", params ? { query: q, params } : { query: q });
  return ok({ query: q, type: params ? type : "all", sections: sections(data), fetchedAt: now() });
}
