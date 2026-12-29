// SPDX-License-Identifier: Apache-2.0
// Ugadocs Public Site Interactions: theme toggle, mobile nav, copy-to-clipboard, tabs.

(function () {
  const STORAGE_KEY = "ugadocs_theme";
  const root = document.documentElement;

  function applyTheme(theme) {
    root.setAttribute("data-theme", theme);
    const btn = document.querySelector("[data-theme-toggle]");
    if (btn) {
      btn.setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
      btn.textContent = theme === "dark" ? "☀" : "☾";
    }
  }

  const saved = (() => {
    try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
  })();
  const initial = saved || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  applyTheme(initial);

  document.addEventListener("DOMContentLoaded", () => {
    applyTheme(root.getAttribute("data-theme") || initial);

    const toggle = document.querySelector("[data-theme-toggle]");
    if (toggle) {
      toggle.addEventListener("click", () => {
        const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
        applyTheme(next);
        try { localStorage.setItem(STORAGE_KEY, next); } catch {}
      });
    }

    const menuBtn = document.querySelector("[data-mobile-menu]");
    const nav = document.querySelector(".site-nav");
    if (menuBtn && nav) {
      const closeMenu = () => {
        nav.classList.remove("open");
        menuBtn.setAttribute("aria-expanded", "false");
      };
      menuBtn.addEventListener("click", () => {
        const open = nav.classList.toggle("open");
        menuBtn.setAttribute("aria-expanded", String(open));
      });
      nav.querySelectorAll("a").forEach((a) => a.addEventListener("click", closeMenu));
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && nav.classList.contains("open")) closeMenu();
      });
    }

    // Copy buttons for code blocks
    document.querySelectorAll("[data-copy-target]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const targetId = btn.getAttribute("data-copy-target");
        const el = targetId ? document.getElementById(targetId) : btn.closest(".code-block")?.querySelector("pre");
        if (!el) return;
        try {
          await navigator.clipboard.writeText(el.textContent || "");
          const orig = btn.textContent;
          btn.textContent = "Copied";
          setTimeout(() => { btn.textContent = orig; }, 1600);
        } catch {
          btn.textContent = "Copy failed";
          setTimeout(() => { btn.textContent = "Copy"; }, 1600);
        }
      });
    });

    // Tab groups
    document.querySelectorAll("[data-tab-group]").forEach((group) => {
      const buttons = group.querySelectorAll("[data-tab]");
      const panels = group.querySelectorAll("[data-tab-panel]");
      buttons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.getAttribute("data-tab");
          buttons.forEach((b) => {
            const active = b === btn;
            b.classList.toggle("active", active);
            b.setAttribute("aria-selected", String(active));
          });
          panels.forEach((p) => {
            p.hidden = p.getAttribute("data-tab-panel") !== id;
          });
        });
      });
    });

    // Floating side Back-to-Top and Go-to-Bottom controls
    const rail = document.createElement("div");
    rail.className = "scroll-rail";
    rail.setAttribute("aria-label", "Page scroll navigation");

    const topBtn = document.createElement("button");
    topBtn.type = "button";
    topBtn.className = "scroll-fab";
    topBtn.title = "Back to top";
    topBtn.setAttribute("aria-label", "Back to top");
    topBtn.textContent = "↑";
    topBtn.hidden = true;
    topBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

    const bottomBtn = document.createElement("button");
    bottomBtn.type = "button";
    bottomBtn.className = "scroll-fab";
    bottomBtn.title = "Go to bottom";
    bottomBtn.setAttribute("aria-label", "Go to bottom");
    bottomBtn.textContent = "↓";
    bottomBtn.hidden = true;
    bottomBtn.addEventListener("click", () =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" }),
    );

    rail.appendChild(topBtn);
    rail.appendChild(bottomBtn);
    document.body.appendChild(rail);

    function syncScrollButtons() {
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (maxScroll < 260) {
        topBtn.hidden = true;
        bottomBtn.hidden = true;
        return;
      }
      topBtn.hidden = y < 260;
      bottomBtn.hidden = y >= maxScroll - 220;
    }
    window.addEventListener("scroll", syncScrollButtons, { passive: true });
    window.addEventListener("resize", syncScrollButtons, { passive: true });
    syncScrollButtons();

    // Privacy-safe first-party page view metric (zero cookies, zero PII, zero third-party trackers)
    try {
      const payload = JSON.stringify({ event: "page_view", path: window.location.pathname || "/" });
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/v1/metrics/event", new Blob([payload], { type: "application/json" }));
      } else {
        fetch("/api/v1/metrics/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload, keepalive: true }).catch(() => {});
      }
    } catch {}
  });
})();
