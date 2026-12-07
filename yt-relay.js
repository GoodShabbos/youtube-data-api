export default {
  async fetch(req, env) {
    if (req.method !== "POST" || req.headers.get("x-relay-key") !== env.RELAY_KEY) return new Response("no", { status: 403 });
    const u = new URL(req.url);
    const ep = u.pathname.replace(/^\/+/, "");
    if (!["search", "browse", "next"].includes(ep)) return new Response("no", { status: 404 });
    const r = await fetch(`https://music.youtube.com/youtubei/v1/${ep}${u.search || "?prettyPrint=false"}`, {
      method: "POST", body: await req.text(),
      headers: { "content-type": "application/json", "user-agent": "jewishmusicplayer/0.1 (personal music site; dev)",
                 "origin": "https://music.youtube.com" } });
    return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
  },
};
