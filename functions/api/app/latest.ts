// The newest Verxl app release (version and download links), cached for ten minutes so pages don't each ask GitHub.
const REPO = "simonhavlik/verxl-protocol";

export const onRequestGet: PagesFunction = async ({ request }) => {
  const cache = (caches as any).default as Cache;
  const key = new Request(new URL("/api/app/latest", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  let body: any = { version: null, assets: {} };
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "verxl.com" } });
    if (r.ok) {
      const rel: any = await r.json();
      const assets: Record<string, string> = {};
      for (const a of rel.assets || []) assets[a.name] = a.browser_download_url;
      body = { version: String(rel.tag_name || "").replace(/^v/, ""), published: rel.published_at, assets };
    }
  } catch {}
  const res = new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600", "Access-Control-Allow-Origin": "*" } });
  if (body.version) await cache.put(key, res.clone());
  return res;
};
