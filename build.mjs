// build.mjs — VAL Blog static generator
//
// Reads PUBLISHED articles from Supabase and emits a fully static, SEO-optimized
// blog into ./dist :
//   dist/index.html              blog index (list of published posts)
//   dist/<slug>/index.html       one page per article (pretty URLs)
//   dist/sitemap.xml             sitemap of the index + every article
//   dist/robots.txt              allow all + sitemap reference
//
// Runs at build time on Netlify (Node 18+). Env required:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   (build-time only; never shipped to the browser)
//   SITE_URL (optional, default https://blog.voiceafterlife.com)
//
// Trigger a rebuild whenever an article is published (Netlify build hook).

import { createClient } from '@supabase/supabase-js';
import { marked } from 'marked';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

const SITE_URL = (process.env.SITE_URL || 'https://blog.voiceafterlife.com').replace(/\/$/, '');
const MAIN_URL = 'https://voiceafterlife.com';
const OUT = 'dist';

marked.setOptions({ mangle: false, headerIds: true });

// ---------- helpers ----------
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function fmtDate(s) {
  try { return new Date(s).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); }
  catch { return ''; }
}
function iso(s) { try { return new Date(s).toISOString(); } catch { return new Date(0).toISOString(); } }

// Marketing footer appended to every article — subtle authority blurb (Joe's choice).
const ABOUT_FOOTER = `
  <aside class="about">
    <h3>About Voice After Life</h3>
    <p>Voice After Life helps families preserve their voices, videos, and written
    messages for the people they love — delivered to chosen recipients only after
    a verified passing. <a href="${MAIN_URL}">Learn more at voiceafterlife.com</a>.</p>
  </aside>`;

const CSS = `
  :root{--ink:#1b1b1f;--muted:#5c6370;--line:#e6e8ee;--accent:#6A1B9A;--bg:#fff;--soft:#faf9fc}
  *{box-sizing:border-box}
  body{margin:0;color:var(--ink);background:var(--bg);
    font-family:Georgia,"Times New Roman",serif;line-height:1.7;font-size:18px}
  .site-header{border-bottom:1px solid var(--line);background:#fff}
  .site-header .in{max-width:900px;margin:0 auto;padding:18px 24px;display:flex;align-items:center;justify-content:space-between}
  .brand{font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-weight:700;color:var(--accent);
    text-decoration:none;font-size:19px}
  .nav a{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:var(--muted);text-decoration:none;font-size:14px}
  main{max-width:760px;margin:0 auto;padding:44px 24px 80px}
  h1{font-size:34px;line-height:1.25;margin:0 0 10px}
  h2{font-size:25px;margin:1.6em 0 .4em}
  h3{font-size:20px;margin:1.4em 0 .3em}
  a{color:var(--accent)}
  .meta{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:var(--muted);font-size:14px;margin-bottom:8px}
  .pill{display:inline-block;background:var(--soft);border:1px solid var(--line);color:var(--accent);
    font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:12px;font-weight:600;
    padding:2px 10px;border-radius:999px;text-decoration:none}
  .lede{color:var(--muted);font-size:20px;margin:0 0 28px}
  article img{max-width:100%;height:auto;border-radius:8px}
  .disclaimer{font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;background:#fff8ec;
    border:1px solid #f0dcae;color:#6b5320;border-radius:10px;padding:12px 16px;margin:26px 0}
  .sources{font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14.5px;margin-top:36px;
    border-top:1px solid var(--line);padding-top:20px}
  .sources h3{font-size:16px;margin:0 0 10px}
  .sources ol{margin:0;padding-left:20px} .sources li{margin:6px 0}
  .about{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:var(--soft);border:1px solid var(--line);
    border-radius:12px;padding:20px 22px;margin:40px 0 0}
  .about h3{margin:0 0 6px;font-size:16px;color:var(--accent)}
  .about p{margin:0;font-size:15px;color:var(--muted)}
  .postlist{list-style:none;padding:0;margin:0}
  .postlist li{padding:22px 0;border-bottom:1px solid var(--line)}
  .postlist h2{margin:.1em 0 .2em;font-size:23px}
  .postlist h2 a{text-decoration:none;color:var(--ink)}
  .postlist h2 a:hover{color:var(--accent)}
  .postlist .ex{color:var(--muted);font-size:16px;margin:.2em 0 0}
  .site-footer{border-top:1px solid var(--line);color:var(--muted);
    font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:13px;text-align:center;padding:30px 24px}
  .site-footer a{color:var(--muted)}
`;

