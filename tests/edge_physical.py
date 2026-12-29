"""Interactive real Edge test. Select the exact previously verified safe board manually."""
import pathlib,sys,http.server,threading,functools,json
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parents[1]
out=root/'evidence/physical'
out.mkdir(parents=True,exist_ok=True)
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(root/'dist/Lab2350')))
threading.Thread(target=server.serve_forever,daemon=True).start()
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=False)
    page=browser.new_page(viewport={'width':1360,'height':860},accept_downloads=True)
    page.set_default_timeout(8000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto('http://127.0.0.1:%s/#native'%server.server_port)
    page.wait_for_function('window.__lab2350 !== undefined')
    click=lambda x:page.locator('#'+x).click()
    wait=lambda expr,t=8000:page.wait_for_function('()=>{const L=window.__lab2350;return '+expr+'}',timeout=t)
    ev=lambda expr:page.evaluate('()=>{const L=window.__lab2350;return '+expr+'}')
    def blocks(cmd):
        return ev(f'L.client.log.filter(x=>x.dir==="TX"&&x.cmd==={cmd}).length')
    try:
        print('Edge real WebUSB, waiting for manual selection',page.url)
        click('open-native')
        wait('L.state.connected',900000)
        info=ev('L.client.info')
        print('device',info,ev('L.state.transport.device instanceof USBDevice'))
        assert info['serial']=='0AE6E07B7E8E8256' and info['firmwareVersion']==258 and not info['dacBits']
        assert ev('L.state.transport.device instanceof USBDevice')
        assert page.inner_text('#connection-label')=='USB 已连接' and page.is_disabled('#gen-output-en')
        click('scope-single');wait('L.scopeView.data[0]?.length===2048')
        click('scope-run');page.wait_for_timeout(2400);click('scope-stop')
        page.wait_for_timeout(300)
        n=blocks(262)
        print('scope blocks',n,ev('[Math.min(...L.scopeView.data[0]),Math.max(...L.scopeView.data[0])]'))
        assert n>3
        page.screenshot(path=out/'edge-scope.png')
        with page.expect_download() as dl:click('scope-export-csv')
        dl.value.save_as(out/'edge-scope.csv')
        assert n==blocks(262)
        ev('L.switchView("logic")');wait('L.logicView.values.length===2048')
        click('logic-run');page.wait_for_timeout(2400);click('logic-stop')
        page.wait_for_timeout(300);n=blocks(518)
        print('logic blocks',n,ev('[Math.min(...L.logicView.values),Math.max(...L.logicView.values)]'))
        assert n>3
        page.screenshot(path=out/'edge-logic.png')
        with page.expect_download() as dl:click('logic-export-csv')
        dl.value.save_as(out/'edge-logic.csv')
        assert n==blocks(518)
        for label in ['logic','scope']:assert len((out/f'edge-{label}.csv').read_text().splitlines())==2049
        ev('L.switchView("protocol")');click('credit-test')
        wait("document.querySelector('#credit-test').textContent.includes('通过')")
        click('proto-ping');page.wait_for_timeout(600)
        page.screenshot(path=out/'edge-protocol.png')
        (out/'edge-log.json').write_text(json.dumps(ev('L.client.log'),ensure_ascii=False,indent=2))
        click('btn-connect');wait('!L.state.connected')
        assert not errors,errors
        print('PASS Edge WebUSB manual authorization, safe firmware, ADC, PIO, stop, CSV, credits and disconnect')
    except Exception:
        page.screenshot(path=out/'edge-failure.png')
        print(errors,page.inner_text('#connection-label'))
        raise
    finally:
        browser.close()
server.shutdown()
