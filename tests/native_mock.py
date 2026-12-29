"""Isolated Chromium + vendor packet adapter + compiled firmware dispatcher. No USB."""
import ctypes,struct,subprocess,tempfile,pathlib,zlib,os
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parents[1]
os.chdir(root)
pack=struct.pack
def frame(cmd,p=b'',flags=3):
    h=pack('<IHBBHIH',0x4c423235,99,1,flags,cmd,len(p),0)+p
    return h+pack('<I',zlib.crc32(h))
def checksum(b):
    return b[:-4]+pack('<I',zlib.crc32(b[:-4]))
def board(name,afe,dac):
    path=f'{tmp}/{name}.so'
    subprocess.run(['cc','-std=c11','-Wall','-Werror','-shared','-fPIC','-Itests/hal','-Ifirmware/include',
        f'-DAFE={afe}',f'-DDAC_BOARD={dac}',f'-DSPOTPEAR_PSRAM_FITTED={1-afe}',
        *(['-DC5_BRIDGE=1','-DLINK_TEST=1'] if name=='link' else []),
        'tests/board.c','firmware/src/lab2350_protocol.c','-lm','-o',path],check=True)
    lib=ctypes.CDLL(path)
    buf=ctypes.create_string_buffer(32768)
    def tx(raw):
        n=lib.exchange(raw,len(raw),buf)
        return buf.raw[:n]
    def tick(ms):
        size=lib.tick(ms,buf)
        return buf.raw[:size]
    if name=='link':tx.inject=lib.inject
    return tx,tick
def test_protocol():
    tx,tick=board('protocol',1,1)
    def req(cmd,p=b'',err=0):
        r=tx(frame(cmd,p))
        assert r==checksum(r) and r[7]==(11 if err else 3) and (not err or r[16]==err),(cmd,r)
        return r[16:-4]
    req(0x101,b'',1)
    req(0x201,pack('<IIB15x',100000,512,255))
    req(0x207,pack('<IHHI',100000,255,512,1))
    assert len(tick(1))==532 and not tick(1)
    assert not tx(frame(0x401,pack('<HII',1,1,0xffffffff)))
    assert len(tick(1))==532 and not tick(1)
    req(0x208)
    req(0x304,pack('<HHHHH',0,256,7,1,9),8)
    req(0x30a,pack('<ff',-2,2))
    req(0x304,pack('<HHHH',0,256,0,256)+pack('<256H',*range(256)))
    gen=lambda w,a:pack('<4B5fI',0,w,0,0,1000,a,0,90,.25,256 if w==7 else 0)
    for w in range(9):req(0x301,gen(w,2))
    for a in (float('nan'),10,-1):req(0x301,gen(0,a),8)
    for fault in ('lease','crc','bad-cmd'):
        req(0x301,gen(0,2));req(0x302,b'\1');assert req(4)[2]
        if fault=='lease':tick(1501)
        elif fault=='crc':assert tx(frame(1)[:-1]+b'\0')[16]==2
        else:req(0x777,b'',3)
        assert not req(4)[2]
    print('PASS compiled dispatcher, credits pause/replenish, 9 waveforms, unsafe parameters, arb order, lease, CRC, unknown command shutdown')
