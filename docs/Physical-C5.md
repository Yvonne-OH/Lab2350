# 2026-12-29 实板验收及 C5 板间通信

## 已安装版本

实板唯一目标 0AE6E07B7E8E8256，USB 位置 20320000，RP2350 A4 QFN80，16 MiB。仅写入 release/safe.uf2，SHA256 为 337be74e8aa6201ba3e5c92de1d26c76600d927264fd522a09465d3d17c6a4e7。烧录脚本先校验旧 UF2 和当前全片备份，再 load -v，单独 picotool verify 并 reboot。设备返回固件 0x0102、硬件 0x53504d41、功能 515、12 位 ADC、8 路逻辑、DAC 0 路、PSRAM 可用 0 字节。未使用 GP19、PSRAM、前端、DAC 或板间 SPI。0x701 返回不支持。未操作 OTP。

| 检查 | 本次结果 | evidence/physical 下的证据 |
|---|---|---|
| 安装 | 备份、旧版核验、写入、独立校验和重启通过 | install.txt、identity.txt、verify.log、old.log、load.log、readback.log、reboot.log |
| USB | ADC 10k、100k、250k S/s 各 2048 点，原码 861–864。PIO 100k、1M、5M S/s 各 2048 点，均 0x11。合计 12288 点 | usb.txt 和六份 bin |
| 异常 | 无效状态、长度、参数、损坏 CRC、未知命令、输出锁、恢复 PING 均通过。另测不可达阈值超时、FORCE 恢复、模式匹配索引 128 | usb.txt、trigger.txt |
| Edge 原生 WebUSB | 浏览器识别真实 USBDevice，示波器 26 块、逻辑 12 块，单次及连续、停止后计数稳定、两份 CSV 各 2048 行数据、信用流控、断开通过 | edge.txt、edge-log.json、edge-*.png 和 edge-*.csv |
| Chromium 经 PyUSB | 主界面 19/9 块，停止、导出、流控、断开再连接通过。加入 C5 面板后同一安全实板再测 20/9 块 | ui.txt、updated-ui/test.txt |

没有用外部标准源，温敏电压采用标称 3.3 V 参考。静态 0x11 不能用于验证边沿或实际采样时钟。Edge 原生测试在添加 C5 面板前运行，重连通过真实 USB 测试适配器验证。evidence/install.log 是较早未进入 BOOTSEL 的预检记录。

安装前完整备份位于 /Users/zhanqianwu/WorkBuddy/lab2350-native-tools/pre-102-1q9KGOFO/current.bin，16777216 字节，SHA256 为 b4b5daaa2e6dedbf77be34c7a10c5442f1d84cebe9031af599a1bc6bfd8ab2ce。该目录含 SHA256SUMS 与校验日志。最初 MicroPython 镜像仍在同级 backup-20261229-131721/full.bin。回退 1.01 及全片恢复步骤见 [运行与恢复](Native-1.02.md)。完整备份均未入包。安装脚本只用于旧 1.01 升级，不要在已升级的设备上重复运行。

## V4.4.1 的实际接口

顶板 BOM 第 11 项为微雪 Waveshare ESP32-C5-Zero，料号 34599。依据 V4.4.1/production_HOLD/Top_RF_Display/Top_RF_Display_Schematic.pdf、pins.csv 和 mating.csv，按信号匹配对接。中板 U6 TXU0304 转换 SPI，U7 TXU0101 转换 RDY，保留 LINK_OK 电源门控。

| 信号 | RP U1 模块脚 / GPIO | 中 J2 → 顶 J1 | C5 U1 模块脚 / GPIO | 方向 |
|---|---|---|---|---|
| MISO | 48 / GP44 | 6 → 5 | 10 / IO6 | C5 至 RP |
| CS 低有效 | 49 / GP45 | 7 → 8 | 5 / IO1 | RP 至 C5 |
| SCK | 50 / GP46 | 3 → 4 | 8 / IO4 | RP 至 C5 |
| MOSI | 51 / GP47 | 4 → 3 | 9 / IO5 | RP 至 C5 |
| RDY 低有效 | 45 / GP41 | 8 → 7 | 4 / IO0 | C5 至 RP |
| 共地 | GND | 1 → 2、5 → 6、9 → 10 | GND | 共同参考 |

