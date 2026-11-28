const PREFIX = "/p/game";
const LARGE_MAP_PATH = /^\/_assets\/maps\/world10000\/map\.[a-zA-Z0-9_-]+\.bin$/;

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function safeMapPath(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  try {
    const decoded = parts.map((part) => decodeURIComponent(part));
    if (decoded.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\\\"))) return null;
    return "/" + decoded.join("/");
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + "/")) {
      return new Response("Not found", { status: 404 });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    if (!env.ASSETS) return jsonError("OpenFront static assets are not configured.", 503);

    const requestedPath = url.pathname === PREFIX || url.pathname === PREFIX + "/"
      ? "/index.html"
      : url.pathname.slice(PREFIX.length);

    if (LARGE_MAP_PATH.test(requestedPath)) {
      if (!env.OPENFRONT_LARGE_MAP_URL) return jsonError("The OpenFront world map release URL is not configured yet.", 503);
      const mapPath = safeMapPath(requestedPath);
      if (!mapPath) return new Response("Not found", { status: 404 });
      const headers = new Headers();
      const range = request.headers.get("Range");
      if (range) headers.set("Range", range);
      const upstream = await fetch(env.OPENFRONT_LARGE_MAP_URL, {
        method: request.method,
        headers,
        redirect: "follow",
      });
      if (!upstream.ok && upstream.status !== 206) {
        return jsonError("The OpenFront world map could not be loaded from its release asset.", 502);
      }
      const responseHeaders = new Headers(upstream.headers);
      responseHeaders.set("Content-Type", "application/octet-stream");
      responseHeaders.set("Cache-Control", "public, max-age=31536000, immutable");
      responseHeaders.set("X-Content-Type-Options", "nosniff");
      return new Response(request.method === "HEAD" ? null : upstream.body, {
        status: upstream.status,
        headers: responseHeaders,
      });
    }

    const assetUrl = new URL(request.url);
    assetUrl.pathname = requestedPath;
    assetUrl.search = url.search;
    return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
  },
};
