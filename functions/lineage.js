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
var CANONICAL_PARAMS = [
  ["/", ["period", "era"]],
  ["/recap", ["event"]],
  ["/archetype/*", ["period", "recap", "trio", "era"]],
  ["/lineage", ["class"]],
  ["/guide", ["tab"]],
  ["/cr", ["tab"]],
  ["/venue", ["tab", "kind"]],
  ["/prices", ["card"]]
];
function defaultCanonical(requestUrl) {
  const url = new URL(requestUrl);
  let path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "");
  const rule = CANONICAL_PARAMS.find(([p]) => p.endsWith("/*") ? path.startsWith(p.slice(0, -1)) : path === p);
  const qs = (rule ? rule[1] : []).filter((key) => url.searchParams.get(key)).map((key) => `${key}=${encodeURIComponent(url.searchParams.get(key))}`).join("&");
  return `${url.origin}${path}${qs ? `?${qs}` : ""}`;
}
async function serveWithOG(context, ogProps) {
  const origin = new URL(context.request.url).origin;
  if (!ogProps.noindex && ogProps.canonical === void 0) {
    ogProps = { ...ogProps, canonical: defaultCanonical(context.request.url) };
  }
  const indexRes = await context.env.ASSETS.fetch(new Request(`${origin}/index.html`));
  let html = await indexRes.text();
  if (!ogProps.defaultOG) html = injectOG(html, ogProps);
  else if (ogProps.canonical) {
    html = html.replace("</head>", `  <link rel="canonical" href="${escapeHtml(ogProps.canonical)}" />
</head>`);
  }
  const extraHeaders = {};
  if (ogProps.noindex) {
    const robots = ogProps.noindex === "follow" ? "noindex" : "noindex, nofollow";
    html = html.replace("</head>", `  <meta name="robots" content="${robots}" />
</head>`);
    extraHeaders["X-Robots-Tag"] = robots;
  }
  return new Response(html, {
    headers: {
      ...extraHeaders,
      "Content-Type": "text/html;charset=UTF-8",
      // Keep this short. The HTML names hashed asset files, so a stale copy asks
      // for chunks a deploy already replaced -> 404 -> the error screen, and the
      // screen's recovery button hits the very same cached HTML. 300s meant the
      // site could look broken for five minutes after every deploy; main.jsx only
      // budgets ~4s of automatic retries. The _headers rule for /index.html does
      // not help here — real entry points are /prices, /cards, … not /index.html.
      "Cache-Control": "public, max-age=30"
    }
  });
}

// _lineage.js
function eraCanon(codes, param) {
  const parts = String(param).split("~");
  const si = codes.indexOf(parts[0]);
  if (si < 0) return null;
  let ei = si;
  if (parts.length > 1) {
    ei = codes.indexOf(parts[1]);
    if (ei < 0) return null;
  }
  ei = Math.min(Math.max(ei, si), si + 1);
  return si === ei ? codes[si] : `${codes[si]}~${codes[ei]}`;
}
function resolveLineage(lookup, sp) {
  const get = (k) => (sp.get(k) || "").trim();
  const view = get("view");
  if (view === "era") {
    const raw = get("era");
    const canon = raw ? eraCanon(lookup.eras, raw) : lookup.eraDefault;
    if (raw && !canon) return { notFound: true };
    const [title2, description2, imageUrl] = canon && lookup.eraStates[canon] || lookup.cls[""];
    return { title: title2, description: description2, imageUrl: imageUrl || null, canonicalQuery: raw ? `view=era&era=${encodeURIComponent(canon)}` : "view=era" };
  }
  const cls = get("class");
  const archId = get("archetype");
  if (cls && !lookup.classes.includes(cls)) return { notFound: true };
  const shown = cls || lookup.classes[0];
  let archName = null;
  if (archId) {
    archName = lookup.arch[shown]?.[archId];
    if (!archName) return { notFound: true };
  }
  const [clsTitle, description] = lookup.cls[cls] || lookup.cls[""];
  const q = [];
  if (cls) q.push(`class=${encodeURIComponent(cls)}`);
  if (archId) q.push(`archetype=${encodeURIComponent(archId)}`);
  const title = archName ? `${archName}\uFF08${lookup.labels[shown] || shown}\uFF09\u306E\u7CFB\u8B5C | ${lookup.site}` : clsTitle;
  return { title, description, imageUrl: null, canonicalQuery: q.join("&") };
}

// lineage.js
async function serveLineage(context) {
  const url = new URL(context.request.url);
  const origin = url.origin;
  let lookup;
  try {
    lookup = await fetchJson(`${origin}/data/og/lineage.json`);
    if (!lookup?.v) throw new Error("bad lookup");
  } catch {
    return serveIndex(context);
  }
  const r = resolveLineage(lookup, url.searchParams);
  if (r.notFound) return serveNoindex(context);
  const canonical = `${origin}/lineage${r.canonicalQuery ? `?${r.canonicalQuery}` : ""}`;
  try {
    return await serveWithOG(context, {
      title: r.title,
      description: r.description,
      imageUrl: r.imageUrl,
      pageUrl: canonical,
      canonical
    });
  } catch {
    return serveIndex(context);
  }
}
var onRequest = serveLineage;
export {
  onRequest
};