只适用核实过的 V4.4.1。顶 J1.14 对中 J2.13 为 +3V3_ESP，混用旧版可能短路。按该版设计默认 R10 不装，两模块独立 USB 供电并共地，不能把双侧 5V 直接并联。当前无可确认的 C5 设备与实际接线，未烧 C5、未启用 RP 输出。C3/C6 串口频谱固件独立保留。

## 通信固件及操作

1. 项目根运行 scripts/build-link.sh。目标为 Pico SDK 2.2.0 和 Arduino ESP32 3.3.12 的 esp32:esp32:waveshare_esp32_c5_zero。交付物为 release/c5-link-input.uf2 和 release/esp32c5/。新增的 1.03 仅供已核实的 SPI 接线，禁用 DAC、外部前端和 GP19，禁用 GP41 模拟输入。
2. 接线、电源和目标身份确认后，先备份两端。运行 arduino-cli board list 核对 C5 的唯一串口，将下行 PORT 替换为该设备。使用原生工程上传，勿把单个应用 bin 当全片镜像。

```sh
arduino-cli compile -b esp32:esp32:waveshare_esp32_c5_zero --upload -p PORT firmware/c5_link
```

3. 仅在确认上述连线后将 RP 置 BOOTSEL，按 [安装与回退](Native-1.02.md) 核对身份、另存并验证此时的全片备份。以下只适用于本项目指定序号，执行将覆盖当前安全版。

```sh
picotool load -v release/c5-link-input.uf2 --ser 0AE6E07B7E8E8256 &&
picotool verify release/c5-link-input.uf2 --ser 0AE6E07B7E8E8256 &&
picotool reboot --ser 0AE6E07B7E8E8256
```

4. 上位机连接 RP WebUSB，进入协议中心。应显示 C5 在线、运行时间、RP 样本计数回显及双侧错误计数。点击被动扫描，查看 Wi-Fi CH1–13 已接收的最强 RSSI。无信标的信道留空，不传 SSID、密码或 MAC。返回的值是信标强度，不能代替频谱仪。C5 从串口输出 RP 采样计数，未启用屏幕、按键或波形转发。要恢复 1.02，将上面的 UF2 路径换成 release/safe.uf2 后核验版本。

## 协议与回归

RP SPI1 主机，C5 SPI2 从机，Mode 0、MSB 优先、500 kHz。每笔 64 B，小端。C5 就绪才拉低 RDY。请求后再发 NOP 取回前一响应，校验 magic、版本、CRC32 IEEE、操作码、序号与本次会话号。0–3 字节为 0x3543424c，4–5 序号，6 版本，7 操作码，8–11 会话，12–15 运行毫秒，16–19 RP 样本数，20–23 对端错误，24–27 扫描号，28–40 有符号 dBm，41 扫描状态，42–59 保留，60–63 CRC。HELLO、STATUS、SCAN、NOP 对应 1–4，应答置 bit7。每次 RDY 等待 24 ms，失败释放总线，下次轮询重握手。RP 超过 3.5 秒无成功传输释放总线。功能位 bit10 标识板间固件，网页约每 2 秒轮询。

USB 0x0701 状态和 0x0702 扫描均空请求，返回 48 B。偏移 0 在线，1 扫描状态 0 空闲、1 忙、2 完成、3 失败，4/8/12/16 分别为 u32 对端运行毫秒、回显样本、对端错误、扫描号，20–32 为 13 个 i8 通道值，-128 缺测，36 为 u32 本地失败次数。

证据见 evidence/link-build.log、mock.log 和 c5-mock.png。python3 tests/native_mock.py 在桌面编译 RP 命令处理器和两端共享协议状态机，以替身模拟 SPI 时序和射频结果，隔离 Chromium 验证指令、计数回显、扫描数据与 RDY 超时、CRC、错序、错会话及重连。CH6 的 -53 dBm 只属于注入数据。C5 实物从机时序、RF 扫描、跨板电平及电源门控仍待实测。
