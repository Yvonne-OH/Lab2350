> 当前分支请先读 [1.02 运行、板型、测试与恢复](Native-1.02.md)。以下保留历史说明或通用协议，硬件能力以握手结果为准。

# Lab2350 原生真机版 · 2026-12-29

在 Mac 双击 [启动真机](../scripts/native-launch.command)，或在项目目录执行 `./scripts/native-launch.command`。本地服务仅绑定 127.0.0.1，自动打开 Microsoft Edge 的 #native 页面。点「连接 WebUSB」选择 Lab2350 Native，先用片内温敏 ADC 点「单次」。切到逻辑分析仪可连续分块，停止后可导出末块 CSV。退出前点「断开并返回」。窗口隐藏会断开，回到页面需重新连接。原模拟器、WebUSB 和 ESP32 入口保留。普通首页仍默认模拟，真机入口不以模拟数据补缺。

## 板型与边界

- 用户确认斑梨带 PSRAM。硬件目录 `~/Documents/硬件/RP2350B-MINI-A-Instrument` 的设计规格书.md 第 16、116–117 行，V4.4.1/production_HOLD/Mid_Core/BOM.csv 第 10 行为 SpotPear RP2350B-MINI-A。旧 MicroPython 内置 WeAct 名称仅说明旧构建配置。BOOTSEL 识别 RP2350 A4 QFN80，Flash 16 MiB。独立板定义位于 firmware/native/spotpear_rp2350b_mini_a.h。
- [原厂资料](https://spotpear.com/wiki/Raspberry-Pi-Pico-2-RP2350-Linux-MINI-RP2350B-USB.html)列有 8 MB PSRAM 版。ref/RP2350B-MINI-A-pinout.jpg 标 GP19 CSn，原理图 ref/RP2350B-MINI-A.pdf 标 GP20 RGB 与 GP24 VBUS 分压。V4.4.1/BOM_成本估算.csv 第 21 行指定无 PSRAM，pins.csv 第 278 行将 U1.20（GP19）接 CH2_ENABLE，故当前板不能直接套用该双通道切换。未操控 GP19、未访问 PSRAM，容量与稳定性未测，协议报告 0 可用字节，全部缓冲在片内 SRAM。界面装配状态来自用户确认。
- 逻辑 D0–7 顺序为 GP20–27，对应 pins.csv 第 279–286 行的 LA_CH0–7，注意 U1.26 才是 D0。PIO 一条 IN 同步取 8 位，DMA 写 RAW8，不开内部上下拉。D0 与 D4 有板载负载，不能当空脚。示波器为单路片内 ADC FIFO + DMA，可选温敏通道 8 或高阻 GP40/41。后两脚在 V4.4.1 用作 ADC1_OTR、RP_RDY（第 302–303 行），装载板时不可作为独立探头输入。未开启 AD9280、GP16/17/19 或模拟前端，不提供双路、量程或触发承诺。
- 烧录版 DAC_BOARD=0，GEN_ENABLE 与 GEN_CONFIGURE 返回 NOT_IMPLEMENTED。仅独立验证过 GP8–15 和 GP18 接 AD9708 的专用硬件才可使用可选编译配置 CONFIRMED_ISOLATED_AD9708。代码用 PIO 双边沿、DMA 256 字节循环表，10–1000 Hz 整数频率，码值 32–224，正弦、方波、三角波。停止释放输出，挂起、卸载、协议错误、PING 超时 1.5 秒关闭。高阻不等于模拟端零伏。仅完成可选构建及模拟上位机测试，未在此板启用，不能推断输出特性。

## 构建与协议

在项目根目录，已安装 CMake、Ninja、picotool，工具目录内有 Pico SDK 2.2.0 和 Arm GCC 14.3。
```sh
export PICO_SDK_PATH="$HOME/WorkBuddy/lab2350-native-tools/pico-sdk"
export PATH="$HOME/WorkBuddy/lab2350-native-tools/arm-gnu-toolchain-14.3.rel1-darwin-arm64-arm-none-eabi/bin:$PATH"
cmake -S firmware/native -B firmware/native/build -G Ninja -DCONFIRMED_ISOLATED_AD9708=OFF
cmake --build firmware/native/build
npm run test:all
python3 tests/native_mock.py
```

TinyUSB FS，项目本地 VID/PID 2e8a:2350，厂商接口 FF/01/00，EP01 OUT、EP81 IN 各 64 字节，同端点按序传流与应答。仅供本地开发，未核准商用 USB 标识。沿用 docs/PROTOCOL.md 的 LB25 v1.1 编码、CRC、命令与序号。原生子集 hardware_rev=0x53504d41。GET_INFO、GET_CAPABILITIES、PING、GET_STATUS、CONFIGURE → ARM → GET_BLOCK、ABORT、GEN_CONFIGURE/ENABLE/DISABLE。温度字段 0xffffffff 表示未换算。请求单帧，最多 236 字节载荷。即时采集无触发，用 scope triggerSource 字节选择 ADC 通道 0/1/8，mask=1。逻辑 mask=255、RAW。深度 16–2048 点。CONFIGURE 均回 14 字节时间、采样率与点数。GET_BLOCK 流帧 0x9000/9001 后跟 ACK。连续模式分块有间隔，时钟配置不代表持续 USB 吞吐。可选 DAC 使用 amplitudeVpp=0 约定固定码，不估算电压。

## 本机实测和恢复

原上位机基线 040c6f9，修改前备份 `~/WorkBuddy/lab2350-before-cdc-040c6f9.tar.gz`。原开发板文件、完整 Flash 及测试记录在 `~/WorkBuddy/lab2350-native-tools/backup-20261229-131721/`，不纳入源码。旧 main.py 两次读回一致，full.bin 16777216 字节，picotool save -a -v 及独立 verify 均 OK，picotool info 可解析 MicroPython 原镜像。未执行破坏性恢复演练。仅烧写短 UF2，未操作 OTP 或安全配置。
- full.bin SHA256 为 7fc45c029e69b08404c666492d87e1a4463e456f7e3169a7ba34c013e43b211e。
- firmware/native/build/lab2350.uf2 SHA256 为 d29cdd3867e6c1824418ba0b5db9c5c177890356fff6be221f32bf3111bd0417。load.log、readback.log、reboot.log 保留烧写、独立校验与重启结果。
- usb-test.txt 为直接 USB 实测，温敏 ADC 10k、100k、250k S/s 配置每档 2048 点，码 866–869。逻辑 100k、1M、5M S/s 配置每档 2048 点均 0x11。共 12288 点，未接已知信号校准或验证边沿精度。包含故意注入 1 次 CRC 错误、长度、状态、参数、未知指令、禁用输出和恢复。
- ui-final.txt、scope.png、logic.png 为 Chromium 经测试专用 PyUSB 适配器读真机，验证显示、连续分块、停止、CSV。原生浏览器配对另需手选。web-tests-final.log 为 30 单测和 52 UI 测试，mock-test.txt 为纯模拟。测试时关闭其他占用设备的页面，安装 PyUSB、libusb、Playwright，运行 `PYTHONPATH=../lab2350-native-tools/python python3 tests/native_usb.py 0AE6E07B7E8E8256 /tmp` 或同参数运行 tests/native_ui.py。
- 如确需恢复，先确认原 RGB 程序能安全驱动 GP20，再按住 BOOTSEL 复位进入 ROM，逐项核对唯一目标、序号及 16384K 容量。以下操作会覆盖整个 Flash，遇错立即停止。
```sh
cd "$HOME/WorkBuddy/lab2350-native-tools/backup-20261229-131721" &&
shasum -a 256 -c SHA256SUMS &&
picotool info -a --ser 0AE6E07B7E8E8256
```
确认无误后才执行恢复。
```sh
picotool load -v full.bin --ser 0AE6E07B7E8E8256 &&
picotool verify full.bin --ser 0AE6E07B7E8E8256 &&
picotool reboot --ser 0AE6E07B7E8E8256
```
