#!/usr/bin/env python3
"""Capture v3 Apple Pro README screenshots (2x Retina) and rasterize SVG diagrams."""
import pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "images"


def clean_toasts(page):
    page.evaluate("() => document.querySelectorAll('.toast').forEach(e => e.remove())")


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
        page = ctx.new_page()
        page.goto("file://" + str(ROOT / "dist" / "Lab2350-standalone.html"))
        page.wait_for_function("window.__lab2350 && window.__lab2350.client && window.__lab2350.client.connected", timeout=10000)
        page.wait_for_timeout(1200)
        page.evaluate("() => localStorage.clear()")

        # 1. Oscilloscope dark (dual channel loopback)
        page.evaluate("""(async () => {
          const L = window.__lab2350;
          L.stopScopeRun(false);
          L.setAppearance('dark');
          L.state.gen.channels[0].frequencyHz = 1000; L.state.gen.channels[0].amplitudeVpp = 3;
          L.state.gen.channels[0].waveform = 0; L.state.gen.channels[0].enabled = true;
          L.state.gen.channels[1].frequencyHz = 1000; L.state.gen.channels[1].amplitudeVpp = 2;
          L.state.gen.channels[1].waveform = 1; L.state.gen.channels[1].enabled = true;
          await L.pushGenAll();
          L.switchView('scope');
          await L.captureScopeOnce();
          L.scopeView.setTimebase(0.0002);
          L.scopeView.horizOffset = 0.12;
          L.scopeView.render();
          document.getElementById('scope-trig-state').textContent = '● AUTO';
          document.getElementById('scope-trig-state').classList.remove('stopped');
        })()""")
        page.wait_for_timeout(150)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "scope-dark.png"))

        # 2. Oscilloscope light
        page.evaluate("window.__lab2350.setAppearance('light')")
        page.wait_for_timeout(250)
        page.screenshot(path=str(OUT / "scope-light.png"))
        page.evaluate("window.__lab2350.setAppearance('dark')")

        # 3. Logic analyzer — UART mixed bus
        page.evaluate("window.__lab2350.switchView('logic')")
        page.wait_for_timeout(350)
        page.click("#decoder-type .seg-btn[data-value='uart']")
        page.wait_for_timeout(650)
        page.evaluate("window.__lab2350.logicView.autofit()")
        page.wait_for_timeout(150)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "logic-uart-dark.png"))

        # 4. Logic analyzer — I²C with packet selection
        page.click("#decoder-type .seg-btn[data-value='i2c']")
        page.wait_for_timeout(250)
        page.evaluate("window.__lab2350.logicView.autofit()")
        page.locator("#decoder-tbody tr[data-idx='1']").click()
        page.wait_for_timeout(150)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "logic-i2c-dark.png"))

        # 5. Logic analyzer — CAN 2.0 self-test pattern
        page.click("#decoder-type .seg-btn[data-value='can']")
        page.wait_for_timeout(700)
        page.evaluate("window.__lab2350.logicView.autofit()")
        page.wait_for_timeout(150)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "logic-can-dark.png"))

        # 6. ESP32 Spectrum analyzer dark
        page.evaluate("""(async () => {
          const L = window.__lab2350;
          L.switchView('spectrum');
          await L.captureSpectrumOnce();
          document.getElementById('spec-state').textContent = '● 扫描中';
          document.getElementById('spec-state').classList.remove('stopped');
        })()""")
        page.wait_for_timeout(600)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "spectrum-dark.png"))

        # 7. Generator with AM modulation on CH1
        page.evaluate("""(async () => {
          const L = window.__lab2350;
          L.switchView('generator');
          L.state.gen.channels[0].waveform = 0; L.state.gen.channels[0].frequencyHz = 2000;
          L.state.gen.channels[0].amplitudeVpp = 3.4; L.state.gen.channels[0].enabled = true;
          L.state.gen.mods[0] = { modType: 1, modFreqHz: 180, modDepthOrDev: 0.85, sweepStartHz: 2000, sweepStopHz: 10000, burstCycles: 8 };
          L.state.gen.channels[1].enabled = false;
          await L.pushGenChannel(0, true);
          L.loadGenChannelToInspector(0);
          document.getElementById('gen-mod-type').value = '1';
          document.getElementById('gen-mod-freq').value = '180';
          document.getElementById('gen-mod-depth').value = '0.85';
          L.state.gen.mods[0].modFreqHz = 180; L.state.gen.mods[0].modDepthOrDev = 0.85;
          L.state.gen.spanSec = 0.01;
          L.genView.spanSec = 0.01;
          document.querySelector('[data-gen-span="0.01"]').click();
          L.genView.render();
        })()""")
        page.wait_for_timeout(350)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "generator-am-dark.png"))

        # 8. Protocol center
        page.evaluate("window.__lab2350.switchView('protocol')")
        page.wait_for_timeout(250)
        page.click("#proto-ping")
        page.fill("#proto-cmd-input", "0x0003")
        page.fill("#proto-payload-input", "78 56 34 12")
        page.click("#proto-send-raw")
        page.wait_for_timeout(350)
        page.evaluate("() => { const c = document.getElementById('proto-console'); c.scrollTop = c.scrollHeight; }")
        clean_toasts(page)
        page.evaluate("() => { document.getElementById('main-area').scrollTop = 0; }")
        page.wait_for_timeout(100)
        page.screenshot(path=str(OUT / "protocol-dark.png"))

        # 9. Command palette
        page.evaluate("window.__lab2350.switchView('scope')")
        page.wait_for_timeout(250)
        page.click("#btn-palette")
        page.wait_for_timeout(250)
        clean_toasts(page)
        page.screenshot(path=str(OUT / "command-palette.png"))

        # 10. Rasterize SVG diagrams
        for name in ["architecture", "protocol-frame"]:
            svg_path = (OUT / f"{name}.svg").resolve()
            dpage = ctx.new_page()
            dpage.goto("file://" + str(svg_path))
            dpage.wait_for_timeout(200)
            dpage.locator("svg").first.screenshot(path=str(OUT / f"{name}.png"), omit_background=False)
            dpage.close()

        browser.close()
        print("Screenshots & diagrams saved to docs/images/")


if __name__ == "__main__":
    main()
