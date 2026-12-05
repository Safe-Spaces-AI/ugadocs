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
    <link rel="stylesheet" href="/site.css" />
    <script src="/site.js"></script>
    <style>
      main { max-width: 860px; margin: 0 auto; padding: 40px 20px 64px; }
      .meta { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 0.82rem; color: var(--muted); }
      .tag { background: var(--accent-soft); color: var(--accent); font-weight: 700; padding: 2px 9px; border-radius: 999px; font-size: 0.76rem; }
      .prose h2, .prose h3, .prose h4 { margin: 28px 0 10px; line-height: 1.25; }
      .prose p { margin: 0 0 16px; color: var(--ink-2); }
      .prose ul { margin: 0 0 16px; padding-left: 22px; color: var(--ink-2); }
      .prose li { margin-bottom: 6px; }
      .prose pre { background: var(--code-bg); color: var(--code-ink); padding: 16px; border-radius: 10px; overflow-x: auto; font-family: var(--mono); font-size: 0.86rem; }
      .prose code { font-family: var(--mono); font-size: 0.88em; background: var(--surface-2); padding: 2px 5px; border-radius: 4px; }
      .prose pre code { background: transparent; padding: 0; }
      .prose a { color: var(--accent); font-weight: 600; }
      .back { display: inline-block; margin-bottom: 18px; color: var(--accent); text-decoration: none; font-weight: 600; font-size: 0.9rem; }
      .series-box { border-left: 4px solid var(--accent); background: var(--accent-soft); border-radius: 0 12px 12px 0; padding: 16px 20px; margin-bottom: 24px; }
      .series-box h3 { margin: 0 0 6px; font-size: 1rem; }
      .series-box p { margin: 0; font-size: 0.9rem; color: var(--ink-2); }
    </style>
  </head>
  <body>
    <div class="ug-ribbon"></div>
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="/">
          <img src="/opendoc-mark.svg" alt="Ugadocs" width="26" height="26" />
          <span>Ugadocs</span>
        </a>
        <nav class="site-nav" aria-label="Primary navigation">
          <a href="/features">Features</a>
          <a href="/demo">Live Demo</a>
          <a href="/mcp-docs">MCP Docs</a>
          <a href="/self-hosting">Self-Hosting</a>
          <a href="/blog" class="${activeNav === "blog" ? "active" : ""}">Blog</a>
          <a href="/changelog" class="${activeNav === "changelog" ? "active" : ""}">Changelog</a>
        </nav>
        <div class="header-actions">
          <button class="theme-toggle" type="button" data-theme-toggle aria-label="Toggle color theme">☾</button>
          <a class="btn btn-ghost btn-sm" href="/signin">Sign in</a>
          <a class="btn btn-primary btn-sm" href="/signin?mode=register">Start Free</a>
          <button class="mobile-menu-btn" type="button" data-mobile-menu aria-expanded="false" aria-label="Toggle navigation">☰</button>
        </div>
      </div>
    </header>
    <main>${bodyHtml}</main>
    <footer class="site-footer">
      <div class="container">
        <div class="footer-bottom" style="border-top:0;padding-top:0;">
          <span>Ugadocs: Sovereign Collaborative Documents</span>
          <div><a href="/features">Features</a> &middot; <a href="/mcp-docs">MCP Docs</a> &middot; <a href="/self-hosting">Self-Hosting</a> &middot; <a href="/blog">Blog</a> &middot; <a href="/changelog">Changelog</a> &middot; <a href="https://github.com/Safe-Spaces-AI/ugadocs" target="_blank" rel="noopener">GitHub</a></div>
        </div>
      </div>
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

  const seriesHtml = `<div class="series-box">
    <h3>Series: Building Ugadocs in Public</h3>
    <p>Follow our engineering notes on Rust/WASM DOCX fidelity, native Streamable HTTP MCP, typed structured fields, and sovereign deployment across Africa and beyond.</p>
  </div>`;

  return pageShell(
    "Ugadocs Blog: Product Notes and Engineering Writeups",
    "Product updates, engineering architecture notes, and guides from the Ugadocs team.",
    "blog",
    `<h1>Ugadocs Blog</h1><p class="lede">Product notes, security writeups, and engineering updates from the Ugadocs team.</p>${seriesHtml}${listHtml}`,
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
