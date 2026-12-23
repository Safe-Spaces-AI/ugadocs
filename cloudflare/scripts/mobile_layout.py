"""Run with Python Playwright and Chromium from the repository root."""
from pathlib import Path
from playwright.sync_api import sync_playwright


def serve(route):
    name = route.request.url.split("/")[-1].split("?")[0]
    path = Path("webapp" if name == "workspace.html" else "cloudflare/public") / name
    if path.is_file() and path.suffix in {".css", ".html", ".js"}:
        route.fulfill(path=path)
    else:
        route.abort()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page()
    page.route("**/*", serve)
    network = page.context.new_cdp_session(page)
    network.send("Network.enable")
    network.send("Network.emulateNetworkConditions", dict(
        offline=False, latency=300, downloadThroughput=100000, uploadThroughput=40000))
    failures = []
    for name in "landing features solutions self-hosting studio reader ecosystem workspace contact demo mcp-docs".split():
        page.goto(f"https://site.test/{name}.html")
        for width in (320, 375, 430, 768, 1024, 1440):
            page.set_viewport_size({"width": width, "height": 720})
            actual = page.evaluate("document.documentElement.scrollWidth")
            if actual > width:
                failures.append((name, width, actual))
        print(name, failures[-1:], flush=True)
    browser.close()
    assert not failures, failures
