> [已实烧 1.02 和独立 1.03 C5 通信版说明](docs/Physical-C5.md)

> 当前分支请先读 [1.02 运行、板型、测试与恢复](docs/Native-1.02.md)。以下保留历史说明或通用协议，硬件能力以握手结果为准。

<div align="center">

<img src="src/assets/icon.svg" width="84" alt="Lab2350 Icon" />

# Lab2350

**基于 RP2350 + ESP32 的四仪器虚拟仪器工作台 — 示波器 · 逻辑分析仪 · 频谱分析仪 · 信号发生器**

Apple Pro Instrument 设计语言 · 纯前端零运行时依赖 · WebUSB 直连 · 10 种逻辑协议解码栈 · 内置全协议虚拟仪器

[![Protocol](https://img.shields.io/badge/USB%20Protocol-v1.1-0A84FF?style=flat-square)](docs/PROTOCOL.md)
[![Tests](https://img.shields.io/badge/Tests-30%20Unit%20%2B%20C%20Vectors%20%2B%2052%20E2E-30D158?style=flat-square)](#-验证与测试矩阵)
[![License](https://img.shields.io/badge/License-MIT-ff9f0a?style=flat-square)](LICENSE)
[![WebUSB](https://img.shields.io/badge/Transport-WebUSB%20%7C%20Simulator-5E5CE6?style=flat-square)](#-快速开始)

[快速开始](#-快速开始) · [功能一览](#-功能特性) · [界面实拍](#-界面实拍) · [USB 协议栈](#-usb-协议栈-lab2350-protocol-v11) · [固件对接](#-rp2350--esp32-固件对接指南) · [测试与性能](#-验证与测试矩阵) · [Release 下载](https://github.com/Yvonne-OH/Lab2350/releases)

</div>

---

## 亮点速览

- **四仪器 + 协议中心**：双通道 12-bit 示波器（1 MS/s）、8 通道 50 MS/s 逻辑分析仪（RLE16 + **10 种协议解码栈**）、ESP32 2.4 GHz 频谱分析仪（FFT / 峰值保持 / 瀑布图）、双通道 9 波形信号发生器（DDS + AM/FM/PM/扫频/突发 + 任意波手绘上传）。
- **Apple Pro 产品级打磨**：以专业仪器（而非装饰性渐变）为设计基准 —— 系统灰阶分层、1 px hairline 分隔线、SF 字体层级；**Liquid Glass 仅用于工具栏 / 侧栏 / 浮层**，内容层使用实色系统材质；仪器屏幕统一中性石墨色，色彩只用于信号、状态与主操作；浅 / 深 / 跟随系统三态外观与 `⌘K` 命令面板。
- **10 种逻辑协议栈 + 内置自检图案**：UART / I²C / SPI / CAN 2.0A/B / LIN 2.x / 1-Wire / I²S / PS/2 / PWM / Manchester，全部为真实解码器（含 CAN 位填充与 CRC-15、LIN PID 与校验、I²S Philips 时序、PS/2 奇校验等），并配 8 种自检波形图案，无硬件即可逐项观察与验证。
- **仪器级物理控件（四仪器统一）**：连续参数采用可拖拽（`Shift` 精调）/ 滚轮 / 方向键调节的 SVG **旋钮**（刻度弧 + 指针 + 数值回读，按下/旋转有蓝色高亮光晕与读数反色），离散档位改为 **分段按钮组**（选中态为高对比蓝色填充 + 亮蓝描边 + 白色粗体字，按下有回弹与内阴影，**深色模式下同样清晰**）；示波器 / 频谱 / 逻辑 / 信号源均配 **量表进度条**（测量、频谱扫描进度与峰值余量、逻辑活动通道/缓冲/RLE 压缩/解码包、发生器 CH1/CH2 电平/调制深度/占空比）与 **状态指示灯**（绿 / 琥珀 / 红 / 灰）。
- **示波器 XY 李萨如模式**：X = CH1、Y = CH2，专用十字轴 + 同心椭圆刻度，可叠加余辉；实时计算两轴基频、频率比 Y:X 与相位差 Δφ，并配 4 格 XY 仪表条与锁定 LED（快捷键 `X`）。
- **上下位协议严格统一**：自定义 **Lab2350 USB Protocol v1.1** —— 小端序、16 B 固定帧头、`LB25` Magic、CRC32-IEEE、Seq 关联与超时重试、Credit 流控、EP3 ESP32 频谱流。JS 实现与固件 C11 `packed` 结构体经跨语言向量逐字节验证。
- **无需硬件也能完整体验**：`SimulatorTransport` 说**同一套二进制帧协议**，提供 AWG→ADC 信号回环、混合总线 / 7 种专用协议自检图案与 2.4 GHz RF 频谱模型，页面打开即是一台活仪器。
- **性能优先**：Min/Max 包络降采样保留毛刺，1,000,000 点降采样到 1200 列仅需 **~0.72 ms**；全量自动测量 **~2.12 ms**；esbuild 压缩后整包 JS **156.9 KB**，离线单文件 HTML **264.7 KB**。

---

## 界面实拍

以下截图均由 Playwright 在 Chromium 真机渲染中对运行中的上位机实拍（2× Retina），未使用设计稿或 AI 生图。

### 示波器（深色 / 浅色模式）

| 深色模式（信号回环：CH1 1 kHz 正弦 + CH2 方波） | 浅色模式（中性系统材质 + 石墨仪器屏） |
| :---: | :---: |
| <img src="docs/images/scope-dark.png" alt="示波器深色界面" /> | <img src="docs/images/scope-light.png" alt="示波器浅色界面" /> |

- **显示**：双层轨迹线、10×8 主网格 + 5 细分虚线、接地标记、触发三角、可拖拽游标 C1/C2（实时 `Δt / ΔV`）、触发电平虚线、余辉 Persistence、XY 李萨如模式、滚轮缩放时基、拖拽平移、双击自适应。
- **自动测量**：Vpp / Vmax / Vmin / Vavg / Vrms / 频率 / 周期 / 占空比 / 上升时间（施密特滞回比较 + 10%–90% 边沿插值）。
- **控制**：CH1/CH2 独立开关、V/div 档位、垂直偏移（旋钮）、AC/DC 耦合、1×/10× 探头；触发源 / 边沿 / 电平（旋钮）/ 释抑（旋钮）；AUTO / NORMAL / SINGLE 模式；PNG 与 CSV 一键导出。

### 示波器 XY 李萨如模式

<img src="docs/images/scope-xy-dark.png" alt="示波器 XY 李萨如模式：CH1 正弦 X 轴、CH2 正弦 Y 轴 90° 相位差" width="100%" />

- X = CH1、Y = CH2；专用十字轴 + 25/50/75% 同心椭圆刻度，开启余辉可叠加轨迹拖尾。
- 自动测量两轴基频、频率比 `Y : X` 与相位差 `Δφ`，下方 4 格 XY 仪表格配合锁定 LED 直观显示同频/整数比/90° 相位关系。
- 工具栏「XY 模式」或快捷键 `X` 切换；双击或「自适应」恢复满量程比例。

### 逻辑分析仪与 10 种协议解码栈

| UART 解码（D0） | I²C 解码（D1/D2，点选高亮 0x50 WRITE · ACK） |
| :---: | :---: |
| <img src="docs/images/logic-uart-dark.png" alt="逻辑分析仪 UART 解码" /> | <img src="docs/images/logic-i2c-dark.png" alt="逻辑分析仪 I2C 解码" /> |

| CAN 2.0 自检图案（标准帧 + 29-bit 扩展帧，CRC OK / ACK OK） |
| :---: |
| <img src="docs/images/logic-can-dark.png" alt="逻辑分析仪 CAN 2.0 解码" /> |

- 8 通道独立配色波形、可编辑通道标签、可开关总线值显示、密集时钟区域按像素列绘制半透明活动密度带（Saleae 压缩视图风格）。
- 每通道底部预留 **18 px 专用解码气泡带**，气泡与波形分离不叠压；**点击气泡或下方数据包表格任意行即可双向定位高亮**。
- 传输支持 **RLE16 无损压缩 / RAW** 切换、HEX 模式触发，支持导出 **IEEE 1364 VCD** 与 CSV。

#### 内置协议解码器与自检图案

| 协议 | 关键解析能力 | 自检图案 |
| --- | --- | --- |
| **UART** | 起始/停止位、波特率与 RX 通道可配 | 综合总线 `LAB2350 OK\n` |
| **I²C** | START/STOP/ADDR/READ/WRITE/ACK/NACK | 综合总线 `0x50` + `0x12` + `0xAB` |
| **SPI** | CS 片选、MSB/LSB 字对齐、最后字节 flush | 综合总线 `0xA55C` / `0x3C69` |
| **CAN 2.0A/B** | 位填充消除、CRC-15（去填充位流）、标准/29-bit 扩展帧、ACK 检查 | 标准 0x123 / 扩展 0x18FEF100 / 标准 0x321 |
| **LIN 2.x** | ≥13 bit 同步间隔、0x55 Sync、PID 奇偶校验、DLC、增强/经典校验 | ID 0x12 / 0x32 两帧，增强校验 OK |
| **1-Wire** | Reset/Presence 应答脉冲、62.5 µs 时隙 20 µs 采样、ROM 与功能命令 | Skip ROM + Read Scratchpad + 温度字节 |
| **I²S** | Philips 标准 1 BCLK 延迟、WS 切换 L/R、16-bit 有符号 PCM | 8 kHz 立体声 220 Hz / 330 Hz 双音 |
| **PS/2** | CLK 下降沿采样、11 位帧、奇校验、键名映射 | `A` / `S` / `Q` / `E` / `Enter` 扫描码 |
| **PWM** | 频率、占空比、高电平与周期时间 | 2 kHz 25% / 4 kHz 50% / 1 kHz 75% |
| **Manchester** | IEEE 802.3 半位跳变解调、位边界自动对齐、0xAA/0x55 SYNC | 100 kbit/s 同步字 + 数据包 |

切换任一协议解码器时，虚拟仪器会自动加载对应自检图案并重新捕获，侧栏「自检图案」下拉框也可手动切换；连接真实 USB 时该下拉框自动禁用，专注真实总线信号。

### ESP32 频谱分析仪（2.4 GHz ISM）

<img src="docs/images/spectrum-dark.png" alt="ESP32 频谱分析仪：FFT 轨迹、峰值保持与瀑布图" width="100%" />

- **频段**：2.400–2.480 GHz ISM，中心频率 / 扫宽（最大 100 MHz）/ RBW / 参考电平 / 输入衰减 / 检波方式 / 平均次数可配。
- **显示**：实时轨迹、峰值保持（虚线 amber）、峰标签、M1 标记、瀑布 spectrogram（热色 LUT + 频率标尺）。
- **测量**：峰值频率、峰值功率、10% 分位噪声底、信噪比、占用带宽、扫描时间；自动峰值搜索将 M1 定位至最强信号。
- **交互**：点击画布设置 M1，滚轮缩放扫宽，拖拽平移中心频率，双击恢复 2440 MHz / 100 MHz；支持 CSV / PNG 导出。

### 信号发生器（AM 调制预览与任意波编辑器）

<img src="docs/images/generator-am-dark.png" alt="信号发生器 AM 调制预览与任意波编辑器" width="100%" />

- 正弦、方波、三角、递增/递减锯齿、直流、噪声、脉冲、**任意波**共 9 种波形；双通道独立频率/幅度/偏置/相位/占空比。
- **AM / FM / PM / 扫频 / 突发** 五种调制方式，本地实时预演调制波形与包络，一键下发 `GEN_SET_MODULATION`。
- **任意波形手绘编辑器**：鼠标/触控在画布上自由绘制 256 点波形，自动量化为 12-bit DAC 码（0–4095）并通过 `GEN_SET_ARB` 分片上传。
- 双通道 DDS 相位同步、本地预设保存/载入、急停式全通道关闭。

### 协议中心与 `⌘K` 命令面板

| 协议中心（设备遥测 + 实时帧监视 + 原始帧发送） | 命令面板（模糊搜索 + 键盘执行） |
| :---: | :---: |
| <img src="docs/images/protocol-dark.png" alt="协议中心实时帧控制台" /> | <img src="docs/images/command-palette.png" alt="命令面板" /> |

- **实时帧控制台**：按方向过滤（全部 / TX / RX / DATA / 异常与链路），展示时间戳、RTT 微秒数与载荷 HEX 摘要，支持导出 JSON 日志。
- **原始命令调试器**：直接输入命令码（如 `0x0003`）和十六进制 Payload 发送帧，便于联调新固件命令与验证错误处理。
- **设备健康遥测**：序列号、固件/协议版本、ADC/DAC 位数、最大采样率与深度、链路平均/峰值 RTT、收发帧统计与 CRC 错误数、核心温度与运行时长；命令面板内置 7 种逻辑自检快捷命令。

---

## 快速开始

### 方式 A：零安装离线体验（最快，支持 macOS / Windows / Linux）

1. 前往 [Releases](https://github.com/Yvonne-OH/Lab2350/releases) 下载 `Lab2350-3.2.1-standalone.html`。
2. 双击用 Chrome / Edge 打开（单文件已内联全部 CSS/JS/图标，**离线可用**）。
3. 页面会自动连接内置**虚拟仪器**并开启信号回环：在「信号发生器」里改频率/波形，切回「示波器」即可看到 CH1 同步变化；在「逻辑分析仪」切换协议即可观察 10 种协议解码与自检图案；切到「频谱分析仪」可看到 2.4 GHz 模拟频谱与瀑布图。

> 提示：`file://` 直接双击模式完美支持虚拟仪器。若要连接真实 USB 硬件，请使用方式 B（`http://localhost` 或 `https://` 安全上下文 + WebUSB）。

### 方式 B：连接真实 RP2350 + ESP32 硬件（WebUSB）

WebUSB 需要 **Chromium 内核浏览器（Chrome / Edge / Brave / Arc）** 和 **安全上下文（localhost 或 HTTPS）**。

```bash
git clone https://github.com/Yvonne-OH/Lab2350.git
cd Lab2350
npm install
npm run build        # 生成 dist/Lab2350/ 与 dist/Lab2350-standalone.html
npm run dev          # 启动本地静态服务器 http://127.0.0.1:4173/
```

也可以使用 Release 的 `Lab2350-3.2.1-web.zip`：解压后运行 `python3 -m http.server 8080` 并访问 `http://localhost:8080`。

连接步骤：
1. 将刷入 Lab2350 协议固件的 RP2350 通过 USB 数据线连接到电脑（macOS/Linux 若提示权限问题见下文）。
2. 点击「连接 USB」，在浏览器弹出的设备选择框中选中 **Lab2350**（VID `0x2E8A`, PID `0x2350`）。
3. 连接后自动完成 `GET_INFO` / `GET_CAPABILITIES` 握手，按 `FEATURE.SPECTRUM` 使能频谱能力。

Linux udev 权限规则示例（`/etc/udev/rules.d/99-lab2350.rules`）：
```udev
SUBSYSTEM=="usb", ATTR{idVendor}=="2e8a", ATTR{idProduct}=="2350", MODE="0666"
```

### 方式 C：从源码开发与验证

```bash
npm install          # 仅构建需要 devDependency esbuild；运行时代码零依赖
npm run test:all     # Node 单测 → esbuild 构建 → Playwright 端到端测试
npm run package      # 生成 Release zip / standalone HTML 与 SHA256 校验清单
python3 scripts/capture-screenshots.py   # 复现 README 全部实拍截图
```

---

## 系统架构

<img src="docs/images/architecture.png" alt="Lab2350 分层系统架构" width="100%" />

| 层级 | 模块 | 关键职责 |
| --- | --- | --- |
| 表现层 | `src/js/views/{scope,logic,spectrum,generator}.js` + `main.js` | HiDPI Canvas 渲染、交互手势、参数面板、命令面板、Toast 通知 |
| DSP 与解码引擎 | `src/js/dsp/{decimate,measure,trigger,waveform,decoder,protocols,selfTest}.js` | 降采样、自动测量、触发搜索、DDS 合成、10 种逻辑协议解码、8 种自检图案生成 |
| 协议层 | `src/js/protocol/{constants,codec,commands,client}.js` | 帧编解码、流式拆包与重同步、CRC32、结构化命令构造与响应解析、请求关联与流分发 |
| 传输层 | `src/js/transport/{usb,simulator}.js` | 统一 `connect/disconnect/send/onReceive` 接口：WebUSB（EP1/EP2/EP3）与虚拟仪器热插拔替换 |
| 固件参考 | `firmware/include/lab2350_protocol.h`、`firmware/src/lab2350_protocol.c`、`firmware/examples/rp2350_skeleton.c` | C11 协议头文件 / 流式解析器 / 跨语言向量测试、TinyUSB 集成骨架 |

---

## USB 协议栈：Lab2350 Protocol v1.1

完整规范文档：**[docs/PROTOCOL.md](docs/PROTOCOL.md)**（包含全部命令码、载荷偏移表、错误码、流控算法与测试向量）。

### 帧结构

<img src="docs/images/protocol-frame.png" alt="Lab2350 帧格式 v1.1" width="100%" />

### USB 接口与端点规划

- **VID / PID**：`0x2E8A`（树莓派 VID） / `0x2350`
- **USB 接口**：Vendor Specific Class `0xFF` / SubClass `0x01` / Protocol `0x00`

| 端点 | 地址 | 类型 | 方向 | 用途 |
| --- | --- | --- | --- | --- |
| EP0 | — | Control | 双向 | USB 标准控制 / 固件厂商控制请求 |
| EP1 OUT | `0x01` | Bulk | Host → Device | 命令帧下发、任意波形分片、频谱配置 |
| EP1 IN | `0x81` | Bulk | Device → Host | 命令响应、ACK、错误码帧（`cmd \| 0x8000`）、峰值列表 |
| EP2 IN | `0x82` | Bulk | Device → Host | `0x9000` 示波器流、`0x9001` 逻辑分析仪流 |
| EP3 IN | `0x83` | Bulk | Device → Host | `0x9003` ESP32 频谱 FFT 流（v1.1 新增） |

### 命令分组速查

| 分组 | 代表命令 | 说明 |
| --- | --- | --- |
| 系统 `0x00xx` | `GET_INFO` `GET_CAPABILITIES` `SET_MODE` `PING` `GET_STATUS` `SET_TIMEBASE` `RESET` | 能力协商、模式切换（`MODE.SPECTRUM = 5`）、运行状态与温度 |
| 示波器 `0x01xx` | `SCOPE_CONFIGURE` `SCOPE_SET_TRIGGER` `SCOPE_ARM` `SCOPE_GET_BLOCK` `SCOPE_STREAM_START/STOP` | 2 通道 12-bit ADC 采集、预触发缓冲、AUTO/NORMAL/SINGLE 触发 |
| 逻辑 `0x02xx` | `LOGIC_CONFIGURE` `LOGIC_SET_TRIGGER` `LOGIC_ARM` `LOGIC_GET_BLOCK` `LOGIC_STREAM_START/STOP` | 8 通道并行采样、掩码触发、RAW / RLE16 编码 |
| 信号源 `0x03xx` | `GEN_CONFIGURE` `GEN_ENABLE` `GEN_DISABLE` `GEN_SET_ARB` `GEN_SET_MODULATION` `GEN_SYNC_PHASE` | 双通道 DDS 参数、12-bit 任意波上传、调制与相位同步 |
| 流控与诊断 `0x04xx` | `STREAM_ACK` `STREAM_ABORT` `GET_DIAGNOSTICS` `SET_LED` | Credit 流量补充、丢弃/超时计数、板载 LED 控制 |
| 固件升级 `0x05xx` | `DFU_ENTER` | 预留 USB BootROM DFU 入口 |
| **ESP32 频谱 `0x06xx`** | `SPECTRUM_CONFIGURE` `SPECTRUM_START` `SPECTRUM_STOP` `SPECTRUM_GET_FRAME` `SPECTRUM_SET_MARKER` `SPECTRUM_GET_PEAKS` `SPECTRUM_SET_WATERFALL` | 20 B 配置结构体、28 B 频谱帧头 + `int16` centi-dBm bins、峰值搜索与瀑布开关 |

### 可靠性设计

1. **流式解析与错位重同步**：`FrameParser` 跨任意 USB 包边界缓冲字节流；Magic 不匹配时逐字节滑窗重同步；CRC32 失败丢弃帧头并重新对齐，错误计数实时展示在侧边栏。
2. **请求-响应严格关联**：主机维护递增 `seq`（`uint16` 回绕）与按命令码匹配的 `pending` 队列，响应以 `cmd | 0x8000` 返回；非重入请求带超时与自动重试（业务错误码立即抛出）。
3. **错误帧协议**：`FLAGS.ERROR (0x08)` 置位时 Payload 为 `uint16 error_code, uint16 failed_cmd, uint32 detail`（8 B），涵盖 `BAD_LENGTH / BAD_CRC / UNSUPPORTED_CMD / INVALID_STATE / BUSY / OVERRUN / TIMEOUT / BAD_PARAM` 等。
4. **跨语言一致性验证**：`tests/firmware_vectors.c` 以 `gcc -Wall -Wextra -Werror` 校验帧字节、CRC32 与 `sizeof(lab2350_spectrum_config_t) == 20`、`sizeof(lab2350_spectrum_frame_t) == 28`，与 Node 测试逐字节对齐。

---

## RP2350 + ESP32 固件对接指南

`firmware/` 提供**可直接集成的 C11 协议栈参考实现**与 **TinyUSB 集成骨架**（`rp2350_skeleton.c` 中采集与 DAC 输出的硬件钩子标记了 `TODO`，需按你的模拟前端/ADC/DAC 电路实现，并非开箱即刷的完整固件镜像）。

| 子系统 | 建议硬件实现 | 说明 |
| --- | --- | --- |
| 示波器模拟采集 | RP2350 内置 SAR ADC（12-bit）或外接高速 ADC + PIO/SPI DMA | 片内 ADC 最高 1 MS/s，配合运放 + 分压/衰减网络实现 ±2~±20 V 输入 |
| 触发 | 模拟比较器 / PIO 边沿检测 + 预触发环形缓冲 | 协议支持 `pre_trigger_samples`（建议缓冲深度 30–50%） |
| 逻辑分析仪 | PIO 状态机并行采样 GPIO 0–7 @ 最高 50 MS/s，DMA 写入 PSRAM | 开启 RLE16 压缩可显著降低 USB 带宽占用 |
| 信号发生器 | PIO 驱动 12-bit R-2R DAC 或 SPI DAC（MCP4922 / DAC8552），DDS 相位累加器 | `GEN_SET_ARB` 支持分片写入，主机按 128 点/帧打包 |
| 频谱分析仪 | ESP32 承担 2.4 GHz RF 前端 + FFT，通过 UART/SPI 与 RP2350 交换配置与 bin 数据 | RP2350 将 FFT 结果封装为 `0x9003` 流帧从 EP3 IN 上报，bin 为 centi-dBm 整数 |
| 外部存储 | QSPI PSRAM（RP2350B 推荐 8 MB） | 深存储逻辑采样与波形缓存，对应 `InfoPayload.psram_bytes` |

集成步骤：
1. 将 `firmware/include/lab2350_protocol.h` 与 `firmware/src/lab2350_protocol.c` 加入 Pico SDK CMake 工程。
2. 参考 `firmware/examples/rp2350_skeleton.c` 实现 TinyUSB Vendor 端点回调：EP1 OUT 字节流送入 `lab2350_parser_push()`；完整命令帧按 `lab2350_msg_t` 分发并由 `lab2350_encode_frame()` 从 EP1 IN 响应；采集流从 EP2 IN（示波器/逻辑）或 EP3 IN（频谱）发出，首帧置 `LAB2350_FLAG_TIMESTAMPED` 并附带 `uint64 hw_time_ns`。
3. 主机端点击「连接 USB」即可自动握手并驱动全部视图；`GET_INFO.feature_flags` 的 bit6 声明频谱能力。

本地验证固件侧协议实现：
```bash
gcc -std=c11 -Wall -Wextra -Werror -I firmware/include \
    firmware/src/lab2350_protocol.c tests/firmware_vectors.c -o /tmp/lab2350_vectors
/tmp/lab2350_vectors
# 输出：ALL C FIRMWARE VECTORS PASSED
```

---

## 验证与测试矩阵

| 测试层级 | 覆盖内容 | 结果 |
| --- | --- | --- |
| JS 协议与端到端单测 (`tests/protocol.test.mjs`) | CRC32 向量、跨包拆帧、坏 CRC/坏 Magic 恢复、64 位整数/浮点编解码、RLE16、命令结构体长度、错误帧透传、模拟器完整握手与采集、ESP32 频谱配置/流帧/峰值搜索 | **27/27 通过** |
| DSP 与解码器单测 (`tests/dsp.test.mjs`) | Min/Max 保极值、测量精度、边沿触发、DDS 合成与 12-bit 量化、UART/I²C/SPI 模拟总线、CAN 位填充与 CRC-15 向量、LIN PID/校验、1-Wire Reset/Presence、I²S L/R 有符号 PCM、PS/2 奇校验、PWM 频率/占空比、Manchester 同步字、多采样率自检图案、1M 样本性能基准 | **30/30 通过** |
| 固件 C 侧向量 (`tests/firmware_vectors.c`) | `gcc -Wall -Wextra -Werror` 零警告、CRC32 IEEE 向量、GET_INFO 组帧与 JS 逐字节一致、频谱结构体大小断言 | **全部通过** |
| 浏览器 E2E (`tests/run-ui-tests.py`) | 启动自动连接、回环改频测量、显示开关、CSV/PNG 下载、触发超时容错、UART/I²C/SPI UI 解码与点击高亮、**7 种扩展协议 UI 解码与自检图案切换**、VCD/RAW 模式、任意波手绘上传、预设存取、ESP32 频谱扫描/瀑布/峰值搜索/导出、原始帧收发、命令面板、快捷键、三态外观、无障碍标签、1024px 响应式无溢出、0 未捕获异常、离线单文件启动 | **52/52 通过** |

### 实测性能（Node / Chromium Headless 实测值）

- **1,000,000 点 Min/Max 降采样到 1200 列**：平均 **0.72 ms**
- **1,000,000 点全量自动测量**：平均 **2.12 ms**
- **内置模拟器链路 RTT**：平均 **0.4–0.6 ms**（微任务让出，避免浏览器 4 ms 定时器钳制）
- **单帧 Canvas 渲染命令提交**：亚毫秒级（Chromium GPU 合成异步提交）
- **打包体积**：压缩 JS `app.bundle.js` **156.9 KB**；完全自包含单文件 HTML **264.7 KB**

> 说明：真实硬件在 50 MS/s 连续流下的吞吐上限取决于 USB 控制器类型（RP2350 USB 控制器支持 High-Speed 480 Mb/s，建议固件在 PIO/DMA 层使用双缓冲并开启 RLE16），协议栈已通过 `max_frames`、Credit 计数与 `STREAM_ACK` 为流式连续采集预留流控机制。

---

## 键盘快捷键与操作指南

| 快捷键 | 功能 |
| --- | --- |
| `1` / `2` / `3` / `4` / `5` | 切换：示波器 / 逻辑分析仪 / 频谱分析仪 / 信号发生器 / 协议中心 |
| `Space` | 示波器连续运行 / 停止切换（输入框聚焦时不生效） |
| `T` | 切换到示波器并执行单次触发采集 |
| `A` | 示波器自适应（时基 + 垂直档位） |
| `C` | 显示 / 隐藏测量游标 |
| `⌘K` / `Ctrl+K` | 打开命令面板（含 7 种逻辑自检快捷命令、↑↓ 选择、Enter 执行） |
| `Esc` | 关闭模态框 / 命令面板 |
| 鼠标滚轮（波形上） | 缩放水平时基 / 时间轴 / 频谱扫宽 |
| 鼠标拖拽（旋钮上） | 垂直拖动调节数值（按住 `Shift` 精调，双击复位初始值） |
| 鼠标滚轮（旋钮上） | 按步进增减（`Shift` 加速 10×） |
| `↑` `↓` / `PageUp` `PageDown` / `Home` `End`（旋钮聚焦） | 步进 / 大步进 / 最小 / 最大 |
| `X` | 示波器切换 XY 李萨如模式 |
| 鼠标拖拽（波形上） | 平移波形 / 频谱中心频率（拖动游标附近可单独移动游标） |
| 双击波形 | 自适应显示（频谱恢复 2440 MHz / 100 MHz） |

---

## 目录结构

```text
Lab2350/
├── docs/
│   ├── PROTOCOL.md                 # 完整 USB 协议规范 v1.1
│   └── images/                     # README 实拍截图与架构/帧格式矢量图
├── firmware/
│   ├── include/lab2350_protocol.h  # 固件侧协议常量、packed 结构体与 API
│   ├── src/lab2350_protocol.c      # CRC32、组帧、流式解析器 C 参考实现
│   └── examples/rp2350_skeleton.c  # TinyUSB Vendor 接口集成骨架（含描述符）
├── scripts/
│   ├── build.mjs                   # esbuild 打包（Web 目录 + 离线单文件 HTML）
│   ├── serve.mjs                   # 零依赖 localhost 静态服务器（支持 WebUSB）
│   ├── package.mjs                 # Release zip 打包与 SHA256 校验生成
│   └── capture-screenshots.py      # 一键复现 README 全部实拍截图
├── src/
│   ├── index.html                  # 工作台页面结构（纯 HTML，无框架）
│   ├── styles/{tokens,app}.css     # Apple Pro Instrument 语义令牌与样式
│   ├── assets/icon.svg             # 应用图标
│   └── js/
│       ├── main.js                 # 应用主控、状态绑定、快捷键、持久化
│       ├── protocol/               # constants / codec / commands / client
│       ├── transport/              # WebUSB 传输与全协议虚拟仪器
│       ├── dsp/                    # 降采样、测量、触发、合成、10 协议解码、自检图案
│       └── views/                  # scope / logic / spectrum / generator 渲染器
├── tests/
│   ├── protocol.test.mjs           # 27 项协议与链路单元/集成测试
│   ├── dsp.test.mjs                # 30 项 DSP 与解码测试 + 1M 样本性能基准
│   ├── firmware_vectors.c          # 跨语言一致性 C 测试
│   └── run-ui-tests.py             # 52 项 Playwright 端到端测试
└── package.json
```

---

## License

[MIT](LICENSE) © 2026 Yvonne-OH
