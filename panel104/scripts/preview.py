"""Private loopback renderer. Only integer key events reach the native host."""
from http.server import BaseHTTPRequestHandler,HTTPServer
from pathlib import Path
import subprocess,webbrowser,sys
root=Path(__file__).resolve().parents[1]
exe=root/'build/host'
proc=subprocess.Popen([exe if exe.exists() else root/'dist/panel-mac'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
class Viewer(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/':
            data=(root/'preview.html').read_bytes()
            kind='text/html; charset=utf-8'
        elif self.path in ['/key/'+str(i) for i in [-1,0,1,2,3,4,*range(100,130),10,11,12,13,14,15,16,17,20,21]] and self.headers.get('X-Panel')=='104':
            proc.stdin.write((self.path[5:]+'\n').encode());proc.stdin.flush()
            data=proc.stdout.read(172800);kind='application/octet-stream'
        else:return self.send_error(404)
        self.send_response(200);self.send_header('Content-Type',kind)
        self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(data)))
        self.end_headers();self.wfile.write(data)
    def log_message(self,*args):pass
with HTTPServer(('127.0.0.1',0),Viewer) as srv:
    url='http://127.0.0.1:%s/'%srv.server_port;print(url,flush=True)
    if '--quiet' not in sys.argv:webbrowser.open(url)
    try:srv.serve_forever()
    except KeyboardInterrupt:pass
    finally:proc.terminate();proc.wait()