function layout({ title, desc, canonical, head = '', body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<!-- Google Analytics (GA4) — same property as voiceafterlife.com so blog traffic is tracked -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-0S3QBXLFT2"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-0S3QBXLFT2');</script>
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
${head}
<style>${CSS}</style>
</head>
<body>
<header class="site-header"><div class="in">
  <a class="brand" href="/">Voice After Life — Blog</a>
  <nav class="nav"><a href="${MAIN_URL}">voiceafterlife.com →</a></nav>
</div></header>
<main>${body}</main>
<footer class="site-footer">
  © ${new Date().getFullYear()} Voice After Life, Inc. · <a href="${MAIN_URL}">voiceafterlife.com</a>
</footer>
</body>
</html>`;
}

function articlePage(a) {
  const url = `${SITE_URL}/${a.slug}/`;
  const title = `${a.seo_title || a.title} | Voice After Life`;
  const desc = a.seo_desc || a.excerpt || '';
  const sources = Array.isArray(a.sources_json) ? a.sources_json : [];
  const sourcesHtml = sources.length ? `
    <div class="sources"><h3>Sources</h3><ol>${sources.map((s) =>
      `<li><a href="${esc(s.url || '#')}" rel="noopener nofollow" target="_blank">${esc(s.title || s.url || 'Source')}</a>${s.publisher ? ' — ' + esc(s.publisher) : ''}</li>`
    ).join('')}</ol></div>` : '';
  const disclaimerHtml = a.disclaimers ? `<div class="disclaimer">${esc(a.disclaimers)}</div>` : '';
  const img = a.image_url ? `<meta property="og:image" content="${esc(a.image_url)}">` : '';

  const jsonld = {
    '@context': 'https://schema.org', '@type': 'Article',
    headline: a.title, description: desc,
    datePublished: iso(a.published_at || a.created_at), dateModified: iso(a.updated_at || a.published_at || a.created_at),
    author: { '@type': 'Organization', name: 'Voice After Life' },
    publisher: { '@type': 'Organization', name: 'Voice After Life', url: MAIN_URL },
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    ...(a.image_url ? { image: a.image_url } : {}),
  };

  const head = `
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(a.seo_title || a.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:site_name" content="Voice After Life">
${img}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(a.seo_title || a.title)}">
<meta name="twitter:description" content="${esc(desc)}">
<script type="application/ld+json">${JSON.stringify(jsonld)}</script>`;

  const body = `
<article>
  <div class="meta"><span class="pill">${esc(a.pillar || 'Legacy')}</span> · ${fmtDate(a.published_at || a.created_at)}</div>
  <h1>${esc(a.title)}</h1>
  ${a.excerpt ? `<p class="lede">${esc(a.excerpt)}</p>` : ''}
  ${a.image_url ? `<p><img src="${esc(a.image_url)}" alt="${esc(a.image_alt || a.title)}"></p>` : ''}
  ${marked.parse(a.body_md || '')}
  ${disclaimerHtml}
  ${sourcesHtml}
  ${ABOUT_FOOTER}
</article>
<p style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px"><a href="/">← All articles</a></p>`;

  return layout({ title, desc, canonical: url, head, body });
}

function indexPage(list) {
  const body = `
<h1>Voice After Life — Blog</h1>
<p class="lede">Guidance and stories on preserving what matters — voices, memories, and legacy — for the people you love.</p>
<ul class="postlist">
${list.map((a) => `
  <li>
    ${a.image_url ? `<a href="/${esc(a.slug)}/"><img src="${esc(a.image_url)}" alt="${esc(a.image_alt || a.title)}" style="width:100%;max-height:220px;object-fit:cover;border-radius:8px;margin:0 0 12px;display:block"></a>` : ''}
    <div class="meta"><span class="pill">${esc(a.pillar || 'Legacy')}</span> · ${fmtDate(a.published_at || a.created_at)}</div>
    <h2><a href="/${esc(a.slug)}/">${esc(a.title)}</a></h2>
    ${a.excerpt ? `<p class="ex">${esc(a.excerpt)}</p>` : ''}
  </li>`).join('')}
</ul>
${list.length === 0 ? '<p class="ex">New articles are on the way.</p>' : ''}`;
  return layout({
    title: 'Voice After Life — Blog',
    desc: 'Guidance and stories on preserving voices, memories, and legacy for the people you love.',
    canonical: `${SITE_URL}/`,
    head: `<meta property="og:type" content="website"><meta property="og:title" content="Voice After Life — Blog"><meta property="og:url" content="${SITE_URL}/">`,
    body,
  });
}

function sitemap(list) {
  const urls = [`${SITE_URL}/`, ...list.map((a) => `${SITE_URL}/${a.slug}/`)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u, i) => `  <url><loc>${u}</loc>${i > 0 ? `<lastmod>${iso(list[i - 1].published_at || list[i - 1].created_at)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>`;
}

// ---------- run ----------
async function main() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }
  const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  const { data: articles, error } = await db
    .from('content_articles').select('*')
    .eq('status', 'published').order('published_at', { ascending: false });
  if (error) { console.error('Supabase error:', error.message); process.exit(1); }

  const list = articles || [];
  console.log(`Building ${list.length} published article(s) -> ${SITE_URL}`);
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, 'index.html'), indexPage(list));
  for (const a of list) {
    const dir = path.join(OUT, a.slug);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), articlePage(a));
  }
  await writeFile(path.join(OUT, 'sitemap.xml'), sitemap(list));
  await writeFile(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  console.log('Done.');
}

export { articlePage, indexPage, sitemap, layout };

if (import.meta.url === `file://${process.argv[1]}`) main();
