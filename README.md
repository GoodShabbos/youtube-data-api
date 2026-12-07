# yt-relay

Small Cloudflare Workers that give a personal site read-only access to YouTube
and YouTube Music data: video details and statistics, comments, channels,
playlists, live streams, new-upload alerts, artists, albums, lyrics and more.
Only callers who send the shared secret (`x-relay-key`) can use them.

| Folder | What it talks to |
|--------|------------------|
| `/` (this folder) | YouTube (`www.youtube.com`) |
| [`youtube-music/`](youtube-music/) | YouTube Music (`music.youtube.com`) |
| [`spotify/`](spotify/) | the official Spotify Web API (needs a free Spotify developer app) |

> These relays use YouTube's unofficial internal API, not the official
> YouTube Data API. It can change without warning, YouTube still applies its
> own limits, and you are responsible for following YouTube's Terms of Service.

## Setup

```bash
npm install
npx wrangler secret put RELAY_KEY
npm run deploy
```

For local dev, put `RELAY_KEY=...` in `.dev.vars` (git-ignored) and run `npm run dev`.

Every request needs the header `x-relay-key: <your key>`. In the examples
below, `$W` is your worker's address, e.g. `https://yt-relay.<you>.workers.dev`.

## What you can get

| You want | Request |
|----------|---------|
| Upload date, duration, category, description, keywords, thumbnails | `GET /video?id=VIDEO_ID` |
| Exact view and like counts, comment count, live viewers | `GET /stats?id=VIDEO_ID` |
| Tempo, energy, danceability, key, mood | `GET /features?id=VIDEO_ID` |
| Comments (top or newest), and replies | `GET /comments?id=VIDEO_ID&sort=top\|newest` |
| Related / recommended videos | `GET /related?id=VIDEO_ID` |
| Captions: which languages exist | `GET /captions?id=VIDEO_ID` |
| Transcript | `GET /transcript?id=VIDEO_ID&lang=en&format=json\|text` |
| Channel subscribers and statistics | `GET /channel?channel=@handle` |
| Live now, upcoming and past streams | `GET /live?channel=@handle` |
| A channel's latest uploads | `GET /uploads?channel=@handle` |
| Alerts when a channel uploads | schedule + webhook, see [New-upload alerts](#new-upload-alerts) |
| A playlist and its videos | `GET /playlist?id=PLAYLIST_ID` |
| Search suggestions / autocomplete | `GET /suggest?q=shalsh` |
| Views over time (real-time tracking) | `GET /history?id=VIDEO_ID`, see [View tracking](#view-tracking) |
| Artist, album, recommended music, lyrics, music suggestions | the [YouTube Music relay](youtube-music/) |

Wherever a request takes `channel`, you can give a channel id (`UC...`), an
`@handle` or a channel link.

Results that have more pages include a `continuation` value. Pass it back as
`?continuation=...` on the same endpoint to get the next page.

### Video details — `/video`

```bash
curl "$W/video?id=dQw4w9WgXcQ" -H "x-relay-key: $RELAY_KEY"
```

```json
{
  "videoId": "dQw4w9WgXcQ",
  "title": "Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)",
  "channel": { "id": "UCuAXFkgsw1L7xaCfnd5JJOw", "name": "Rick Astley", "url": "http://www.youtube.com/@RickAstleyYT" },
  "durationSeconds": 213,
  "publishDate": "2009-10-24T23:57:33-07:00",
  "uploadDate": "2009-10-24T23:57:33-07:00",
  "category": "Music",
  "views": 1844679342,
  "likes": 19531677,
  "commentsApprox": 2400000,
  "isLive": false,
  "thumbnail": "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
  "embedUrl": "https://www.youtube.com/embed/dQw4w9WgXcQ"
}
```

(Shortened. The full response also has `description`, `keywords`,
`thumbnails`, `liveStart`/`liveEnd` for streams, `isPrivate`, `isUnlisted`,
`isFamilySafe`, `hasCaptions`, `availableCountries` and more.)

Sometimes YouTube asks the server to "confirm you're not a bot". `/video` then
answers from the watch page instead, with fewer fields: `partial` is `true`,
`durationSeconds` and `category` are missing, and `publishDate` is text such as
`"Apr 23, 2005"`. Views and likes stay exact.

### Statistics — `/stats`

```json
{ "videoId": "dQw4w9WgXcQ", "views": 1844679342, "likes": 19531677, "commentsText": "2.4M", "commentsApprox": 2400000, "isLive": false, "liveViewers": null }
```

- **Views and likes are exact**, not rounded.
- **Comment counts are rounded** ("2.4M"). YouTube no longer shows the exact
  number anywhere on its pages.
- **For a live stream**, `liveViewers` is the exact number watching right
  now, and `views` is `null`.
- **Dislikes** aren't public, so they can't be returned.

### Tempo, energy and danceability — `/features`

YouTube has no audio data, so `/features` works out the artist and song from
the video's title and channel, finds that song in
[ReccoBeats](https://reccobeats.com) (a free music database, no key needed),
and returns its audio features:

```bash
curl "$W/features?id=dQw4w9WgXcQ" -H "x-relay-key: $RELAY_KEY"
```

```json
{
  "videoId": "dQw4w9WgXcQ",
  "searchedFor": { "artist": "Rick Astley", "title": "Never Gonna Give You Up", "durationSeconds": 213 },
  "match": { "title": "Never Gonna Give You Up", "artists": ["Rick Astley"], "durationSeconds": 214, "isrc": "GBARL9300135", "confidence": "high" },
  "features": {
    "tempo": 113.3, "energy": 0.939, "danceability": 0.721, "valence": 0.914,
    "acousticness": 0.115, "instrumentalness": 0.00004, "speechiness": 0.0376,
    "liveness": 0.108, "loudness": -11.823, "key": "G♯/A♭", "mode": "major"
  }
}
```

- `tempo` is in beats per minute. `energy`, `danceability`, `valence`
  (how happy it sounds) and the others run from 0 to 1. `loudness` is in dB.
- `confidence` says how sure the match is: `high` means the title, artist and
  length all agree, and `medium` means the title and artist agree.
- If only the title matches, a different artist's song, you get a `404` with
  the `bestGuess`, so you never silently get the wrong song's data. Add
  `&loose=1` to accept it anyway.
- You can also ask by name: `/features?title=The Man From Vilna&artist=Abie Rotenberg`.
- Non-songs (talks, ambience streams) and songs ReccoBeats doesn't know
  return `404`. Coverage of Jewish music is partial: in testing, Abie
  Rotenberg and Shulem were found, and many others weren't.

### Comments — `/comments`

Returns 20 comments per page with text, author, likes, reply count, whether
the creator hearted it, and a `repliesContinuation` for each comment that has
replies. Pass that as `?continuation=` to read the replies.

### Channels — `/channel`

```json
{
  "channelId": "UCuAXFkgsw1L7xaCfnd5JJOw",
  "name": "Rick Astley",
  "handle": "@RickAstleyYT",
  "subscribersText": "4.56M subscribers",
  "subscribersApprox": 4560000,
  "videoCount": 445,
  "totalViews": 2615076286,
  "joinedDate": "Feb 1, 2015",
  "country": "United Kingdom",
  "links": [{ "title": "Website", "link": "rickastley.co.uk" }]
}
```

Subscriber counts are rounded by YouTube itself (since 2019 not even the
official API gives exact numbers). Total views and video count are exact.

### Live streams — `/live`

Splits a channel's Live tab into `live` (on air now, with viewer counts),
`upcoming` (scheduled) and `past`.

### Captions and transcripts — `/captions`, `/transcript`

These ask YouTube for a video's caption tracks and download one. **YouTube
often refuses this from servers**, asking for proof that a real browser is
playing the video. When that happens you get a `503` with
`"error": "captions unavailable"` and YouTube's reason. That doesn't mean the
video has no captions. During testing YouTube refused every caption request,
so these two have not been seen working.

### New-upload alerts

`GET /uploads?channel=@handle` returns the 15 newest uploads, newest first
(from YouTube's public channel feed).

The worker can also check a list of channels every 15 minutes and send new
uploads to a webhook:

1. Create storage:

   ```bash
   npx wrangler kv namespace create SEEN
   ```

   Paste the id it prints into the `[[kv_namespaces]]` block in
   `wrangler.toml` and uncomment it.
2. Set `WATCH_CHANNELS` in `wrangler.toml`, e.g. `"@RickAstleyYT, @LofiGirl"`.
3. Set where alerts go:

   ```bash
   npx wrangler secret put WEBHOOK_URL
   ```

   A Discord webhook link gets a ready-to-read message; any other link gets
   JSON: `{"event":"new_uploads","channel":{...},"videos":[...]}`.
4. `npm run deploy`

The first check of a channel only records what's there, so old videos aren't
sent. `POST /uploads/check` runs a check immediately.

### View tracking

List video ids in `TRACK_VIDEOS` in `wrangler.toml` (this uses the same `SEEN`
storage as upload alerts). Every 15 minutes the worker records each video's
views, likes and live viewers. `GET /history?id=VIDEO_ID` returns those points
with a `viewsPerHour` rate between them. `POST /track/now` records a point
straight away.

YouTube updates public view counts in batches, so two points a few minutes
apart can show the same number. Live viewer counts change continuously.

### Raw relay

`POST /search`, `/browse` and `/next` pass your own request body straight to
YouTube's internal API, for anything not covered above.

## Errors

| Status | Meaning |
|--------|---------|
| 400 | a required value is missing or malformed (`id`, `channel`, `q`, or the body) |
| 403 | missing or wrong `x-relay-key` |
| 404 | the video, channel or playlist doesn't exist or isn't available |
| 405 | wrong method (most endpoints are GET; `/search`, `/browse`, `/next`, `/uploads/check` and `/track/now` are POST) |
| 413 | body over 64 KiB (raw relay) |
| 502 | YouTube couldn't be reached or answered with an error |
| 503 | YouTube refused captions to the server, see above |
