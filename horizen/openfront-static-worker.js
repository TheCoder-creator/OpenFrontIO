const PREFIX = "/openfront";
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

function safeObjectKey(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  const decoded = [];
  try {
    for (const part of parts) {
      const value = decodeURIComponent(part);
      if (!value || value === "." || value === ".." || value.includes("/") || value.includes("\\")) {
        return null;
      }
      decoded.push(value);
    }
  } catch {
    return null;
  }
  return decoded.join("/");
}

function r2Headers(object) {
  const headers = new Headers();
  headers.set("Content-Type", object.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");
  if (object.httpEtag) headers.set("ETag", object.httpEtag);
  if (object.size !== undefined) headers.set("Content-Length", String(object.size));
  if (object.uploaded) headers.set("Last-Modified", object.uploaded.toUTCString());
  return headers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + "/")) {
      return new Response("Not found", { status: 404 });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    }
    if (!env.ASSETS || !env.OPENFRONT_LARGE_ASSETS) {
      return jsonError("OpenFront static hosting is not configured.", 503);
    }

    const requestedPath = url.pathname === PREFIX || url.pathname === PREFIX + "/"
      ? "/index.html"
      : url.pathname.slice(PREFIX.length);

    if (LARGE_MAP_PATH.test(requestedPath)) {
      const key = safeObjectKey(requestedPath);
      if (!key) return new Response("Not found", { status: 404 });
      const object = request.method === "HEAD"
        ? await env.OPENFRONT_LARGE_ASSETS.head(key)
        : await env.OPENFRONT_LARGE_ASSETS.get(key);
      if (!object) return new Response("Not found", { status: 404 });
      return new Response(request.method === "HEAD" ? null : object.body, {
        status: 200,
        headers: r2Headers(object),
      });
    }

    const assetUrl = new URL(request.url);
    assetUrl.pathname = requestedPath;
    assetUrl.search = url.search;
    const assetRequest = new Request(assetUrl.toString(), request);
    return env.ASSETS.fetch(assetRequest);
  },
};
