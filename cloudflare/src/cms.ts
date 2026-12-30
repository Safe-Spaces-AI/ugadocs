// SPDX-License-Identifier: Apache-2.0
// Safe Markdown-to-HTML and server-rendered pages for `ugadocs.dev/blog` and `ugadocs.dev/changelog`.
// Zero em-dashes, clean editorial typography, strict HTML escaping (XSS-safe).

import type { CmsCommentRow, CmsPostRow } from "./db/d1.ts";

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
  // Images ![alt](url) before links so [alt](url) is not matched as a link
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string, url: string) => {
    const src = safeUrl(url);
    if (src === "#") return "";
    return `<img src="${src}" alt="${alt}" loading="lazy" />`;
  });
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
      .prose img { display: block; max-width: 100%; height: auto; border-radius: 10px; margin: 18px 0; border: 1px solid var(--line); }
      .changelog-body { white-space: pre-wrap; font-family: inherit; tab-size: 4; line-height: 1.68; color: var(--ink-2); overflow-x: auto; word-break: break-word; margin: 0; }
      .back { display: inline-block; margin-bottom: 18px; color: var(--accent); text-decoration: none; font-weight: 600; font-size: 0.9rem; }
      .series-box { border-left: 4px solid var(--accent); background: var(--accent-soft); border-radius: 0 12px 12px 0; padding: 16px 20px; margin-bottom: 24px; }
      .series-box h3 { margin: 0 0 6px; font-size: 1rem; }
      .series-box p { margin: 0; font-size: 0.9rem; color: var(--ink-2); }
      .stat-pill { background: var(--surface-2); border: 1px solid var(--line); color: var(--muted); padding: 2px 9px; border-radius: 999px; font-size: 0.76rem; font-weight: 600; }
      .comments-wrap { margin-top: 28px; }
      .comment-form { display: flex; flex-direction: column; gap: 10px; margin-bottom: 22px; }
      .comment-form input, .comment-form textarea {
        width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid var(--line-strong);
        background: var(--surface); color: var(--ink); font-family: var(--sans); font-size: 0.92rem;
      }
      .comment-form textarea { min-height: 92px; resize: vertical; }
      .comment-item { border: 1px solid var(--line); background: var(--surface); border-radius: 12px; padding: 14px 16px; margin-top: 12px; }
      .comment-children { margin-left: 22px; padding-left: 14px; border-left: 2px solid var(--line); }
      .comment-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.84rem; margin-bottom: 6px; }
      .comment-body { margin: 0 0 8px; color: var(--ink-2); white-space: pre-wrap; word-break: break-word; font-size: 0.94rem; }
      .reply-btn { background: transparent; border: 0; color: var(--accent); font-weight: 600; font-size: 0.82rem; cursor: pointer; padding: 2px 0; }
      .reply-btn:hover { text-decoration: underline; }
      .reply-box { margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--line); }
      .comment-status { font-size: 0.84rem; color: var(--muted); min-height: 1.2em; }
      .comment-status.err { color: var(--danger); }
      .comment-status.ok { color: var(--accent); }
      .hp-field { position: absolute; left: -9999px; width: 1px; height: 1px; opacity: 0; }
    </style>
  </head>
  <body>
    <div class="ug-ribbon"></div>
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="https://ugadocs.dev/">
          <img src="/opendoc-mark.svg" alt="UgaDocs logo" width="26" height="26" />
          <span>UgaDocs</span>
        </a>
        <nav class="site-nav" aria-label="Primary navigation">
          <a href="https://docs.ugadocs.dev/features" target="_blank" rel="noopener noreferrer">Product</a>
          <a href="https://docs.ugadocs.dev/self-hosting" target="_blank" rel="noopener noreferrer">Technology</a>
          <a href="https://docs.ugadocs.dev/mcp" target="_blank" rel="noopener noreferrer">Developers</a>
          <a href="https://docs.ugadocs.dev/" target="_blank" rel="noopener noreferrer">Documentation</a>
          <a href="https://blog.ugadocs.dev/" class="${activeNav === "blog" ? "active" : ""}">About</a>
        </nav>
        <div class="header-actions">
          <button class="theme-toggle" type="button" data-theme-toggle aria-label="Toggle color theme">☾</button>
          <a class="btn btn-ghost btn-sm" href="https://github.com/Safe-Spaces-AI/ugadocs" target="_blank" rel="noopener noreferrer">GitHub</a>
          <a class="btn btn-primary btn-sm" href="https://ugadocs.dev/editor.html">Open UgaDocs</a>
          <button class="mobile-menu-btn" type="button" data-mobile-menu aria-expanded="false" aria-label="Toggle navigation">☰</button>
        </div>
      </div>
    </header>
    <main>${bodyHtml}</main>
    <footer class="site-footer">
      <div class="container">
        <div class="footer-bottom" style="border-top:0;padding-top:0;">
          <span>&copy; 2026 UgaDocs</span>
          <div><a href="https://docs.ugadocs.dev/features">Features</a> &middot; <a href="https://docs.ugadocs.dev/mcp">MCP Docs</a> &middot; <a href="https://docs.ugadocs.dev/self-hosting">Self-Hosting</a> &middot; <a href="https://blog.ugadocs.dev/">Blog</a> &middot; <a href="https://blog.ugadocs.dev/changelog">Changelog</a> &middot; <a href="https://ugadocs.dev/contact">Contact</a></div>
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

