#!/bin/zsh
set -eu
cd "$(dirname "$0")/../dist/Lab2350"
exec /usr/bin/python3 -c '
import http.server,subprocess
with http.server.ThreadingHTTPServer(("127.0.0.1",0), http.server.SimpleHTTPRequestHandler) as server:
    url="http://127.0.0.1:%d/#native"%server.server_port
    print(url,flush=True)
    subprocess.run(["open","-a","Microsoft Edge",url])
    server.serve_forever()
'
