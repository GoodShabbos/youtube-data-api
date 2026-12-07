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
| 405 | wrong method (POST for search/browse/next, GET for stats) |
| 400 | body isn't JSON, or bad `id` for stats |
| 413 | body is over 64 KiB |
| 502 | YouTube couldn't be reached |
