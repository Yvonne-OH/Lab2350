# Lab2350 1.02 本地交付与功能覆盖

[本次实板日志、C5 接线与 1.03 通信版](Physical-C5.md)

2026-12-29。适用于当前工作树。旧 README、Native-SpotPear.md 和通用协议表用于对照。硬件以 V4.4.1/pins.csv、改动与验证.md、模块引脚图为准。板级仍为 HOLD。

## 先运行上位机

Mac 双击 scripts/native-launch.command 启动仅本机可访问的随机端口并打开 Edge 的 #native。也可以在项目根目录运行 npm run dev，打开所示 localhost 地址并追加 #native。关闭其他占用该板的采集连接后，点击「连接 WebUSB」，在浏览器选择 Lab2350 Native，设备卡和协议中心应同时显示连接及序号。首次使用浏览器须授权。兼容已烧录的 1.01 即时采样。无硬件时双击 dist/Lab2350-standalone.html 运行模拟器，频谱实物另选 ESP32 串口。切换设备清除旧数据，原生模式页面隐藏会断开。不要在未知接线上启用外部输出。

示波器先选片内温敏电压、100 kS/s、2048 点，点击单次或连续，再停止。温敏读数为按参考电压折算的电压。GP40/41 仅用于裸板，在载板上接 OTR 和 RDY。双路前端仅在经过验证的无 PSRAM 配置可见。常规或单次模式在 2N 个样本中找边沿，记录 N 点，前置约 30%，找不到返回超时。自动模式原生板即时采集。逻辑页用十六进制填模式、屏蔽和边沿位，屏蔽位 1 参加比较，边沿位任意一位满足且模式相等才触发。自动模式忽略触发条件。连续运行使用逐块请求，有间隔，停止后导出最后完整块。协议中心停止采集和输出后可测试两块信用流。

## 固件选择

| release 文件 | 适用接线 | 开放功能 |
|---|---|---|
| safe.uf2 | 当前斑梨带 PSRAM 或接线未知，唯一安装脚本目标 | 片内 12 位 ADC 单路 10/100/250 kS/s，GP20–27 八路只读 100k/1M/5M S/s，不使用 GP19，DAC 锁定 |
| psram-bare.uf2 | 仅确认 GP19 独立接 8 MiB SPI PSRAM 的裸板 | QMI CS1 单线 03/02，启动按 4 KiB 步距两轮写读，失败报 0。成功时完成块循环写入并逐字回读。无历史浏览接口，未验证容量和时序 |
| dac-isolated.uf2 | 独立确认 GP8–15 与 GP18 接 AD9708 | 片内 ADC、逻辑及一组 DAC。不得用于未知接线 |
| v441-input.uf2 | 确认无 PSRAM 的 V4.4.1，供电稳定且互锁已核实 | 驱动前端，AD9280 8 位共总线，16 MS/s 每路分块，DAC 锁定 |
| v441-dac.uf2 | 同上并确认 DAC 和负载 | 前端及 AD9708 |
| esp32c3、esp32c6 子目录 | 单独的 ESP32 串口设备 | C3 用 Wi-Fi 信道 RSSI，C6 用 802.15.4 ED。缺测编码 -32768，不补造噪底，不作为 FFT 频谱计 |

GP20、GP24 分别带 RGB 输入、VBUS 分压负载。GP17/19 平均值互锁，10 空白 50 µs，00 选 CH1，11 选 CH2，再等待 50 µs，GP16 输出时钟并丢弃前 16 个样本。GP0–7 读数据，GP36/37 控制增益，GP39 共用耦合。CH1 与 CH2 的时间原点独立，不能用于相差测量。A/D 域掉电隔离、时钟建立保持、切换瞬态和量程均待实测。配置检查禁止 PSRAM 与 V4.4.1 同时启用。

每档用两组已知输入 V1,V2 和原码 c1,c2 求 mV/码 = 1000×(V2−V1)/(c2−c1)，零点 = c1−1000×V1/(mV/码)。可先在界面设零点 0 和 1000 mV/码、1×、DC，从 CSV 读原码。默认系数来自设计模型。校准值仅在当前页面使用。

仅在已确认的 DAC 版本上，用相同负载分别选标定码 32 和 224，手动启用并测量，停机后填入两点电压，切回波形输出。先设频率、峰峰值、偏置、相位、占空比，手动启用。九种波形使用 256 点循环，频率 10 Hz–100 kHz，噪声为周期伪随机序列。任意波按 2×128 点上传，上传后不自动启用。超出 32–224 码拒绝，不截幅。旧版可选 DAC 只接受固定码三种波形。输出由 PING 续期，超时 1.5 秒、协议错误、断链挂起均释放数字输出，模拟端不保证 0 V。物理双路 DAC、调制、外部触发、无间隙持续采集没有开放。

