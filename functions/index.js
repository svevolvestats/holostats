// _shared.js
var CACHE_NAME = "sve-og-v1";
async function fetchJson(url) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(url);
  if (cached) return cached.json();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} \u2192 ${res.status}`);
  const text = await res.text();
  await cache.put(url, new Response(text, {
    headers: { "Content-Type": "application/json", "Cache-Control": "max-age=3600" }
  }));
  return JSON.parse(text);
}
function serveIndex(context) {
  const origin = new URL(context.request.url).origin;
  return context.env.ASSETS.fetch(new Request(`${origin}/index.html`));
}
function escapeHtml(str) {
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function injectOG(html, { title, description, imageUrl, pageUrl, canonical }) {
  let out = html;
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
  out = out.replace(
    /(<meta property="og:title" content=")[^"]*(")/,
    `$1${escapeHtml(title)}$2`
  );
  const descEscaped = escapeHtml(description);
  const prevOut = out;
  out = out.replace(
    /(<meta property="og:description" content=")[\s\S]*?(")/,
    `$1${descEscaped}$2`
  );
  if (out === prevOut) console.warn("[injectOG] og:description replacement failed \u2014 tag missing or malformed in index.html");
  if (description) {
    out = out.replace(/(<meta name="description" content=")[\s\S]*?(")/, `$1${descEscaped}$2`);
  }
  if (canonical) {
    out = out.replace(/<link rel="canonical"[^>]*>/g, "");
    out = out.replace("</head>", `  <link rel="canonical" href="${escapeHtml(canonical)}" />
</head>`);
  }
  out = out.replace(/<meta property="og:url"[^>]*>/g, "");
  if (imageUrl) {
    out = out.replace(/<meta property="og:image"[^>]*>/g, "");
    out = out.replace(/<meta name="twitter:image"[^>]*>/g, "");
  }
  const extra = [
    `<meta property="og:url" content="${escapeHtml(pageUrl)}" />`,
    // imageUrl is built from URL params on some routes (?period=, ?event=, ?s=),
    // so it must be escaped like every other attribute value here.
    imageUrl ? `<meta property="og:image" content="${escapeHtml(imageUrl)}" />` : "",
    imageUrl ? `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />` : ""
  ].filter(Boolean).join("\n  ");
  out = out.replace("</head>", `  ${extra}
</head>`);
  return out;
}
async function serveNoindex(context, status = 404) {
  const origin = new URL(context.request.url).origin;
  const indexRes = await context.env.ASSETS.fetch(new Request(`${origin}/index.html`));
  const html = (await indexRes.text()).replace(/<link rel="canonical"[^>]*>/g, "").replace("</head>", '  <meta name="robots" content="noindex" />\n</head>');
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html;charset=UTF-8",
      "Cache-Control": "public, max-age=30",
      "X-Robots-Tag": "noindex"
    }
  });
}

// holo/_era.js
var CUP_META_DIR = { bloom: "meta", entry: "entry_meta", selection: "selection_meta" };
var CUP_JP = { bloom: "\u30D6\u30EB\u30FC\u30E0", entry: "\u30A8\u30F3\u30C8\u30EA\u30FC", selection: "\u30BB\u30EC\u30AF\u30B7\u30E7\u30F3" };
var ERA_RE = /^h[A-Za-z]+\d+[A-Za-z]?$/;
var PERIOD_RE = /^\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}$/;
var EraNotFound = class extends Error {
};
async function loadEra(origin, key) {
  const [cup, era, period, extra] = String(key).split(":");
  if (extra !== void 0 || !CUP_META_DIR[cup] || !ERA_RE.test(era || "") || !PERIOD_RE.test(period || "")) {
    throw new EraNotFound();
  }
  let meta;
  try {
    meta = await fetchJson(`${origin}/data/${CUP_META_DIR[cup]}/${era}/${period}/meta.json`);
  } catch (e) {
    if (e instanceof SyntaxError || /→ 404$/.test(e?.message || "")) throw new EraNotFound();
    throw e;
  }
  return { cup, era, period, meta };
}

// holo/index.js
async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const origin = url.origin;
  const eraKey = (url.searchParams.get("era") || "").trim();
  let periodStr = "";
  let imageUrl = `${origin}/og/meta.png`;
  let canonical = `${origin}/`;
  try {
    if (eraKey) {
      const { cup, era, period, meta } = await loadEra(origin, eraKey);
      const p = meta.period ?? {};
      periodStr = `\uFF08${era} ${CUP_JP[cup]} ${p.start ?? period.split("~")[0]}\u301C${p.end ?? period.split("~")[1]}\uFF09`;
      imageUrl = `${origin}/og/meta/${cup}/${era}/${period}.png`;
      canonical = `${origin}/?era=${encodeURIComponent(eraKey)}`;
    } else {
      const last = await fetchJson(`${origin}/data/archetype_last_date.json`);
      const p = [...last.periods ?? []].sort((a, b) => a.start.localeCompare(b.start)).at(-1) ?? {};
      periodStr = p.start && p.end ? `\uFF08${p.start}\u301C${p.end}\uFF09` : "";
    }
  } catch (e) {
    if (e instanceof EraNotFound) return serveNoindex(context);
    return serveIndex(context);
  }
  try {
    const title = `\u500B\u4EBA\u6226CS\u74B0\u5883${periodStr} | \u30DB\u30ED\u30AB\u7D71\u8A08\u5C40`;
    const html = await (await env.ASSETS.fetch(new Request(`${origin}/index.html`))).text();
    return new Response(injectOG(html, { title, description: "", imageUrl, pageUrl: canonical, canonical }), {
      headers: {
        "Content-Type": "text/html;charset=UTF-8",
        // same reasoning as _shared.js serveWithOG: stale HTML points at asset
        // hashes a deploy already replaced
        "Cache-Control": "public, max-age=30"
      }
    });
  } catch {
    return serveIndex(context);
  }
}
export {
  onRequest
};
