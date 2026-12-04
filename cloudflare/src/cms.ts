// SPDX-License-Identifier: Apache-2.0
// Safe Markdown-to-HTML and server-rendered pages for `ugadocs.dev/blog` and `ugadocs.dev/changelog`.
// Zero em-dashes, clean editorial typography, strict HTML escaping (XSS-safe).

import type { CmsPostRow } from "./db/d1.ts";

function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^(https?:\/\/|\/)/i.test(trimmed)) return esc(trimmed);
  return "#";
}

function renderInline(line: string): string {
  let out = esc(line);
  // Inline code
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Links [label](url)
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) => {
    return `<a href="${safeUrl(url)}" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold and italic
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return out;
}

/** Deterministic, XSS-safe Markdown renderer for blog posts and changelog writeups. */
export function renderMarkdownHtml(markdown: string): string {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let listItems: string[] = [];
  let paraLines: string[] = [];

  const flushPara = () => {
    if (paraLines.length > 0) {
      blocks.push(`<p>${renderInline(paraLines.join(" "))}</p>`);
      paraLines = [];
    }
  };
  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push(`<ul>${listItems.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      listItems = [];
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushPara();
      flushList();
      if (inCode) {
        blocks.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      const level = Math.min(4, heading[1].length + 1);
      blocks.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(line.trim());
    if (bullet) {
      flushPara();
      listItems.push(bullet[1]);
      continue;
    }
    flushList();
    paraLines.push(line.trim());
  }
  if (inCode) {
    blocks.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
  }
  flushPara();
  flushList();
  return blocks.join("\n");
}

function pageShell(title: string, description: string, activeNav: "blog" | "changelog", bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <link rel="icon" href="/opendoc-mark.svg" type="image/svg+xml" />
    <style>
      :root {
        --bg: #fafaf8; --surface: #ffffff; --ink: #17221d; --muted: #5a6660;
        --line: #e2e6e3; --accent: #176b45; --accent-soft: #eaf5ef;
        --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      * { box-sizing: border-box; }
      body { margin: 0; font-family: var(--sans); background: var(--bg); color: var(--ink); line-height: 1.65; }
      .ug-ribbon { height: 4px; background: linear-gradient(90deg, #000 0 33.3%, #fcdc04 33.3% 66.6%, #d90000 66.6% 100%); }
      header { background: var(--surface); border-bottom: 1px solid var(--line); }
      .header-inner { max-width: 860px; margin: 0 auto; padding: 14px 20px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
      .brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 700; text-decoration: none; color: inherit; }
      nav { display: flex; gap: 16px; align-items: center; font-size: 0.9rem; }
      nav a { text-decoration: none; color: var(--muted); font-weight: 600; }
      nav a:hover, nav a.active { color: var(--accent); }
      main { max-width: 860px; margin: 0 auto; padding: 40px 20px 64px; }
      h1 { margin: 0 0 10px; font-size: clamp(1.8rem, 4vw, 2.4rem); line-height: 1.15; letter-spacing: -0.03em; }
      .lede { color: var(--muted); font-size: 1.05rem; margin: 0 0 32px; }
      .card { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 24px; margin-bottom: 18px; }
      .card h2 { margin: 8px 0 8px; font-size: 1.3rem; line-height: 1.25; }
      .card h2 a { color: inherit; text-decoration: none; }
      .card h2 a:hover { color: var(--accent); }
      .meta { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 0.82rem; color: var(--muted); }
      .tag { background: var(--accent-soft); color: var(--accent); font-weight: 700; padding: 2px 9px; border-radius: 999px; font-size: 0.76rem; }
      .prose h2, .prose h3, .prose h4 { margin: 28px 0 10px; line-height: 1.25; }
      .prose p { margin: 0 0 16px; }
      .prose ul { margin: 0 0 16px; padding-left: 22px; }
      .prose li { margin-bottom: 6px; }
      .prose pre { background: #171c19; color: #e8eeea; padding: 16px; border-radius: 10px; overflow-x: auto; font-family: var(--mono); font-size: 0.86rem; }
      .prose code { font-family: var(--mono); font-size: 0.88em; background: #eff2f0; padding: 2px 5px; border-radius: 4px; }
      .prose pre code { background: transparent; padding: 0; }
      .prose a { color: var(--accent); font-weight: 600; }
      .back { display: inline-block; margin-bottom: 18px; color: var(--accent); text-decoration: none; font-weight: 600; font-size: 0.9rem; }
      footer { max-width: 860px; margin: 0 auto; padding: 20px; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.84rem; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
      footer a { color: inherit; text-decoration: none; }
    </style>
  </head>
  <body>
    <div class="ug-ribbon"></div>
    <header>
      <div class="header-inner">
        <a class="brand" href="/">
          <img src="/opendoc-mark.svg" alt="Ugadocs" width="24" height="24" />
          <span>Ugadocs</span>
        </a>
        <nav>
          <a href="/">Home</a>
          <a href="/editor.html">Editor</a>
          <a href="/blog" class="${activeNav === "blog" ? "active" : ""}">Blog</a>
          <a href="/changelog" class="${activeNav === "changelog" ? "active" : ""}">Changelog</a>
          <a href="/docs.html">Docs</a>
        </nav>
      </div>
    </header>
    <main>${bodyHtml}</main>
    <footer>
      <span>Ugadocs</span>
      <div><a href="/blog">Blog</a> &middot; <a href="/changelog">Changelog</a> &middot; <a href="https://github.com/Safe-Spaces-AI/ugadocs" target="_blank" rel="noopener">GitHub</a></div>
    </footer>
  </body>
</html>`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export function renderBlogIndexPage(posts: CmsPostRow[]): string {
  const listHtml =
    posts.length === 0
      ? `<div class="card"><p>No blog posts have been published yet. Check back soon.</p></div>`
      : posts
          .map(
            (p) => `<article class="card">
              <div class="meta">
                ${p.category ? `<span class="tag">${esc(p.category)}</span>` : ""}
                <span>${esc(fmtDate(p.published_at || p.created_at))}</span>
                <span>By ${esc(p.author_name)}</span>
              </div>
              <h2><a href="/blog/${encodeURIComponent(p.slug)}">${esc(p.title)}</a></h2>
              ${p.summary ? `<p style="margin:0;color:var(--muted);">${esc(p.summary)}</p>` : ""}
            </article>`,
          )
          .join("\n");

  return pageShell(
    "Ugadocs Blog: Product Notes and Engineering Writeups",
    "Product updates, engineering architecture notes, and guides from the Ugadocs team.",
    "blog",
    `<h1>Ugadocs Blog</h1><p class="lede">Product notes, security writeups, and engineering updates from the Ugadocs team.</p>${listHtml}`,
  );
}

export function renderBlogPostPage(post: CmsPostRow): string {
  const body = `
    <a class="back" href="/blog">&larr; Back to Blog</a>
    <article class="card">
      <div class="meta">
        ${post.category ? `<span class="tag">${esc(post.category)}</span>` : ""}
        <span>${esc(fmtDate(post.published_at || post.created_at))}</span>
        <span>By ${esc(post.author_name)}</span>
      </div>
      <h1 style="margin-top:10px;">${esc(post.title)}</h1>
      ${post.summary ? `<p class="lede" style="margin-bottom:24px;">${esc(post.summary)}</p>` : ""}
      <div class="prose">${renderMarkdownHtml(post.body_markdown)}</div>
    </article>`;
  return pageShell(
    `${post.title} | Ugadocs Blog`,
    post.summary || post.title,
    "blog",
    body,
  );
}

export function renderChangelogPage(entries: CmsPostRow[]): string {
  const listHtml =
    entries.length === 0
      ? `<div class="card"><p>No changelog releases have been published yet.</p></div>`
      : entries
          .map(
            (e) => `<article class="card" id="${esc(e.slug)}">
              <div class="meta">
                ${e.version_tag ? `<span class="tag">${esc(e.version_tag)}</span>` : ""}
                ${e.category ? `<span class="tag">${esc(e.category)}</span>` : ""}
                <span>${esc(fmtDate(e.published_at || e.created_at))}</span>
              </div>
              <h2>${esc(e.title)}</h2>
              ${e.summary ? `<p style="color:var(--muted);margin-top:0;">${esc(e.summary)}</p>` : ""}
              <div class="prose">${renderMarkdownHtml(e.body_markdown)}</div>
            </article>`,
          )
          .join("\n");

  return pageShell(
    "Ugadocs Changelog: Releases and Platform Updates",
    "Chronological release notes and improvements across Ugadocs.",
    "changelog",
    `<h1>Changelog</h1><p class="lede">Chronological product releases, security fixes, and platform improvements.</p>${listHtml}`,
  );
}