## 构建与验证

使用 Node 20+、Python 3 和 Playwright Chromium、C11 编译器。Pico SDK 2.2.0（含 TinyUSB 子模块）、Arm GNU 14.3、CMake、Ninja、picotool。默认工具目录为 ~/WorkBuddy/lab2350-native-tools，其他机器通过 PICO_SDK_PATH 和 PATH 指定。ESP32 使用 arduino-cli 和 esp32:esp32 3.3.12。

```sh
npm ci
python3 -m pip install playwright pyusb
python3 -m playwright install chromium
npm run test:all
cc -std=c11 -Wall -Wextra -Werror -Ifirmware/include firmware/src/lab2350_protocol.c tests/firmware_vectors.c -o /tmp/lab2350_vectors
/tmp/lab2350_vectors
python3 tests/native_mock.py
scripts/build-native.sh
scripts/build-spectrum.sh
```

每次 Pico 构建新建临时构建树，输出到 release，最后一项 GP19 冲突必须失败。固件包含编译日期，重建后哈希可能改变。安装脚本只接受本次交付的 safe 文件。通用 scripts/package.mjs 属于旧版发包流程，本地源码包使用 scripts/local-release.sh。

## 验证记录与边界

| 项目 | 证据 | 实际范围 |
|---|---|---|
| 旧 1.01 | evidence/history/usb-test.txt、ui-final.txt | 原有实机 ADC 866–869、逻辑 0x11，共 12288 点。旧 Edge 141→159 块来自交接记录 |
| 1.02 固件 | evidence/build.log、spectrum.log、vectors.txt | 5 份 RP2350 UF2、C3/C6 编译及 C 帧向量。构建不证明外设可用 |
| 主界面与算法 | evidence/test.log、tests/ui-report.json | Node 34 项、Chromium 52 项。示波器测量游标及 CSV/PNG，逻辑 10 种解码和 CSV/VCD，波形、模拟回环、任意波、频谱和协议中心 |
| WebUSB 模拟链路 | evidence/mock.log、三张 *-scope.png | 隔离 Chromium 使用测试适配器连接桌面编译的 C 命令处理器，物理采样与 USB 由测试替身提供。旧版协议仿真、安全版、V4.4.1。双路、超时、预触发、信用流、任意波、输出租约、异常恢复与重连 |
| 新版实板 | evidence/physical/ | 0AE6E07B7E8E8256 已备份、烧录 1.02 safe 并独立核验。原生 Edge 26 块示波、12 块逻辑，另有适配器重连实测 |
| 接线验证 | 无 | 外部已知信号、ADC 时序、PSRAM、互锁、DAC 校准与频谱硬件均待实测 |

## 本机安装与回退

本次已完成 1.01 到 1.02 的升级，以下为历史安装步骤。旧固件没有软件 BOOTSEL 接口。停止本项目采集，按住目标板 BOOT，按下并松开 RESET，再松开 BOOT，或按住 BOOT 重新插入 USB 后松开。不要向磁盘拖文件。scripts/install-safe.command 会按序列号、QFN80、容量与旧镜像校验目标，在 ~/WorkBuddy/lab2350-native-tools/pre-102-* 保存 16 MiB current.bin、散列与日志，然后加载 safe、独立 verify、重启并运行 PyUSB 和真实 USB 的 Chromium 适配器测试。该适配器测试不等于人工 WebUSB 配对。脚本遇错退出，先查看日志，不盲目重跑。未操作 OTP。

恢复 1.01 时进入 BOOTSEL，先核对 picotool info -a --ser 0AE6E07B7E8E8256 的 chipid 与 16384K。以下命令仅用于确定回退时，路径相对项目根目录。

```sh
picotool load -v recovery/lab2350-1.01.uf2 --ser 0AE6E07B7E8E8256 &&
picotool verify recovery/lab2350-1.01.uf2 --ser 0AE6E07B7E8E8256 &&
picotool reboot --ser 0AE6E07B7E8E8256
```

若需按字节回退，先在 pre-102-* 对应目录运行 shasum -a 256 -c SHA256SUMS，通过后将上面两处文件替换为 current.bin 的绝对路径。这将覆盖全 Flash。更早的 MicroPython 备份为 ~/WorkBuddy/lab2350-native-tools/backup-20261229-131721/full.bin，详见旧文档，恢复后会运行 RGB 程序。所有完整 Flash 均只保留在本机，未打包。
