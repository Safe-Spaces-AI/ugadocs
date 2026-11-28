from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import datetime

LOG = ".qa/s3.log"

def log(line):
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def _log(self, method):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        log(f"{datetime.datetime.now().isoformat()} {method} {self.path} len={len(body)} "
            f"host={self.headers.get('Host')} auth={self.headers.get('Authorization')}")
        # Reject writes to make any silent failure visible to the caller.
        if method in ("PUT", "POST"):
            self.send_response(500)
            self.send_header("Content-Length", "0")
            self.end_headers()
        else:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
    def do_PUT(self): self._log("PUT")
    def do_POST(self): self._log("POST")
    def do_GET(self): self._log("GET")
    def do_HEAD(self): self._log("HEAD")
    def log_message(self, *args):
        pass

log(f"LISTEN {datetime.datetime.now().isoformat()}")
ThreadingHTTPServer(("127.0.0.1", 9000), H).serve_forever()
