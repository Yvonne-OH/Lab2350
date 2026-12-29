"""Playwright UI against physical USB via a test-only PyUSB adapter, no browser pairing."""
import sys, pathlib, struct
from playwright.sync_api import sync_playwright
from native_usb import open_device, usb
root=pathlib.Path(__file__).resolve().parents[1]
folder=pathlib.Path(sys.argv[2])
dev=open_device(sys.argv[1])
def exchange(data):
    cmd=struct.unpack_from('<H',bytes(data),8)[0]
    assert cmd in (1,3,4,7,257,258,260,262,513,514,516,518,519,520,771,1025,1026)
    dev.write(1,bytes(data))
    buf=bytearray()
    for _ in range(165):
        buf.extend(dev.read(129,64,timeout=1500))
        offset=0
        while len(buf)-offset>=20:
            n=struct.unpack_from('<I',buf,offset+10)[0]+20
            if len(buf)-offset<n: break
            if struct.unpack_from('<H',buf,offset+8)[0]==(0x9001 if cmd in (519,1025) else cmd|0x8000): return list(buf)
            offset+=n
    raise AssertionError("missing reply")
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch()
        page=browser.new_page(viewport={'width':1360,'height':900})
        page.set_default_timeout(5000)
        page.on("pageerror",lambda e:print("ERROR",e))
        page.expose_function('exchange',exchange)
        page.add_init_script((root/'tests/native_adapter.js').read_text().replace('SERIAL',dev.serial_number))
        page.goto((root/'dist/Lab2350-standalone.html').as_uri()+'#native')
        page.wait_for_function('window.__lab2350 !== undefined')
        assert not page.evaluate('window.__lab2350.state.connected')
        click=lambda x:page.locator('#'+x).click()
        wait=lambda expr:page.wait_for_function('()=>{const L=window.__lab2350;return L&&('+expr+')}')
        click('open-native');wait('L.state.connected')
        print(page.inner_text('#device-meta'),page.inner_text('#hardware-info'))
        assert page.is_disabled('#gen-output-en')
        assert page.evaluate('window.__lab2350.client.info.firmwareVersion')==258
        click('scope-single');wait('L.scopeView.data[0]?.length===2048')
        print('ADC volts',page.evaluate('window.__lab2350.scopeView.data[0].slice(0,6).join(",")'))
        click('scope-run');page.wait_for_timeout(1700);click('scope-stop')
        page.screenshot(path=folder/'scope.png')
        page.evaluate('window.__lab2350.switchView("logic")')
        wait('L.logicView.values.length===2048')
        click('logic-run');page.wait_for_timeout(1700);click('logic-stop')
        with page.expect_download() as download:click('logic-export-csv')
        assert len(download.value.path().read_text().splitlines())==2049
        page.screenshot(path=folder/'logic.png')
        for cmd in (262,518):
            n=page.evaluate('cmd=>window.__lab2350.client.log.filter(x=>x.dir==="TX"&&x.cmd===cmd).length',cmd)
            assert n>=3
            print('blocks',cmd,n)
        page.evaluate('window.__lab2350.switchView("protocol")')
        click('credit-test');wait("document.querySelector('#credit-test').textContent.includes('通过')")
        page.screenshot(path=folder/'protocol.png')
        click('btn-connect');wait('!L.state.connected')
        click('open-native');wait('L.state.connected')
        click('open-native');wait('!L.state.connected')
        print('PASS physical USB via test adapter, UI capture, stop, CSV, credit, reconnect and close')
        browser.close()
finally: usb.util.dispose_resources(dev)
