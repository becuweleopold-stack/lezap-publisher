/**
 * Zap Studio API relay — Cloudflare Worker.
 *
 * Holds the TikTok client secret (Worker secret TIKTOK_CLIENT_SECRET) and relays
 * the Studio's calls to the TikTok Content Posting API. Nothing is stored:
 * access tokens come from the user's browser on each request, and video bytes are
 * streamed straight to TikTok's upload URL.
 *
 * Security: exact-origin check on every request, CORS limited to the site origin,
 * fixed TikTok endpoints only (no user-supplied URLs except a validated TikTok
 * upload URL), input validation, per-IP rate limits, no logging of tokens.
 */

const TT = "https://open.tiktokapis.com/v2";
const MAX_VIDEO_BYTES = 64 * 1024 * 1024; // single-chunk upload limit
const PRIVACY = new Set(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]);

// Best-effort per-isolate rate limiting. Pair it with a Cloudflare WAF rate-limiting rule on /api/*.
const hits = new Map();
function limited(ip, bucket, max, windowMs) {
  const key = bucket + ":" + ip;
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}

function cors(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Content-Range, X-Upload-Url",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

const SEC = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

function json(env, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...SEC, ...cors(env) } });
}

function bearer(req) {
  const h = req.headers.get("Authorization") || "";
  const m = /^Bearer ([A-Za-z0-9._\-*!~]{20,512})$/.exec(h);
  return m ? m[1] : null;
}

async function readJson(req, maxBytes = 4096) {
  const text = await req.text();
  if (text.length > maxBytes) throw new Error("body_too_large");
  return text ? JSON.parse(text) : {};
}

async function tiktok(path, { token, body, method = "POST", form } = {}) {
  const headers = {};
  let payload;
  if (token) headers.Authorization = "Bearer " + token;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json; charset=UTF-8";
    payload = JSON.stringify(body);
  }
  const r = await fetch(TT + path, { method, headers, body: payload });
  let data;
  try { data = await r.json(); } catch { data = { error: { code: "bad_upstream_response" } }; }
  return { status: r.status, data };
}

function bool(v) { return v === true; }