function plural(n: number, singular: string, pluralWord: string): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

export function renderBlogIndexPage(posts: CmsPostRow[], commentCounts: Record<string, number> = {}): string {
  const listHtml =
    posts.length === 0
      ? `<div class="card"><p>No blog posts have been published yet. Check back soon.</p></div>`
      : posts
          .map((p) => {
            const reads = Number(p.read_count ?? 0);
            const comments = commentCounts[p.id] ?? 0;
            return `<article class="card">
              <div class="meta">
                ${p.category ? `<span class="tag">${esc(p.category)}</span>` : ""}
                <span>${esc(fmtDate(p.published_at || p.created_at))}</span>
                <span>By ${esc(p.author_name)}</span>
                <span class="stat-pill">${esc(plural(reads, "read", "reads"))}</span>
                <span class="stat-pill">${esc(plural(comments, "comment", "comments"))}</span>
              </div>
              <h2><a href="/${encodeURIComponent(p.slug)}">${esc(p.title)}</a></h2>
              ${p.summary ? `<p style="margin:0;color:var(--muted);">${esc(p.summary)}</p>` : ""}
            </article>`;
          })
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

function renderCommentTreeHtml(comments: CmsCommentRow[]): string {
  if (comments.length === 0) {
    return `<p id="comments-empty" style="color:var(--muted);font-size:0.92rem;">No comments yet. Start the discussion below.</p>`;
  }
  const byParent = new Map<string | null, CmsCommentRow[]>();
  const knownIds = new Set(comments.map((c) => c.id));
  for (const c of comments) {
    const key = c.parent_id && knownIds.has(c.parent_id) ? c.parent_id : null;
    const list = byParent.get(key) ?? [];
    list.push(c);
    byParent.set(key, list);
  }

  const renderNode = (c: CmsCommentRow, depth: number): string => {
    const children = byParent.get(c.id) ?? [];
    const childHtml =
      children.length > 0
        ? `<div class="${depth < 4 ? "comment-children" : ""}">${children.map((ch) => renderNode(ch, depth + 1)).join("")}</div>`
        : "";
    return `<div class="comment-item" data-comment-id="${esc(c.id)}">
      <div class="comment-head">
        <div>
          <strong>${esc(c.author_name)}</strong>
          ${c.author_user_id ? `<span class="tag" style="margin-left:6px;">Member</span>` : ""}
        </div>
        <span style="color:var(--muted);font-size:0.78rem;">${esc(fmtDate(c.created_at))}</span>
      </div>
      <p class="comment-body">${esc(c.body)}</p>
      <button type="button" class="reply-btn" data-reply-to="${esc(c.id)}" data-reply-author="${esc(c.author_name)}">Reply</button>
      <div class="reply-slot" data-reply-slot="${esc(c.id)}"></div>
      ${childHtml}
    </div>`;
  };

  return (byParent.get(null) ?? []).map((c) => renderNode(c, 0)).join("\n");
}

export function renderBlogPostPage(post: CmsPostRow, comments: CmsCommentRow[] = []): string {
  const reads = Number(post.read_count ?? 0);
  const slugEncoded = encodeURIComponent(post.slug);
  const body = `
    <a class="back" href="https://blog.ugadocs.dev/">&larr; Back to Blog</a>
    <article class="card">
      <div class="meta">
        ${post.category ? `<span class="tag">${esc(post.category)}</span>` : ""}
        <span>${esc(fmtDate(post.published_at || post.created_at))}</span>
        <span>By ${esc(post.author_name)}</span>
        <span class="stat-pill" id="post-read-count">${esc(plural(reads, "read", "reads"))}</span>
        <span class="stat-pill" id="post-comment-count">${esc(plural(comments.length, "comment", "comments"))}</span>
      </div>
      <h1 style="margin-top:10px;">${esc(post.title)}</h1>
      ${post.summary ? `<p class="lede" style="margin-bottom:24px;">${esc(post.summary)}</p>` : ""}
      <div class="prose">${renderMarkdownHtml(post.body_markdown)}</div>
    </article>

    <section class="card comments-wrap" id="comments" aria-labelledby="comments-heading">
      <h2 id="comments-heading" style="margin-top:0;font-size:1.3rem;">Discussion (<span id="comments-total">${comments.length}</span>)</h2>
      <form class="comment-form" id="new-comment-form">
        <input class="hp-field" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" />
        <div>
          <label for="comment-author" style="display:block;font-size:0.84rem;font-weight:600;margin-bottom:4px;">Your Name</label>
          <input id="comment-author" name="authorName" type="text" required minlength="2" maxlength="60" placeholder="e.g. Grace Nambi" />
        </div>
        <div>
          <label for="comment-body" style="display:block;font-size:0.84rem;font-weight:600;margin-bottom:4px;">Comment on this post</label>
          <textarea id="comment-body" name="body" required minlength="2" maxlength="2000" placeholder="Share your thoughts, questions, or feedback..."></textarea>
        </div>
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <button type="submit" class="btn btn-primary btn-sm">Post Comment</button>
          <span class="comment-status" id="comment-form-status"></span>
        </div>
      </form>
      <div id="comments-thread">${renderCommentTreeHtml(comments)}</div>
    </section>

    <script>
      (function () {
        const SLUG = ${JSON.stringify(slugEncoded)};
        const NAME_KEY = "ugadocs_blog_author";
        const authorInput = document.getElementById("comment-author");
        const bodyInput = document.getElementById("comment-body");
        const statusEl = document.getElementById("comment-form-status");
        const threadEl = document.getElementById("comments-thread");
        const totalEl = document.getElementById("comments-total");
        const countPill = document.getElementById("post-comment-count");

        function escHtml(s) {
          return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
        }

        try {
          const savedName = localStorage.getItem(NAME_KEY);
          if (savedName && authorInput && !authorInput.value) authorInput.value = savedName;
        } catch {}

        function bumpCount() {
          const next = (Number(totalEl?.textContent || "0") || 0) + 1;
          if (totalEl) totalEl.textContent = String(next);
          if (countPill) countPill.textContent = next + (next === 1 ? " comment" : " comments");
          const empty = document.getElementById("comments-empty");
          if (empty) empty.remove();
        }

        function buildCommentCard(c) {
          const div = document.createElement("div");
          div.className = "comment-item";
          div.setAttribute("data-comment-id", c.id);
          div.innerHTML =
            '<div class="comment-head"><div><strong>' + escHtml(c.authorName) + '</strong>' +
            (c.isMember ? '<span class="tag" style="margin-left:6px;">Member</span>' : '') +
            '</div><span style="color:var(--muted);font-size:0.78rem;">' + escHtml((c.createdAt || "").slice(0, 10)) + '</span></div>' +
            '<p class="comment-body">' + escHtml(c.body) + '</p>' +
            '<button type="button" class="reply-btn" data-reply-to="' + escHtml(c.id) + '" data-reply-author="' + escHtml(c.authorName) + '">Reply</button>' +
            '<div class="reply-slot" data-reply-slot="' + escHtml(c.id) + '"></div>';
          return div;
        }

        async function submitComment(payload) {
          const headers = { "Content-Type": "application/json" };
          try {
            const tok = localStorage.getItem("ugadocs_token") || localStorage.getItem("opendoc_token");
            if (tok) headers.Authorization = "Bearer " + tok;
          } catch {}
          const res = await fetch("/api/v1/cms/posts/" + SLUG + "/comments", {
            method: "POST",
            headers,
            credentials: "include",
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error?.message || "Could not post comment.");
          try { localStorage.setItem(NAME_KEY, payload.authorName); } catch {}
          return data.comment;
        }

        document.getElementById("new-comment-form")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const authorName = authorInput.value.trim();
          const body = bodyInput.value.trim();
          statusEl.className = "comment-status";
          statusEl.textContent = "Posting...";
          try {
            const c = await submitComment({ authorName, body });
            threadEl.appendChild(buildCommentCard(c));
            bodyInput.value = "";
            bumpCount();
            statusEl.className = "comment-status ok";
            statusEl.textContent = "Comment posted.";
          } catch (err) {
            statusEl.className = "comment-status err";
            statusEl.textContent = err.message;
          }
        });

        threadEl?.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-reply-to]");
          if (!btn) return;
          const parentId = btn.getAttribute("data-reply-to");
          const parentAuthor = btn.getAttribute("data-reply-author") || "comment";
          const slot = threadEl.querySelector('[data-reply-slot="' + CSS.escape(parentId) + '"]');
          if (!slot) return;
          if (slot.querySelector("form")) { slot.innerHTML = ""; return; }
          let saved = "";
          try { saved = localStorage.getItem(NAME_KEY) || authorInput?.value || ""; } catch {}
          slot.innerHTML =
            '<form class="comment-form reply-box">' +
            '<input name="authorName" type="text" required minlength="2" maxlength="60" placeholder="Your name" value="' + escHtml(saved) + '" />' +
            '<textarea name="body" required minlength="2" maxlength="2000" placeholder="Reply to ' + escHtml(parentAuthor) + '..."></textarea>' +
            '<div style="display:flex;gap:8px;align-items:center;">' +
            '<button type="submit" class="btn btn-primary btn-sm">Post Reply</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-cancel-reply>Cancel</button>' +
            '<span class="comment-status"></span>' +
            '</div></form>';
          const form = slot.querySelector("form");
          form.querySelector("[data-cancel-reply]")?.addEventListener("click", () => { slot.innerHTML = ""; });
          form.addEventListener("submit", async (ev) => {
            ev.preventDefault();
            const rStatus = form.querySelector(".comment-status");
            const rAuthor = form.querySelector('[name="authorName"]').value.trim();
            const rBody = form.querySelector('[name="body"]').value.trim();
            rStatus.className = "comment-status";
            rStatus.textContent = "Posting reply...";
            try {
              const c = await submitComment({ authorName: rAuthor, body: rBody, parentId });
              const parentCard = slot.closest(".comment-item");
              let childWrap = parentCard.querySelector(":scope > .comment-children");
              if (!childWrap) {
                childWrap = document.createElement("div");
                childWrap.className = "comment-children";
                parentCard.appendChild(childWrap);
              }
              childWrap.appendChild(buildCommentCard(c));
              slot.innerHTML = "";
              bumpCount();
            } catch (err) {
              rStatus.className = "comment-status err";
              rStatus.textContent = err.message;
            }
          });
        });
      })();
    </script>`;
  return pageShell(
    `${post.title} | Ugadocs Blog`,
    post.summary || post.title,
    "blog",
    body,
  );
}

/**
 * Structure-preserving, XSS-safe changelog body renderer.
 * Preserves exact line breaks, leading indentation (spaces and tabs), and alignment
 * for uploaded .txt release notes and structured changelogs.
 */
export function renderChangelogBodyHtml(body: string): string {
  const normalized = String(body ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return `<div class="changelog-body">${esc(normalized)}</div>`;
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
              <div class="prose">${renderChangelogBodyHtml(e.body_markdown)}</div>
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
