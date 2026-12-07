// Tempo, energy, danceability and other audio features for a YouTube video,
// looked up by song name in ReccoBeats (free, no key): https://reccobeats.com
// YouTube itself has no such data, so this matches the video to a song.
import { innertube, findKey, text } from "./lib.js";

const RB = "https://api.reccobeats.com/v1";
const KEYS = ["C", "C♯/D♭", "D", "D♯/E♭", "E", "F", "F♯/G♭", "G", "G♯/A♭", "A", "A♯/B♭", "B"];

const norm = (s) =>
  (s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9֐-׿ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// "Artist - Song (Official Video) [4K] ft. X" -> { artist, title }
export function parseVideoTitle(rawTitle, channelName = "") {
  let t = (rawTitle || "")
    .replace(/[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|remaster|4k|hd|hq|live|clip|music)[^)\]]*[)\]]/gi, "")
    .replace(/\s+(ft\.?|feat\.?|featuring)\s+.*$/i, "")
    .replace(/\s*[|｜•].*$/, "")
    .replace(/#\S+/g, "")
    .trim();
  const channel = (channelName || "").replace(/\s*-\s*Topic$/i, "").replace(/VEVO$/i, "").trim();
  const dash = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) return { artist: dash[1].trim(), title: dash[2].trim() };
  return { artist: channel || null, title: t };
}

async function rb(path) {
  const r = await fetch(`${RB}${path}`, { headers: { accept: "application/json" } });
  if (r.status === 404) return null;
  if (!r.ok) throw Object.assign(new Error(`ReccoBeats answered ${r.status}`), { status: r.status });
  return r.json();
}

function score(track, want) {
  const tt = norm(track.trackTitle);
  const wt = norm(want.title);
  let s = 0;
  if (tt === wt) s += 3;
  else if (tt.startsWith(wt) || wt.startsWith(tt)) s += 2;
  else if (tt.includes(wt) || wt.includes(tt)) s += 1;
  else return 0;
  const names = (track.artists || []).map((a) => norm(a.name));
  const wa = norm(want.artist);
  if (wa && names.some((n) => n === wa)) s += 3;
  else if (wa && names.some((n) => n.includes(wa) || wa.includes(n))) s += 2;
  if (want.durationSeconds && track.durationMs) {
    const diff = Math.abs(track.durationMs / 1000 - want.durationSeconds);
    if (diff <= 3) s += 2;
    else if (diff <= 10) s += 1;
    else if (diff > 60) s -= 2;
  }
  return s;
}

function shape(f) {
  return {
    tempo: f.tempo != null ? Math.round(f.tempo * 10) / 10 : null,
    energy: f.energy ?? null,
    danceability: f.danceability ?? null,
    valence: f.valence ?? null,
    acousticness: f.acousticness ?? null,
    instrumentalness: f.instrumentalness ?? null,
    speechiness: f.speechiness ?? null,
    liveness: f.liveness ?? null,
    loudness: f.loudness ?? null,
    key: f.key != null && f.key >= 0 ? KEYS[f.key] : null,
    mode: f.mode === 1 ? "major" : f.mode === 0 ? "minor" : null,
  };
}

// want: { title, artist, durationSeconds }
export async function featuresFor(want) {
  if (!want.title) return { status: 400, body: { error: "need a song title" } };
  const q = encodeURIComponent(want.title.slice(0, 100));
  const found = (await rb(`/track/search?searchText=${q}&size=25`))?.content ?? [];
  const ranked = found.map((t) => ({ t, s: score(t, want) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  if (!ranked.length) {
    return { status: 404, body: { error: "song not found in ReccoBeats", searchedFor: cleanWant(want) } };
  }
  // Try the best few matches; not every track has features.
  for (const { t, s } of ranked.slice(0, 3)) {
    const f = await rb(`/track/${t.id}/audio-features`);
    if (!f || f.tempo == null) continue;
    const artistMatched = s >= 5 || (!want.artist && s >= 3);
    const confidence = artistMatched && s >= 6 ? "high" : artistMatched ? "medium" : "low";
    if (confidence === "low" && !want.allowLow) {
      return {
        status: 404,
        body: {
          error: "no confident match: a song with this title exists, but not by this artist",
          searchedFor: cleanWant(want),
          bestGuess: { title: t.trackTitle, artists: (t.artists || []).map((a) => a.name) },
          hint: "add &loose=1 to accept it anyway, or pass title and artist yourself",
        },
      };
    }
    return {
      status: 200,
      body: {
        searchedFor: cleanWant(want),
        match: {
          title: t.trackTitle,
          artists: (t.artists || []).map((a) => a.name),
          durationSeconds: t.durationMs ? Math.round(t.durationMs / 1000) : null,
          isrc: t.isrc ?? null,
          spotifyUrl: t.href ?? null,
          confidence,
        },
        features: shape(f),
        source: "ReccoBeats (reccobeats.com)",
      },
    };
  }
  return { status: 404, body: { error: "song found but it has no audio features", searchedFor: cleanWant(want) } };
}

// Strip internal flags from what is echoed back.
export function cleanWant(w) {
  const { allowLow, ...rest } = w;
  return rest;
}

// For a YouTube (or YouTube Music) video id.
export async function videoFeatures(videoId, { loose = false } = {}) {
  const [data, player] = await Promise.all([
    innertube("next", { videoId }),
    innertube("player", { videoId }).catch(() => null),
  ]);
  const primary = findKey(data, "videoPrimaryInfoRenderer");
  if (!primary) return { status: 404, body: { error: "video not found or unavailable" } };
  const videoTitle = text(primary.title);
  const channel = text(findKey(findKey(data, "videoOwnerRenderer") ?? {}, "title"));
  const len = player?.videoDetails?.videoId === videoId ? Number(player.videoDetails.lengthSeconds) : null;
  const parsed = parseVideoTitle(videoTitle, channel);
  const tries = [{ ...parsed, durationSeconds: len || null }];
  // "Song - Artist" titles: also try the other way round.
  const dash = videoTitle.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) tries.push({ ...parseVideoTitle(`${parsed.title} - ${parsed.artist}`, channel), durationSeconds: len || null });
  let res;
  for (const want of tries) {
    res = await featuresFor(want);
    if (res.status === 200) break;
  }
  if (res.status !== 200 && loose) res = await featuresFor({ ...tries[0], allowLow: true });
  return { status: res.status, body: { videoId, videoTitle, channel, ...res.body } };
}
