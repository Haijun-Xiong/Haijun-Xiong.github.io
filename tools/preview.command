#!/usr/bin/env python3
"""Preview the homepage on macOS using the working copy of data/scholar.json."""

import os
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class PreviewHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        # Serve only public site files, never .git or a directory listing.
        path = Path(self.translate_path(self.path)).resolve()
        if path == ROOT:
            path = ROOT / "index.html"
        public = path in (ROOT / "index.html", ROOT / "data/scholar.json")
        if not path.is_file() or not (public or any(
            ROOT / folder in path.parents for folder in ("css", "js", "assets", "pdf")
        )):
            self.send_error(404)
            return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    os.chdir(ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), PreviewHandler) as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"本地主页预览 {url}\n保存修改后刷新浏览器即可。按 Control+C 停止预览。", flush=True)
        webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
