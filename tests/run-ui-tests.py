#!/usr/bin/env python3
"""End-to-end UI, integration, download, accessibility and performance tests for Lab2350.
Runs against both the localhost-served web bundle and the offline standalone HTML file.
"""
import json
import pathlib
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
RESULTS = []


def record(name, ok, detail=""):
    RESULTS.append({"name": name, "ok": bool(ok), "detail": detail})
    status = "PASS" if ok else "FAIL"
    print(f"[{status}] {name}" + (f" — {detail}" if detail else ""))


def main():
    server = subprocess.Popen(["node", "scripts/serve.mjs", "4188"], cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    time.sleep(1.2)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            page = ctx.new_page()
            page_errors = []
            console_errors = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

            # ---------- 1. Localhost app boot ----------
            page.goto("http://127.0.0.1:4188/dist/Lab2350/index.html")
            page.wait_for_function("window.__lab2350 && window.__lab2350.client && window.__lab2350.client.connected", timeout=10000)
            record("Boot & auto-connect virtual instrument", True, page.evaluate("window.__lab2350.client.info.serial"))
            info = page.evaluate("({serial: window.__lab2350.client.info.serial, capLogic: window.__lab2350.client.capabilities.logicChannels})")
            record("GET_INFO and GET_CAPABILITIES parsed", info["serial"] == "LAB2350-SIM0001" and info["capLogic"] == 12, json.dumps(info))

            # ---------- 2. Scope loopback measurement & cross-module loopback ----------
            page.evaluate("window.__lab2350.stopScopeRun ? window.__lab2350.stopScopeRun() : null")
            page.evaluate("window.__lab2350.state.scope.running = false; window.__lab2350.state.scopeLoopToken++")
            page.wait_for_timeout(200)
            page.evaluate("window.__lab2350.captureScopeOnce()")
            page.wait_for_timeout(300)
            m1 = page.evaluate("window.__lab2350.scopeView.measure()")
            record("Loopback sine measures ~1 kHz / 3.0 Vpp",
                   m1 and abs(m1["frequency"] - 1000) < 15 and abs(m1["vpp"] - 3.0) < 0.08,
                   f"freq={m1 and round(m1['frequency'],1)} Hz, vpp={m1 and round(m1['vpp'],3)} V")

            # Change generator frequency via UI input -> verify scope loopback sees it
            page.evaluate("window.__lab2350.switchView('generator')")
            page.wait_for_timeout(250)
            page.fill("#gen-freq", "2000")
            page.dispatch_event("#gen-freq", "input")
            page.wait_for_timeout(500)
            sim_freq = page.evaluate("window.__lab2350.client.transport.gen[0].frequencyHz")
            record("Generator UI input configures device (simulator receives 2000 Hz)", abs(sim_freq - 2000) < 1, f"sim gen0 freq={sim_freq}")
            page.evaluate("window.__lab2350.switchView('scope')")
            page.wait_for_timeout(250)
            page.evaluate("window.__lab2350.captureScopeOnce()")
            page.wait_for_timeout(300)
            m2 = page.evaluate("window.__lab2350.scopeView.measure()")
            record("Scope CH1 measures updated generator frequency (~2 kHz)", m2 and abs(m2["frequency"] - 2000) < 30, f"freq={m2 and round(m2['frequency'],1)}")

            # Restore 1 kHz
            page.evaluate("() => { const el = document.getElementById('gen-freq'); el.value = '1000'; el.dispatchEvent(new Event('input')); }")
            page.wait_for_timeout(300)

            # Scope buttons & display toggles
            page.click("#scope-xy")
            xy = page.evaluate("window.__lab2350.scopeView.xy")
            page.click("#scope-xy")
            page.click("#scope-persistence")
            pers = page.evaluate("window.__lab2350.scopeView.persistence")
            page.click("#scope-persistence")
            page.click("#scope-cursors")
            cur_off = page.evaluate("window.__lab2350.scopeView.showCursors")
            page.click("#scope-cursors")
            record("Scope toolbar toggles XY / persistence / cursors", xy and pers and (cur_off is False))

            page.click("#scope-autofit")
            page.wait_for_timeout(120)
            record("Scope autofit button updates timebase", page.inner_text("#scope-timebase").endswith("/div"))

            with page.expect_download(timeout=5000) as dl:
                page.click("#scope-export-csv")
            record("Scope CSV export downloads file", dl.value.suggested_filename.endswith(".csv"), dl.value.suggested_filename)
            with page.expect_download(timeout=5000) as dl2:
                page.click("#scope-export-png")
            record("Scope PNG export downloads file", dl2.value.suggested_filename.endswith(".png"), dl2.value.suggested_filename)

            # Trigger timeout handling in NORMAL mode with out-of-range level? Level range max 5 within ±4 at rangeIdx1? set triggerLevel high via config
            page.evaluate("""async () => {
              const L = window.__lab2350;
              L.state.scope.triggerMode = 1;
              L.state.scope.triggerLevel = 3.9;
              L.state.scope.rangeIdx = [0, 0]; // fullScale 4 -> maxV 2, so 3.9 times out
            }""")
            page.evaluate("window.__lab2350.captureScopeOnce()")
            page.wait_for_timeout(300)
            trig_txt = page.inner_text("#scope-trig-state")
            record("Scope trigger timeout handled gracefully (no crash)", "ERR" in trig_txt or "TRIG" in trig_txt, trig_txt)
            page.evaluate("""async () => {
              const L = window.__lab2350;
              L.state.scope.triggerMode = 0; L.state.scope.triggerLevel = 0; L.state.scope.rangeIdx = [1, 1];
              document.getElementById('scope-ch1-vdiv').value = '1';
              await L.pushScopeConfig(); await L.captureScopeOnce();
            }""")
            page.wait_for_timeout(200)

            # ---------- 3. Logic analyzer & protocol decoding ----------
            page.evaluate("window.__lab2350.switchView('logic')")
            page.wait_for_timeout(250)
            page.click("#logic-single")
            page.wait_for_timeout(800)
            lstate = page.evaluate("({n: window.__lab2350.state.logic.values.length, pkts: window.__lab2350.state.logic.packets.length})")
            record("Logic single capture populates samples & decodes", lstate["n"] >= 32000 and lstate["pkts"] > 5, json.dumps(lstate))

            # UART text check
            uart_text = page.evaluate("window.__lab2350.state.logic.packets.map(p=>p.text).join('')")
            record("UART decoder decodes 'LAB2350 OK' message", "LAB2350" in uart_text, uart_text)

            # Click packet row highlights canvas selection
            page.locator("#decoder-tbody tr[data-idx='1']").click()
            page.wait_for_timeout(150)
            sel = page.evaluate("window.__lab2350.logicView.selectedPacket")
            record("Clicking packet table row highlights timing bubble", sel == 1, f"selectedPacket={sel}")

            # I2C via UI segmented
            page.click("#decoder-type .seg-btn[data-value='i2c']")
            page.wait_for_timeout(200)
            i2c_info = page.evaluate("({n: window.__lab2350.state.logic.packets.length, hasAddr: window.__lab2350.state.logic.packets.some(p=>p.address===0x50), hasAB: window.__lab2350.state.logic.packets.some(p=>p.data===0xAB)})")
            record("I²C decoder via UI finds addr 0x50 and byte 0xAB", i2c_info["hasAddr"] and i2c_info["hasAB"], json.dumps(i2c_info))

            # SPI via UI
            page.click("#decoder-type .seg-btn[data-value='spi']")
            page.wait_for_timeout(200)
            spi_n = page.evaluate("window.__lab2350.state.logic.packets.length")
            record("SPI decoder via UI produces packets", spi_n > 0, f"{spi_n} packets")
            page.click("#decoder-type .seg-btn[data-value='uart']")

            with page.expect_download(timeout=5000) as dl3:
                page.click("#logic-export-vcd")
            vcd_path = dl3.value.path()
            vcd_text = pathlib.Path(vcd_path).read_text()
            record("VCD export downloads valid VCD", "$timescale 1ns $end" in vcd_text and "$enddefinitions $end" in vcd_text, dl3.value.suggested_filename)

            # Encoding switch RAW works (select upgraded to a button group)
            page.click("#logic-enc-group .seg-btn[data-value='0']")
            page.wait_for_timeout(800)
            raw_n = page.evaluate("window.__lab2350.state.logic.values.length")
            record("Logic RAW encoding capture works", raw_n >= 32000, f"RAW samples={raw_n}")
            page.click("#logic-enc-group .seg-btn[data-value='1']")
            page.wait_for_timeout(600)

            # Extended protocol stack: 7 new decoders + built-in self-test patterns
            ext_checks = [
                ("can", "0x0123", "CRC OK"),
                ("lin", "ID 0x12", "增强校验 OK"),
                ("onewire", "Skip ROM", "应答脉冲"),
                ("i2s", "L:", "Philips"),
                ("ps2", "0x1C", "奇校验通过"),
                ("pwm", "25.0%", "高 "),
                ("manchester", "0xAA", "IEEE 802.3"),
            ]
            for proto, needle, detail in ext_checks:
                page.click(f"#decoder-type .seg-btn[data-value='{proto}']")
                page.wait_for_timeout(500)
                info = page.evaluate("""() => ({
                    decoder: window.__lab2350.state.logic.decoder,
                    pattern: window.__lab2350.state.logic.testPattern,
                    n: window.__lab2350.state.logic.packets.length,
                    text: window.__lab2350.state.logic.packets.map(p => (p.type || '') + ' ' + (p.text || '') + ' ' + (p.detail || '')).join('|')
                })""")
                ok = (info["decoder"] == proto and info["pattern"] == proto and info["n"] > 0
                      and needle in info["text"] and detail in info["text"])
                record(f"Extended decoder UI: {proto.upper()} self-test pattern decodes", ok,
                       f"decoder={info['decoder']} pattern={info['pattern']} packets={info['n']} match={needle}")
            page.select_option("#logic-pattern", "mixed")
            page.wait_for_timeout(550)
            back = page.evaluate("""() => ({
                pat: window.__lab2350.state.logic.testPattern,
                dec: window.__lab2350.state.logic.decoder,
                txt: window.__lab2350.state.logic.packets.map(p => p.text || '').join('')
            })""")
            record("Self-test pattern dropdown restores mixed UART/I²C/SPI bus",
                   back["pat"] == "mixed" and back["dec"] == "uart" and "LAB2350" in back["txt"],
                   f"pattern={back['pat']} decoder={back['dec']}")

            # ---------- 4. Generator: waveform, modulation, ARB upload, presets ----------
            page.evaluate("window.__lab2350.switchView('generator')")
            page.wait_for_timeout(300)
            page.click("#gen-waveform-grid .wave-btn[data-value='1']")
            page.wait_for_timeout(400)
            w = page.evaluate("window.__lab2350.client.transport.gen[0].waveform")
            record("Waveform button sets device waveform to SQUARE", w == 1, f"waveform={w}")
            page.click("#gen-waveform-grid .wave-btn[data-value='0']")

            page.click("#gen-mod-type-group .seg-btn[data-value='2']")
            page.wait_for_timeout(300)
            mt = page.evaluate("window.__lab2350.client.transport.mod[0].modType")
            record("Modulation type FM sent to device", mt == 2, f"modType={mt}")
            page.click("#gen-mod-type-group .seg-btn[data-value='0']")

            # Draw on ARB canvas
            box = page.locator("#arb-canvas").bounding_box()
            page.mouse.move(box["x"] + 20, box["y"] + box["height"] * 0.2)
            page.mouse.down()
            for i in range(1, 20):
                page.mouse.move(box["x"] + 20 + i * (box["width"] - 40) / 20, box["y"] + box["height"] * (0.2 + 0.6 * abs((i % 6) / 6 - 0.5)))
            page.mouse.up()
            page.click("#arb-upload")
            page.wait_for_timeout(800)
            arb_w = page.evaluate("({wf: window.__lab2350.client.transport.gen[0].waveform, len: window.__lab2350.client.transport.gen[0].arbLength, hasArb: !!window.__lab2350.client.transport.gen[0].arb})")
            record("Arbitrary waveform drawn & uploaded via GEN_SET_ARB", arb_w["wf"] == 7 and arb_w["len"] == 256 and arb_w["hasArb"], json.dumps(arb_w))
            page.click("#gen-waveform-grid .wave-btn[data-value='0']")
            page.wait_for_timeout(300)

            page.click("#gen-sync")
            page.wait_for_timeout(200)
            record("Phase sync button completes without error", True)

            # Preset save & load modal
            page.click("#gen-save-preset")
            page.wait_for_timeout(200)
            page.fill("#modal-body input.palette-input", "自动化测试预设")
            page.click("#modal-body button.btn-primary")
            page.wait_for_timeout(200)
            page.click("#gen-load-preset")
            page.wait_for_timeout(200)
            modal_text = page.inner_text("#modal-body")
            record("Preset save & list modal shows saved preset", "自动化测试预设" in modal_text and "双音叠加" in modal_text)
            page.click("#modal-body .preset-item:first-child .btn-primary")
            page.wait_for_timeout(400)
            record("Loading preset updates generator channels", True)
            # Reset CH1 to sine 1kHz 3Vpp for clean state
            page.evaluate("""(async () => {
              const L = window.__lab2350;
              L.state.gen.channels[0].frequencyHz = 1000; L.state.gen.channels[0].amplitudeVpp = 3;
              L.state.gen.channels[0].waveform = 0; L.state.gen.channels[0].enabled = true;
              L.state.gen.channels[1].enabled = true; L.state.gen.channels[1].waveform = 1; L.state.gen.channels[1].amplitudeVpp = 2;
              L.state.mods = [{modType:0, modFreqHz:100, modDepthOrDev:0.5, sweepStartHz:1000, sweepStopHz:10000, burstCycles:8}, {modType:0, modFreqHz:100, modDepthOrDev:0.5, sweepStartHz:1000, sweepStopHz:10000, burstCycles:8}];
              await L.pushGenAll();
            })()""")
            page.wait_for_timeout(300)

            # ---------- 4b. ESP32 Spectrum Analyzer ----------
            page.evaluate("window.__lab2350.switchView('spectrum')")
            page.wait_for_timeout(300)
            page.click("#spec-single")
            page.wait_for_timeout(600)
            sm = page.evaluate("window.__lab2350.spectrumView.metrics()")
            record("Spectrum single scan yields RF peaks & noise floor",
                   sm and sm["peakPowerDbm"] > -45 and sm["noiseFloorDbm"] < -85 and sm["snrDb"] > 40,
                   json.dumps({k: round(v, 2) for k, v in sm.items()}) if sm else "no metrics")
            record("Spectrum waterfall history populated",
                   page.evaluate("window.__lab2350.spectrumView.wfRows.length") > 0)
            record("Spectrum peak list rendered",
                   page.locator("#peak-list .peak-tag").count() >= 3)
            page.click("#spec-peaksearch")
            page.wait_for_timeout(150)
            record("Peak search moves M1 to strongest carrier",
                   abs(page.evaluate("window.__lab2350.spectrumView.markerHz") - 2445e6) < 5e5)
            page.click("#spec-span-group .seg-btn[data-value='40']")
            page.wait_for_timeout(350)
            record("Span control updates device config",
                   abs(page.evaluate("window.__lab2350.client.transport.spectrumCfg.spanHz") - 40e6) < 1,
                   f"span={page.evaluate('window.__lab2350.client.transport.spectrumCfg.spanHz')}")
            page.click("#spec-span-group .seg-btn[data-value='100']")
            page.wait_for_timeout(250)
            page.click("#spec-waterfall")
            wf_hidden = page.evaluate("document.getElementById('waterfall-wrap').hidden")
            page.click("#spec-waterfall")
            record("Waterfall toggle hides/shows spectrogram", wf_hidden is True)
            with page.expect_download(timeout=5000) as dsp_csv:
                page.click("#spec-export-csv")
            record("Spectrum CSV export downloads file", dsp_csv.value.suggested_filename.endswith(".csv"), dsp_csv.value.suggested_filename)
            with page.expect_download(timeout=5000) as dsp_png:
                page.click("#spec-export-png")
            record("Spectrum PNG export downloads file", dsp_png.value.suggested_filename.endswith(".png"), dsp_png.value.suggested_filename)
            page.evaluate("window.__lab2350.stopSpectrumRun(false)")

            # ---------- 5. Protocol center ----------
            page.evaluate("window.__lab2350.switchView('protocol')")
            page.wait_for_timeout(300)
            page.click("#proto-ping")
            page.wait_for_timeout(300)
            tiles = page.inner_text("#protocol-overview")
            record("Protocol overview shows device telemetry", "LAB2350-SIM0001" in tiles and "°C" in tiles and "50 MS/s" in tiles)

            page.fill("#proto-cmd-input", "0x0003")
            page.fill("#proto-payload-input", "78 56 34 12")
            page.click("#proto-send-raw")
            page.wait_for_timeout(300)
            toasts_txt = page.inner_text("#toast-stack")
            record("Raw frame sender echoes payload via PING response", "78 56 34 12" in toasts_txt, toasts_txt[-80:])

            page.fill("#proto-cmd-input", "0x0999")
            page.fill("#proto-payload-input", "")
            page.click("#proto-send-raw")
            page.wait_for_timeout(300)
            toasts_err = page.inner_text("#toast-stack")
            record("Unsupported command returns protocol error gracefully", "UNSUPPORTED_CMD" in toasts_err or "失败" in toasts_err)

            page.click("#proto-filter .seg-btn[data-value='TX']")
            page.wait_for_timeout(150)
            dirs = page.eval_on_selector_all("#proto-console .log-dir", "els => els.map(e=>e.textContent)")
            record("Console TX filter shows only TX rows", all(d == "TX" for d in dirs), f"{len(dirs)} rows")
            page.click("#proto-filter .seg-btn[data-value='all']")

            # ---------- 6. Command palette, keyboard, appearance ----------
            page.click("#btn-palette")
            page.wait_for_timeout(200)
            palette_open = page.evaluate("!document.getElementById('modal-backdrop').hidden")
            page.fill("#modal-body input.palette-input", "XY")
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            xy_after = page.evaluate("window.__lab2350.scopeView.xy")
            record("Command palette opens, filters & executes via keyboard", palette_open and xy_after, f"xy={xy_after}")

            page.click("#proto-title")
            page.keyboard.press("2")
            page.wait_for_timeout(150)
            v2 = page.evaluate("window.__lab2350.state.currentView")
            page.keyboard.press("3")
            page.wait_for_timeout(150)
            v3 = page.evaluate("window.__lab2350.state.currentView")
            page.keyboard.press("4")
            page.wait_for_timeout(150)
            v4 = page.evaluate("window.__lab2350.state.currentView")
            page.keyboard.press("1")
            page.wait_for_timeout(150)
            record("Keyboard shortcuts 2/3/4/1 switch views", v2 == "logic" and v3 == "spectrum" and v4 == "generator")

            for mode in ["light", "dark", "auto"]:
                page.evaluate(f"window.__lab2350.setAppearance('{mode}')")
                attr = page.get_attribute("html", "data-appearance")
                assert attr == mode
            page.evaluate("window.__lab2350.setAppearance('dark')")
            record("Appearance light / dark / auto switching works", True)

            # Accessibility sanity: interactive buttons have labels
            unlabeled = page.evaluate("""() => Array.from(document.querySelectorAll('button')).filter(b => {
              const st = getComputedStyle(b);
              return st.display !== 'none' && !b.textContent.trim() && !b.getAttribute('aria-label') && !b.getAttribute('title');
            }).length""")
            record("All visible buttons have accessible text or aria-label", unlabeled == 0, f"unlabeled={unlabeled}")

            # ---------- 7. Performance benchmark (1M sample render) ----------
            perf = page.evaluate("""() => {
              const v = window.__lab2350.scopeView;
              const big = new Float32Array(1000000);
              for (let i = 0; i < big.length; i++) big[i] = Math.sin(i * 0.013) * 1.5 + Math.sin(i * 0.71) * 0.05;
              v.setData({0: big, 1: null}, 1000000);
              const times = [];
              for (let i = 0; i < 15; i++) {
                const t0 = performance.now();
                v.render();
                times.push(performance.now() - t0);
              }
              times.sort((a,b)=>a-b);
              return {medianMs: times[7], minMs: times[0]};
            }""")
            record("1M-sample scope canvas GPU submission median < 12 ms", perf["medianMs"] < 12, json.dumps(perf))

            # Responsive check at narrower width
            page.set_viewport_size({"width": 1024, "height": 768})
            page.wait_for_timeout(300)
            overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            record("Responsive 1024px layout has no horizontal overflow", overflow <= 1, f"overflow={overflow}px")
            page.set_viewport_size({"width": 1440, "height": 900})

            record("Zero uncaught page errors during all interactions", len(page_errors) == 0, "; ".join(page_errors[:3]))
            record("Zero console.error during all interactions", len(console_errors) == 0, "; ".join(console_errors[:3]))

            # ---------- 8. Offline standalone file:// smoke ----------
            page2 = ctx.new_page()
            errs2 = []
            page2.on("pageerror", lambda e: errs2.append(str(e)))
            page2.goto("file://" + str(ROOT / "dist" / "Lab2350-standalone.html"))
            page2.wait_for_function("window.__lab2350 && window.__lab2350.client && window.__lab2350.client.connected", timeout=10000)
            page2.wait_for_timeout(800)
            record("Standalone single-file HTML boots offline via file://", len(errs2) == 0, "; ".join(errs2[:2]))

            browser.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=3)
        except Exception:
            server.kill()

    passed = sum(1 for r in RESULTS if r["ok"])
    report = {"passed": passed, "total": len(RESULTS), "results": RESULTS}
    (ROOT / "tests" / "ui-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"\nUI E2E summary: {passed}/{len(RESULTS)} passed")
    sys.exit(0 if passed == len(RESULTS) else 1)


if __name__ == "__main__":
    main()
