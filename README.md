# yt-relay

A small Cloudflare Worker that relays requests to three YouTube
endpoints (`search`, `browse`, `next`) for a personal site. Only
callers who send the shared secret can use it.

> This relay uses YouTube's unofficial internal API. It is not the official
> YouTube Data API, it can break without warning, and you are responsible for
> following YouTube's Terms of Service. YouTube still applies its own limits.

## Setup

```bash
npm install
npx wrangler secret put RELAY_KEY
npm run deploy
```

For local dev, put `RELAY_KEY=...` in `.dev.vars` (git-ignored) and run `npm run dev`.

## YouTube Music

A separate relay for YouTube Music (`music.youtube.com`) is in
[`youtube-music/`](youtube-music/). Deploy it the same way from inside that folder.

## Spotify

A relay for the official Spotify Web API is in [`spotify/`](spotify/).
It needs a Spotify developer Client ID and Secret; see its README.

## Usage

```bash
curl -X POST "https://<your-worker>.workers.dev/search" \
  -H "x-relay-key: $RELAY_KEY" \
  -H "content-type: application/json" \
  -d '{"context":{"client":{"clientName":"WEB","clientVersion":"2.20240101.00.00"}},"query":"shalsheles"}'
```

## Video metadata

`GET /video?id=<videoId>` returns everything about one video: title,
description, channel, duration, publish date, category, keywords, thumbnails,
exact views and likes, live/private/unlisted flags and the embed URL.

```bash
curl "https://<your-worker>.workers.dev/video?id=dQw4w9WgXcQ" -H "x-relay-key: $RELAY_KEY"
```

```json
{
  "videoId": "dQw4w9WgXcQ",
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "title": "Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)",
  "description": "The official video for “Never Gonna Give You Up” by Rick Astley...",
  "channel": { "id": "UCuAXFkgsw1L7xaCfnd5JJOw", "name": "Rick Astley", "url": "http://www.youtube.com/@RickAstleyYT" },
  "durationSeconds": 214,
  "publishDate": "2009-10-24T23:57:33-07:00",
  "category": "Music",
  "keywords": ["rick astley", "..."],
  "thumbnail": "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
  "views": 1844675338,
  "likes": 19531659,
  "isLive": false,
  "isUnlisted": false,
  "embedUrl": "https://www.youtube.com/embed/dQw4w9WgXcQ"
}
```

(Shortened; the real response also has `thumbnails`, `uploadDate`,
`isPrivate`, `isFamilySafe`, `availableCountries`, `playability` and `fetchedAt`.)

Sometimes YouTube asks the server to "sign in to confirm you're not a bot".
When that happens, `/video` still answers from the watch page, but with fewer
fields: `partial` is `true`, `partialReason` says why, `durationSeconds` is
`null` and `publishDate` is text like `"Apr 23, 2005"`. Views and likes stay
exact either way.

## Video statistics

`GET /stats?id=<videoId>` returns exact view and like counts (the full numbers,
not "19M"):

```bash
curl "https://<your-worker>.workers.dev/stats?id=dQw4w9WgXcQ" -H "x-relay-key: $RELAY_KEY"
```

```json
{"videoId":"dQw4w9WgXcQ","title":"Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)","channel":"Rick Astley","views":1844675338,"likes":19531660,"fetchedAt":"2026-12-07T19:30:00.000Z"}
```

Counts are what YouTube shows at that moment, so views can lag by a few
hours. Dislike counts are not public. `likes` is `null` if the owner has
hidden them.

| Status | Meaning |
|--------|---------|
| 403 | missing or wrong `x-relay-key` |
| 404 | endpoint isn't search/browse/next |
| 405 | wrong method (POST for search/browse/next, GET for stats/video) |
| 400 | body isn't JSON, or bad `id` for stats/video |
| 413 | body is over 64 KiB |
| 502 | YouTube couldn't be reached |