// Production app, or the "Test Zap" sandbox app used for testing and review demos.
function creds(env, which) {
  const t = (v) => (typeof v === "string" ? v.trim() : v); // pasted secrets may carry spaces or newlines
  return which === "sandbox"
    ? { key: t(env.TIKTOK_SANDBOX_CLIENT_KEY), secret: t(env.TIKTOK_SANDBOX_CLIENT_SECRET) }
    : { key: t(env.TIKTOK_CLIENT_KEY), secret: t(env.TIKTOK_CLIENT_SECRET) };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get("Origin");

    if (!url.pathname.startsWith("/api/")) {
      return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" } });
    }
    if (origin !== env.ALLOWED_ORIGIN) return json(env, 403, { error: "forbidden_origin" });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });

    const ip = req.headers.get("CF-Connecting-IP") || "0";
    if (limited(ip, "all", 120, 10 * 60 * 1000)) return json(env, 429, { error: "rate_limited" });

    try {
      // --- OAuth: exchange the authorization code (secret stays here) ---
      if (url.pathname === "/api/token" && req.method === "POST") {
        if (limited(ip, "token", 10, 60 * 60 * 1000)) return json(env, 429, { error: "rate_limited" });
        const { code, env: which } = await readJson(req);
        if (typeof code !== "string" || code.length < 10 || code.length > 1024) return json(env, 400, { error: "invalid_code" });
        const c = creds(env, which);
        if (!c.key || !c.secret) return json(env, 503, { error: "not_configured" });
        const r = await tiktok("/oauth/token/", {
          form: {
            client_key: c.key,
            client_secret: c.secret,
            code,
            grant_type: "authorization_code",
            redirect_uri: env.REDIRECT_URI,
          },
        });
        const d = r.data || {};
        if (!d.access_token) return json(env, 400, { error: d.error || "token_exchange_failed", error_description: d.error_description || "" });
        return json(env, 200, { access_token: d.access_token, expires_in: d.expires_in, open_id: d.open_id, scope: d.scope });
      }

      const token = bearer(req);
      if (!token) return json(env, 401, { error: "missing_token" });

      if (url.pathname === "/api/revoke" && req.method === "POST") {
        const { env: which } = await readJson(req);
        const c = creds(env, which);
        if (c.key && c.secret) await tiktok("/oauth/revoke/", { form: { client_key: c.key, client_secret: c.secret, token } });
        return json(env, 200, { ok: true });
      }

      if (url.pathname === "/api/me" && req.method === "POST") {
        const r = await tiktok("/user/info/?fields=open_id,avatar_url,display_name", { token, method: "GET" });
        return json(env, r.status, r.data);
      }

      if (url.pathname === "/api/creator" && req.method === "POST") {
        const r = await tiktok("/post/publish/creator_info/query/", { token, body: {} });
        return json(env, r.status, r.data);
      }

      if (url.pathname === "/api/init" && req.method === "POST") {
        if (limited(ip, "init", 20, 60 * 60 * 1000)) return json(env, 429, { error: "rate_limited" });
        const b = await readJson(req, 8192);
        const size = Number(b.video_size);
        if (!Number.isInteger(size) || size < 1 || size > MAX_VIDEO_BYTES) return json(env, 400, { error: "invalid_video_size" });
        const source_info = { source: "FILE_UPLOAD", video_size: size, chunk_size: size, total_chunk_count: 1 };

        let r;
        if (b.mode === "inbox") {
          r = await tiktok("/post/publish/inbox/video/init/", { token, body: { source_info } });
        } else if (b.mode === "direct") {
          const title = typeof b.title === "string" ? b.title : "";
          if (title.length > 2200) return json(env, 400, { error: "title_too_long" });
          if (!PRIVACY.has(b.privacy_level)) return json(env, 400, { error: "invalid_privacy_level" });
          if (bool(b.brand_content_toggle) && b.privacy_level === "SELF_ONLY") return json(env, 400, { error: "branded_content_cannot_be_private" });
          const post_info = {
            title,
            privacy_level: b.privacy_level,
            disable_comment: !!b.disable_comment,
            disable_duet: !!b.disable_duet,
            disable_stitch: !!b.disable_stitch,
            brand_content_toggle: bool(b.brand_content_toggle),
            brand_organic_toggle: bool(b.brand_organic_toggle),
          };
          r = await tiktok("/post/publish/video/init/", { token, body: { post_info, source_info } });
        } else {
          return json(env, 400, { error: "invalid_mode" });
        }
        return json(env, r.status, r.data);
      }

      // --- Stream the video bytes to TikTok's upload URL (validated host only) ---
      if (url.pathname === "/api/upload" && req.method === "PUT") {
        if (limited(ip, "upload", 20, 60 * 60 * 1000)) return json(env, 429, { error: "rate_limited" });
        let target;
        try { target = new URL(req.headers.get("X-Upload-Url") || ""); } catch { return json(env, 400, { error: "invalid_upload_url" }); }
        if (target.protocol !== "https:" || !(target.hostname === "open-upload.tiktokapis.com" || target.hostname.endsWith(".tiktokapis.com"))) {
          return json(env, 400, { error: "invalid_upload_url" });
        }
        const len = Number(req.headers.get("Content-Length"));
        const range = req.headers.get("Content-Range") || "";
        if (!Number.isInteger(len) || len < 1 || len > MAX_VIDEO_BYTES || !/^bytes 0-\d+\/\d+$/.test(range)) {
          return json(env, 400, { error: "invalid_upload_headers" });
        }
        const ct = req.headers.get("Content-Type") || "";
        if (!/^video\/(mp4|quicktime|webm)$/.test(ct)) return json(env, 400, { error: "invalid_content_type" });
        const up = await fetch(target.toString(), {
          method: "PUT",
          headers: { "Content-Type": ct, "Content-Length": String(len), "Content-Range": range },
          body: req.body,
        });
        return json(env, up.ok ? 200 : 502, { ok: up.ok, status: up.status });
      }

      if (url.pathname === "/api/status" && req.method === "POST") {
        const { publish_id } = await readJson(req);
        if (typeof publish_id !== "string" || !/^[A-Za-z0-9_.\-~]{4,128}$/.test(publish_id)) return json(env, 400, { error: "invalid_publish_id" });
        const r = await tiktok("/post/publish/status/fetch/", { token, body: { publish_id } });
        return json(env, r.status, r.data);
      }

      return json(env, 404, { error: "not_found" });
    } catch (e) {
      return json(env, 400, { error: "bad_request" });
    }
  },
};
