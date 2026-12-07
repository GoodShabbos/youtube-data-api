# ytmusic-relay

A Cloudflare Worker that gives a personal music site read-only access to
YouTube Music: artists, albums, search, recommended music, lyrics and search
suggestions. Only callers who send the shared secret can use it.

> This relay uses YouTube Music's unofficial internal API. It can break
> without warning, YouTube still applies its own limits, and you are
> responsible for following YouTube's Terms of Service.

## Setup

From this folder:

```bash
npm install
npx wrangler secret put RELAY_KEY
npm run deploy
```

Every request needs `x-relay-key: <your key>`. `$M` below is the worker's
address.

## What you can get

| You want | Request |
|----------|---------|
| Artist info: bio, subscribers, monthly audience, songs, albums, videos, playlists | `GET /artist?id=ARTIST_ID` |
| Album info and track listing | `GET /album?id=MPREb_...` |
| Search, optionally only one type | `GET /find?q=...&type=songs\|videos\|albums\|artists\|playlists` |
| Recommended music (a radio of similar tracks) | `GET /up-next?id=VIDEO_ID` |
| "You might also like" for a song | `GET /related?id=VIDEO_ID` |
| Lyrics | `GET /lyrics?id=VIDEO_ID` |
| Tempo, energy, danceability, key, mood | `GET /features?id=VIDEO_ID` or `?title=...&artist=...` |
| Search suggestions / autocomplete | `GET /suggest?q=shalsh` |

Artist ids start with `UC`; you'll find them in `/find` results (type
`artist`). Album ids start with `MPREb_` and appear in artist pages and album
search results.

```bash
curl "$M/up-next?id=dQw4w9WgXcQ" -H "x-relay-key: $RELAY_KEY"
```

```json
{
  "videoId": "dQw4w9WgXcQ",
  "radioPlaylistId": "RDAMVMdQw4w9WgXcQ",
  "tracks": [
    { "videoId": "yPYZpwSpKmA", "title": "Rick Astley - Together Forever (Official Video) [4K Remaster]", "artists": [{ "id": "UCuAXFkgsw1L7xaCfnd5JJOw", "name": "Rick Astley" }], "duration": "3:24", "durationSeconds": 204 }
  ]
}
```

### Tempo, energy and danceability

`/features` works the same as on the YouTube relay: it matches the song by
name in [ReccoBeats](https://reccobeats.com), a free database, and returns
tempo (BPM), energy, danceability, valence, key and more, with a `confidence`
for the match. See the main README for details.

### Note on songs and albums

During testing from a cloud server, YouTube Music returned **no songs or
albums at all**, only videos, artists and playlists. This looks like a
licensing restriction on data-centre addresses. So `/album`, `type=songs` and
`type=albums` were written to YouTube Music's known page layout but have
**not been seen working**. They may work from your deployed worker. If they
come back empty, that's the likely reason. For album track listings, an
album's `OLAK5uy_...` playlist id also works with the YouTube relay's
`/playlist`.

### Raw relay

`POST /search`, `/browse` and `/next` pass your own request body to YouTube
Music's internal API.

## Errors

| Status | Meaning |
|--------|---------|
| 400 | missing or malformed `id` or `q`, or bad body |
| 403 | missing or wrong `x-relay-key` |
| 404 | not found, or no lyrics/recommendations for that song |
| 405 | wrong method (GET for the table above, POST for the raw relay) |
| 502 | YouTube Music couldn't be reached |
