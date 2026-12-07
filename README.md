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

| Status | Meaning |
|--------|---------|
| 403 | missing or wrong `x-relay-key` |
| 404 | endpoint isn't search/browse/next |
| 405 | method wasn't POST |
| 400 / 413 | body isn't JSON, or is over 64 KiB |
| 502 | YouTube couldn't be reached |
