# spotify-relay

A small Cloudflare Worker that relays read-only requests to the **official
Spotify Web API** (search, tracks, albums, artists, playlists). It handles the
access token for you, and only callers with the shared secret can use it.

It uses Spotify's Client Credentials flow, so it can read the public catalogue
but not user data (no playback, no private playlists). Spotify's own rate
limits and Developer Terms apply; a `429` includes Spotify's `retry-after`.

## Setup

1. Create an app at <https://developer.spotify.com/dashboard> to get a Client ID and Secret.
2. From this folder:

```bash
npm install
npx wrangler secret put RELAY_KEY
npx wrangler secret put SPOTIFY_CLIENT_ID
npx wrangler secret put SPOTIFY_CLIENT_SECRET
npm run deploy
```

For local dev, put the three values in `.dev.vars` and run `npm run dev`.

## Usage

```bash
curl "https://<your-spotify-worker>.workers.dev/search?q=shalsheles&type=track&limit=5" \
  -H "x-relay-key: $RELAY_KEY"
```

```bash
curl "https://<your-spotify-worker>.workers.dev/albums/<album-id>/tracks" \
  -H "x-relay-key: $RELAY_KEY"
```

| Status | Meaning |
|--------|---------|
| 403 | missing or wrong `x-relay-key` |
| 404 | path isn't under search/tracks/albums/artists/playlists |
| 405 | method wasn't GET |
| 429 | Spotify rate limit; wait `retry-after` seconds |
| 502 | couldn't reach Spotify or get a token |
