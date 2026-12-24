"""Run after building webapp/pkg using Python Playwright with Chromium installed."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright


class EditorHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    extensions_map = {".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"}

    def log_message(self, format, *args):
        if len(args) > 1 and self.path != "/api/auth/me" and str(args[1]) == "404":
            print("Missing asset", self.path)


class EditorServer(ThreadingHTTPServer):
    request_queue_size = 256


async_draft = """async () => {
    const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('opendoc-drafts');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    try {
        return await new Promise((resolve, reject) => {
            const rows = db.transaction('meta').objectStore('meta').getAll();
            rows.onsuccess = () => resolve(rows.result.some(row => row.shared && row.bytes > 0));
            rows.onerror = () => reject(rows.error);
        });
    } finally { db.close(); }
}"""


def run() -> None:
    root = Path(__file__).resolve().parents[2] / "webapp"
    handler = partial(EditorHandler, directory=str(root))
    with EditorServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(timeout=120000)
        try:
            context = browser.new_context(viewport={"width": 375, "height": 740},
                                          is_mobile=True, has_touch=True)
            page = context.new_page()
            url = f"http://127.0.0.1:{server.server_port}/editor.html?blank=1&mode=edit"
            page.goto(url, wait_until="domcontentloaded", timeout=120000)
            page.locator("[data-ug-starter=blank]").tap(timeout=90000)
            page.wait_for_function("window.__ugadocsEditorApi?.isLoaded()", timeout=90000)
            assert page.evaluate("document.documentElement.scrollWidth") == 375
            page.evaluate("window.dispatchEvent(new Event('ugadocs:room-created'))")
            assert page.evaluate("!sharedDraftConsent.checked && !sharedDraftConsent.closest('.settings-row').hidden")
            page.evaluate("sharedDraftConsent.click()")
            assert page.evaluate("sharedDraftConsent.checked")
            context.set_offline(True)
            page.evaluate("editorTextInput.focus()")
            page.keyboard.type("Offline edit")
            page.set_viewport_size({"width": 375, "height": 420})
            assert page.evaluate("window.__ugadocsEditorApi.getTextContent().includes('Offline edit')")
            page.wait_for_function(async_draft, polling=1000, timeout=60000)
            print("Offline shared draft written", flush=True)
            context.set_offline(False)
            page.close()
            page = context.new_page()
            # Allow the previous tab's 30-second heartbeat lease to expire.
            page.wait_for_timeout(31000)
            page.goto(url, wait_until="domcontentloaded", timeout=120000)
            review = page.get_by_role("button", name="Review copy", exact=False).first
            review.wait_for(timeout=90000)
            page.on("dialog", lambda dialog: dialog.accept())
            with page.expect_download() as download:
                review.click()
            assert download.value.path().read_bytes().startswith(b"PK")
            assert not page.evaluate("sharedDraftConsent.checked")
            print("Recovered a separate DOCX after reopening", flush=True)
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    run()