def browser_run(browser,name,afe,dac,old=False):
    tx,tick=board(name,afe,dac)
    log=[];errors=[];fault={}
    def exchange(data):
        data=bytes(data);cmd=int.from_bytes(data[8:10],'little');log.append(cmd)
        if old and cmd in (0x101,0x201):
            p=data[16:-4]
            assert not any(v for j,v in enumerate(p[9:],9) if not(cmd==0x101 and j==17))
        r=bytearray(tx(data))
        if cmd in (0x207,0x401):r.extend(tick(1))
        if old and cmd==1:r[18]=1;r=checksum(r)
        if fault.get('nonce') and cmd==3:r[16]^=1;r=checksum(r)
        return list(r)
    page=browser.new_page(viewport={'width':1440,'height':920},accept_downloads=True)
    page.set_default_timeout(6000)
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('console',lambda msg:errors.append(msg.text) if msg.type=='error' else None)
    page.expose_function('exchange',exchange)
    page.add_init_script((root/'tests/native_adapter.js').read_text().replace('SERIAL','MOCK'))
    page.goto((root/'dist/Lab2350-standalone.html').as_uri()+'#native')
    wait=lambda expr:page.wait_for_function('()=>{const L=window.__lab2350;return L&&('+expr+')}')
    ev=lambda expr:page.evaluate('()=>{const L=window.__lab2350;return '+expr+'}')
    click=lambda id:page.locator('#'+id).click()
    try:
        wait('!L.state.connected')
        click('open-native');wait('L.state.connected')
        assert page.inner_text('#connection-label')=='USB 已连接' and 0x302 not in log
        click('scope-single');wait('L.scopeView.data[0]?.length===2048')
        assert ev('!!L.scopeView.data[1]')==bool(afe)
        if afe:
            assert ev('L.scopeView.data[0][0]<0&&L.scopeView.data[1][0]>0')
            ev('Object.assign(L.state.scope,{triggerMode:1,triggerLevel:0})')
            assert ev('L.captureScopeOnce()')
            assert ev('L.scopeView.data[0][614]===0 && L.scopeView.data[0][613]<0')
            ev('L.state.scope.triggerLevel=50')
            assert not ev('L.captureScopeOnce()')
            ev('Object.assign(L.state.scope,{triggerMode:0,triggerLevel:0})')
        click('scope-run');wait('L.state.scope.running');page.wait_for_timeout(500);click('scope-stop')
        assert log.count(0x106)>=3
        with page.expect_download() as dl:click('scope-export-csv')
        assert len(dl.value.path().read_text().splitlines())==2049
        page.screenshot(path=f'evidence/{name}-scope.png')
        ev("L.switchView('logic')");wait('L.logicView.values.length===2048&&!L.state.logic.inFlight')
        if not old:
            page.fill('#logic-trig-mask','FF');page.fill('#logic-trig-pattern','A5')
            ev("document.querySelector('#logic-trig-mode').value='1'")
            assert ev('L.captureLogicOnce()')
            assert ev('(L.logicView.values[204]&0xFF)===165')
            page.fill('#logic-trig-mask','FFF');page.fill('#logic-trig-pattern','2A5')
            assert ev('L.captureLogicOnce()')
            assert ev('L.logicView.values[204]===0x2A5')
            page.fill('#logic-trig-mask','00');page.fill('#logic-trig-pattern','00')
            ev("document.querySelector('#logic-trig-mode').value='0'")
        click('logic-run');page.wait_for_timeout(720);click('logic-stop')
        assert log.count(0x206)>=3
        with page.expect_download() as dl:click('logic-export-vcd')
        assert '$timescale' in dl.value.path().read_text()
        if not old:
            ev("L.switchView('protocol')")
            click('credit-test');wait("document.querySelector('#credit-test').textContent.includes('通过')")
        if name=='link':
            wait("document.querySelector('#c5-state').textContent.includes('在线')")
            click('c5-scan')
            wait("document.querySelector('#c5-data').textContent.includes('CH6 -53 dBm')")
            for kind in (1,2,3,4):
                tx.inject(kind)
                assert tx(frame(0x701))[16]==0
                tx.inject(0)
                assert tx(frame(0x701))[16]==1
            tick(2800)
            assert tx(frame(0x701))[16]==1
            wait("!document.querySelector('#c5-state').textContent.includes('回显 0 ')")
            page.screenshot(path='evidence/c5-mock.png')
            print('PASS compiled RP + C5 peer + Chromium, delivered echo, CH6 mock, RDY timeout, CRC, seq, session, reconnect')
        ev("L.switchView('generator')")
        if dac:
            page.fill('#dac32','-2');page.fill('#dac224','2')
            click('arb-sine');click('arb-upload');wait('L.state.gen.channels[0].arbLength===256')
            assert 0x302 not in log
            ev("document.querySelector('#gen-output-en').click()")
            wait("document.querySelector('#dac-note').textContent.includes('输出中')")
            assert tx(frame(4))[18]==1
            ev("document.querySelector('#gen-output-en').click()")
            wait("document.querySelector('#dac-note').textContent.includes('已关闭')")
            assert tx(frame(4))[18]==0
            ev("document.querySelector('#gen-output-en').click()")
            wait("document.querySelector('#dac-note').textContent.includes('输出中')")
        else:assert page.is_disabled('#gen-output-en')
        fault['nonce']=True;wait('!L.state.connected')
        assert not tx(frame(4))[18] and not ev('L.scopeView.data[0]')
        fault.clear();click('open-native');wait('L.state.connected')
        click('btn-connect');wait('!L.state.connected')
        click('btn-simulator');wait("L.state.connected&&L.state.transport.kind==='simulator'&&!L.state.logic.inFlight")
        assert not errors,errors
        print('PASS',name,'scope',log.count(262),'logic',log.count(518),'CSV/VCD, output protection, heartbeat, reconnect, simulator')
    except Exception:
        print(name,log[-30:],errors,page.locator('body').inner_text()[-800:]);raise
    finally:page.close()
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    test_protocol()
    browser=pw.chromium.launch()
    browser_run(browser,'legacy',0,0,True)
    browser_run(browser,'safe',0,0)
    browser_run(browser,'v441',1,1)
    browser_run(browser,'link',0,0)
    browser.close()
