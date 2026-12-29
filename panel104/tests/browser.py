from playwright.sync_api import sync_playwright
import subprocess,pathlib,sys
root=pathlib.Path(__file__).resolve().parents[1]
srv=subprocess.Popen([sys.executable,'scripts/preview.py','--quiet'],cwd=root,stdout=subprocess.PIPE,text=True)
try:
    url=srv.stdout.readline().strip()
    with sync_playwright() as pw:
        b=pw.chromium.launch();p=b.new_page(viewport={'width':970,'height':730})
        errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
        for page in [(root/'preview.html').as_uri(),url]:
            p.goto(page);p.evaluate("key(0)")
            def frame():
                p.evaluate('chain')
                return p.locator("canvas").screenshot()
            f=frame();p.keyboard.press('ArrowRight');assert frame()!=f
            p.keyboard.press('ArrowLeft');assert frame()==f
        p.screenshot(path=str(root/'evidence/preview.png'))
        p.keyboard.press('Enter');assert frame()!=f
        p.keyboard.press('Escape');assert frame()==f
        p.select_option('#state','11');assert frame()!=f
        p.select_option('#state','10');assert frame()==f
        p.select_option('#lang','en');en_frame=frame();assert en_frame!=f
        p.select_option('#lang','zh-CN');assert frame()==f
        p.get_by_text('←',exact=True).click();active=frame()
        p.select_option('#state','11');offline=frame()
        p.select_option('#state','17');idle=frame()
        assert len({active,offline,idle})==3
        p.select_option('#state','10');assert frame()==active
        p.get_by_text('→',exact=True).click()
        p.locator('button',has_text='开机').click()
        p.wait_for_timeout(360);assert frame()!=f
        p.wait_for_timeout(2600);assert frame()==f
        p.get_by_text('→',exact=True).click();vm1=frame();p.locator('#ok').click();assert frame()!=vm1;p.locator('#ok').click()
        p.get_by_text('→',exact=True).click();p.get_by_text('→',exact=True).click()
        locked=frame();p.locator('#hold').click();assert frame()!=locked
        p.locator('#back').click();assert frame()==locked
        p.set_viewport_size({'width':375,'height':850})
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert not errors,errors
        print('PASS file gallery and local LVGL server, page, focus, return, disconnect, timer replay, long press, mobile width')
        b.close()
finally:srv.terminate();srv.wait()
