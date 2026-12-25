<div align="center">

<img src="src/assets/icon.svg" width="84" alt="Lab2350 Icon" />

# Lab2350

**基于 RP2350 的三合一虚拟仪器上位机 — 示波器 · 逻辑分析仪 · 信号发生器**

Apple Human Interface Guidelines（Liquid Glass 工具层 / 分层材质 / SF 排版）设计 · 纯前端零运行时依赖 · WebUSB 直连 · 内置全协议虚拟仪器

[![Protocol](https://img.shields.io/badge/USB%20Protocol-v1.0-0A84FF?style=flat-square)](docs/PROTOCOL.md)
[![Tests](https://img.shields.io/badge/Tests-26%20Unit%20%2B%20C%20Vectors%20%2B%2036%20E2E-30D158?style=flat-square)](#-验证与测试矩阵)
[![License](https://img.shields.io/badge/License-MIT-ff9f0a?style=flat-square)](LICENSE)
[![WebUSB](https://img.shields.io/badge/Transport-WebUSB%20%7C%20Simulator-5E5CE6?style=flat-square)](#-快速开始)

[快速开始](#-快速开始) · [功能一览](#-功能特性) · [USB 协议栈](#-usb-协议栈-lab2350-protocol-v10) · [固件对接](#-rp2350-固件对接指南) · [测试与性能](#-验证与测试矩阵) · [Release 下载](https://github.com/Yvonne-OH/Lab2350/releases)

</div>

---

## 亮点速览

- **三合一专业工作台**：双通道 12-bit 示波器（最高 1 MS/s）、8 通道 50 MS/s 逻辑分析仪（RLE16 压缩 + UART / I²C / SPI 实时协议解码）、双通道 9 波形信号发生器（DDS + AM/FM/PM/扫频/突发 + 256 点任意波手绘上传）。
- **Apple 原生设计质感**：严格按 Apple HIG 实现 **Liquid Glass 仅用于工具栏/侧边栏/浮层**、内容层使用分层标准材质；浅/深/跟随系统三套语义色板；弹簧动效、SF Mono 等宽数字、36px/15px 开关与分段选择器、系统级快捷键与 `⌘K` 命令面板。
- **协议栈上下严格统一**：自定义 **Lab2350 USB Protocol v1.0** —— 小端序、16 B 帧头、`LB25` Magic、CRC32-IEEE 校验、Seq 请求-响应关联、超时自动重试、分片/流控 Credit、错误码帧。JS 实现与固件侧 C11 `packed` 结构体经过跨语言测试向量逐字节验证。
- **无需硬件也能完整体验**：内置 `SimulatorTransport` 虚拟仪器，说**同一套二进制帧协议**（解析帧、校验 CRC、返回 ACK/错误帧与 EP2 流帧），支持 **信号发生器 → 示波器 CH1/CH2 信号回环**，一打开页面就是活的真实仪器。
- **性能优先**：Min/Max 包络降采样保留毛刺细节，1,000,000 点降采样到 1200 像素列仅需 **~0.73 ms**；自动测量全量扫描 **~2.18 ms**；esbuild 压缩后整包 JS **仅 ~104 KB**。

---

## 界面实拍

以下截图均由 Playwright 在 Chromium 真机渲染中对运行中的上位机实拍（2× Retina），未使用设计稿或 AI 生图。

### 示波器（深色 / 浅色模式）

| 深色模式（信号回环：CH1 1 kHz 正弦 + CH2 方波） | 浅色模式（Liquid Glass 侧栏） |
| :---: | :---: |
| <img src="docs/images/scope-dark.png" alt="示波器深色界面" /> | <img src="docs/images/scope-light.png" alt="示波器浅色界面" /> |

- **显示**：磷光辉光迹线、10×8 网格（5 细分虚线）、可拖拽游标 C1/C2（实时 `Δt / ΔV`）、触发电平虚线与位置三角标、余辉 Persistence、XY 李萨如模式、滚轮缩放时基、拖拽平移、双击自适应。
- **自动测量**：Vpp / Vmax / Vmin / Vavg / Vrms / 频率 / 周期 / 占空比 / 上升时间（施密特滞回比较 + 10%–90% 边沿插值）。
- **控制**：CH1/CH2 独立开关、V/div 档位、垂直偏移、AC/DC 耦合、1×/10× 探头；触发源/边沿/电平/释抑；AUTO / NORMAL / SINGLE 触发模式；PNG 与 CSV 一键导出。

### 逻辑分析仪与协议解码（Saleae 风格协议气泡）

| UART 解码（D0） | I²C 解码（D1/D2，点选高亮 0x50 WRITE · ACK） |
| :---: | :---: |
| <img src="docs/images/logic-uart-dark.png" alt="逻辑分析仪 UART 解码" /> | <img src="docs/images/logic-i2c-dark.png" alt="逻辑分析仪 I2C 解码" /> |

- 8 通道独立配色波形、可编辑通道标签（如 `UART TX` / `I²C SDA`）、可开关总线值显示、光标 A1/A2 电平指示点。
- 解码气泡直接叠加在对应时序通道上方，**点击气泡或下方数据包表格任意行即可双向定位高亮**。
- 内置 **UART**（波特率/通道可配）、**I²C**（SDA/SCL 通道可配，含 START/STOP/ADDR/READ/WRITE/ACK/NACK）、**SPI**（SCLK/MOSI/MISO/CS 可配）解码器，支持导出 **IEEE 1364 VCD** 与 CSV，传输支持 **RLE16 无损压缩 / RAW** 切换与 HEX 模式触发。

### 信号发生器（AM 调制预览与任意波编辑器）

<img src="docs/images/generator-am-dark.png" alt="信号发生器 AM 调制预览与任意波编辑器" width="100%" />

- 正弦、方波、三角、递增/递减锯齿、直流、噪声、脉冲、**任意波**共 9 种波形；双通道独立频率/幅度/偏置/相位/占空比。
- **AM / FM / PM / 扫频 / 突发** 五种调制方式，本地实时预演调制波形与包络，一键下发 `GEN_SET_MODULATION` 到硬件。
- **任意波形手绘编辑器**：鼠标/触控在画布上自由绘制 256 点波形，自动量化为 12-bit DAC 码（0–4095）并通过 `GEN_SET_ARB` 分片上传至 RP2350，上传后自动切至任意波输出。
- 双通道 DDS 相位同步、本地预设保存/载入（内置双音叠加、时钟脉冲、AM 调制、FM+扫频预设）、急停式全通道关闭。

### 协议中心与 `⌘K` 命令面板

| 协议中心（设备遥测 + 实时帧监视 + 原始帧发送） | 命令面板（模糊搜索 + 键盘执行） |
| :---: | :---: |
| <img src="docs/images/protocol-dark.png" alt="协议中心实时帧控制台" /> | <img src="docs/images/command-palette.png" alt="命令面板" /> |

- **实时帧控制台**：按方向过滤（全部 / 发送 TX / 接收 RX / 数据流 DATA / 异常与链路），展示时间戳、RTT 微秒数与载荷 HEX 摘要，支持导出 JSON 日志。
- **原始命令调试器**：直接输入命令码（如 `0x0003`）和十六进制 Payload（如 `78 56 34 12`）发送帧，适合联调新固件命令与验证错误处理。
- **设备健康遥测**：序列号、固件/协议版本、ADC/DAC 位数、最大采样率与记录深度、链路平均/峰值 RTT、收发帧统计与 CRC 错误数、核心温度与运行时长。

---

## 快速开始

### 方式 A：零安装离线体验（最快，支持 macOS / Windows / Linux）

1. 前往 [Releases](https://github.com/Yvonne-OH/Lab2350/releases) 下载 `Lab2350-1.0.0-standalone.html`。
2. 双击用 Chrome / Edge 打开（单文件已内联全部 CSS/JS/图标，**离线可用**）。
3. 页面会自动连接内置**虚拟仪器**并开启信号回环：在「信号发生器」里改频率/波形，切回「示波器」即可看到 CH1 同步变化；切到「逻辑分析仪」可看到 UART / I²C / SPI 混合总线解码。

> 提示：`file://` 直接双击模式完美支持虚拟仪器。若要连接真实 USB 硬件，请使用方式 B（`http://localhost` 或 `https://` 安全上下文 + WebUSB）。

### 方式 B：连接真实 RP2350 硬件（WebUSB）

WebUSB 需要 **Chromium 内核浏览器（Chrome / Edge / Brave / Arc）** 和 **安全上下文（localhost 或 HTTPS）**。

```bash
# 克隆仓库后无需安装依赖即可启动本地服务器
git clone https://github.com/Yvonne-OH/Lab2350.git
cd Lab2350
npm run build        # 首次或修改源码后构建（需要 npm install）
node scripts/serve.mjs
# 浏览器打开 http://127.0.0.1:4173/ 或 http://127.0.0.1:4173/dist/Lab2350/index.html
```

或者使用 Release 的 `Lab2350-1.0.0-web.zip`：解压后在解压目录运行 `python3 -m http.server 8080` 并访问 `http://localhost:8080`。

连接步骤：
1. 将刷入 Lab2350 协议固件的 RP2350 通过 USB 数据线连接到电脑（macOS/Linux 若提示权限问题见下文）。
2. 点击右上角或左侧「连接 USB」，在浏览器弹出的设备选择框中选中 **Lab2350**（VID `0x2E8A`, PID `0x2350`）。
3. 断连后插回可直接重连；所有未捕获异常都有 Toast 提示与帧级日志记录。

Linux udev 权限规则示例（`/etc/udev/rules.d/99-lab2350.rules`）：
```udev
SUBSYSTEM=="usb", ATTR{idVendor}=="2e8a", ATTR{idProduct}=="2350", MODE="0666"
```

### 方式 C：从源码开发与构建

```bash
npm install          # 仅构建需要 devDependency esbuild；运行时代码零依赖
npm run dev          # 本地静态服务器 http://127.0.0.1:4173
npm run build        # 生成 src/app.bundle.js、dist/Lab2350/、dist/Lab2350-standalone.html
npm test             # Node 原生测试：协议编解码 + DSP + 解码器 + 性能基准
npm run package      # 生成 Release zip / standalone HTML 与 SHA256 校验清单
npm run test:ui      # Playwright 端到端测试（需 Python playwright 环境，36 项）
```

---

## 系统架构

<img src="docs/images/architecture.png" alt="Lab2350 分层系统架构" width="100%" />

| 层级 | 模块 | 关键职责 |
| --- | --- | --- |
| 表现层 | `src/js/views/{scope,logic,generator}.js` + `main.js` | HiDPI Canvas 渲染、交互手势、参数面板、命令面板、Toast 通知 |
| DSP 引擎 | `src/js/dsp/{decimate,measure,trigger,waveform,decoder}.js` | 纯函数实现降采样、自动测量、触发搜索、波形合成、UART/I²C/SPI 解码、VCD 导出 |
| 协议层 | `src/js/protocol/{constants,codec,commands,client}.js` | 帧编解码、流式拆包与重同步、CRC32、结构化命令构造与响应解析、请求关联与流分发 |
| 传输层 | `src/js/transport/{usb,simulator}.js` | 统一 `connect/disconnect/send/onReceive` 接口：真实 WebUSB 与虚拟仪器热插拔替换 |
| 固件参考 | `firmware/include/lab2350_protocol.h`、`firmware/src/lab2350_protocol.c`、`firmware/examples/rp2350_skeleton.c` | C11 协议头文件/流式解析器/跨语言向量测试、TinyUSB 集成骨架 |

---

## USB 协议栈：Lab2350 Protocol v1.0

完整规范文档：**[docs/PROTOCOL.md](docs/PROTOCOL.md)**（包含全部命令码、载荷偏移表、错误码、流控算法与测试向量）。

### 帧结构

<img src="docs/images/protocol-frame.png" alt="Lab2350 帧格式" width="100%" />

### USB 接口与端点规划

- **VID / PID**：`0x2E8A`（树莓派 VID） / `0x2350`
- **USB 接口**：Vendor Specific Class `0xFF` / SubClass `0x01` / Protocol `0x00`

| 端点 | 地址 | 类型 | 方向 | 用途 |
| --- | --- | --- | --- | --- |
| EP0 | — | Control | 双向 | USB 标准控制 / 固件厂商控制请求 |
| EP1 OUT | `0x01` | Bulk | Host → Device | 命令帧下发、任意波形分片上传（HS 512 B / FS 64 B） |
| EP1 IN | `0x81` | Bulk | Device → Host | 命令响应、ACK、错误码帧（`cmd \| 0x8000`） |
| EP2 IN | `0x82` | Bulk | Device → Host | 采集数据流：`0x9000` 示波器流、`0x9001` 逻辑分析仪流 |

### 命令分组速查

| 分组 | 代表命令 | 说明 |
| --- | --- | --- |
| 系统 `0x00xx` | `GET_INFO` `GET_CAPABILITIES` `SET_MODE` `PING` `GET_STATUS` `SET_TIMEBASE` `RESET` | 链路握手、能力协商、运行状态与温度查询 |
| 示波器 `0x01xx` | `SCOPE_CONFIGURE` `SCOPE_SET_TRIGGER` `SCOPE_ARM` `SCOPE_FORCE` `SCOPE_ABORT` `SCOPE_GET_BLOCK` `SCOPE_STREAM_START/STOP` | 2 通道 12-bit ADC 采集、预触发缓冲、AUTO/NORMAL/SINGLE 触发 |
| 逻辑 `0x02xx` | `LOGIC_CONFIGURE` `LOGIC_SET_TRIGGER` `LOGIC_ARM` `LOGIC_GET_BLOCK` `LOGIC_STREAM_START/STOP` | 8 通道并行采样、并行掩码触发、RAW / RLE16 编码 |
| 信号源 `0x03xx` | `GEN_CONFIGURE` `GEN_ENABLE` `GEN_DISABLE` `GEN_SET_ARB` `GEN_SET_MODULATION` `GEN_SYNC_PHASE` `GEN_GET_STATE` | 双通道 DDS 参数、12-bit 任意波上传、调制与相位同步 |
| 流控与诊断 `0x04xx` | `STREAM_ACK` `STREAM_ABORT` `GET_DIAGNOSTICS` `SET_LED` | 信用（Credit）流量补充、丢弃/超时计数、板载 LED 控制 |
| 固件升级 `0x05xx` | `DFU_ENTER` | 预留进入 USB BootROM DFU 模式入口（示例模拟器返回 `NOT_IMPLEMENTED`） |

### 可靠性设计

1. **流式解析与错位重同步**：`FrameParser` 跨任意 USB 包边界缓冲字节流；Magic 不匹配时逐字节滑窗重同步；CRC32 失败丢弃帧头并触发重新对齐，错误计数实时展示在侧边栏。
2. **请求-响应严格关联**：主机维护递增 `seq`（`uint16` 回绕）与按命令码匹配的 `pending` 队列，响应以 `cmd | 0x8000` 返回；非重入请求带超时（默认 1200 ms）与最多 1 次自动重试（超时可重试，业务错误码立即抛出）。
3. **错误帧协议**：`FLAGS.ERROR (0x08)` 置位时 Payload 为 `uint16 error_code, uint16 failed_cmd, uint32 detail`（8 B），错误码包括 `BAD_LENGTH / BAD_CRC / UNSUPPORTED_CMD / INVALID_STATE / BUSY / OVERRUN / TIMEOUT / BAD_PARAM` 等。
4. **跨语言一致性验证**：仓库提供 `tests/firmware_vectors.c`，用 gcc 编译固件 C 参考实现校验帧字节、CRC32 与结构体 `sizeof`，与 Node 测试中的 JS 编解码输出逐字节比对一致。

---

## RP2350 固件对接指南

仓库的 `firmware/` 目录提供了**可直接集成的 C11 协议栈参考实现**与 **TinyUSB 固件集成骨架**（`rp2350_skeleton.c` 中采集与 DAC 输出的硬件钩子标记了 `TODO`，需按你的具体模拟前端/ADC/DAC 电路实现，并非开箱即刷的完整固件镜像）。

### 硬件资源建议映射

| 子系统 | 建议 RP2350 实现方式 | 说明 |
| --- | --- | --- |
| 示波器模拟采集 | RP2350 内置 SAR ADC（12-bit）或外接高速 ADC + PIO/SPI DMA | 片内 ADC 最高 1 MS/s，配合外部运放 + 分压/衰减网络实现 ±2~±20 V 输入 |
| 触发 | 模拟比较器 / PIO 边沿检测 + 预触发环形缓冲 | 协议支持 `pre_trigger_samples`（建议环形缓冲深度的 30–50%） |
| 逻辑分析仪 | PIO 状态机并行采样 GPIO 0–7 @ 最高 50 MS/s，DMA 写入 RAM / PSRAM | 开启 RLE16 压缩可显著降低 USB 带宽占用 |
| 信号发生器 | PIO 驱动 12-bit R-2R 梯形 DAC 或 SPI DAC（MCP4922 / DAC8552 等），DDS 相位累加器 | `GEN_SET_ARB` 支持分片写入，主机自动按 128 点/帧打包 |
| 外部存储 | QSPI PSRAM（RP2350B 推荐 8 MB） | 用于深存储逻辑采样与波形缓存，对应 `InfoPayload.psram_bytes` |
| USB 设备 | Pico SDK 自带 TinyUSB Vendor Interface（Bulk 双缓冲 512 B） | 端点映射见 `rp2350_skeleton.c` 顶部宏定义 |

### 集成步骤

1. 将 `firmware/include/lab2350_protocol.h` 与 `firmware/src/lab2350_protocol.c` 加入你的 Pico SDK CMake 工程。
2. 参考 `firmware/examples/rp2350_skeleton.c` 实现 TinyUSB Vendor 端点回调：
   - 收到 EP1 OUT 字节流 → 送入 `lab2350_parser_push()` 逐字节流式解析（CRC 与重同步已在 C 中实现）。
   - 收到完整命令帧 → 填充 `lab2350_msg_t` 按命令分发，响应通过 `lab2350_encode_frame()` 组帧从 EP1 IN 发出。
   - 采集流就绪 → 组帧 `STREAM_ID.SCOPE` (`0x9000`) / `STREAM_ID.LOGIC` (`0x9001`) 从 EP2 IN 发出，首帧置 `LAB2350_FLAG_TIMESTAMPED` 并在 Payload 头部附加 `uint64 hw_time_ns`。
3. 主机端点击「连接 USB」即可自动完成 `GET_INFO` 与 `GET_CAPABILITIES` 握手并驱动全部视图。

### 在本地验证固件侧协议实现

```bash
gcc -std=c11 -Wall -Wextra -Werror -I firmware/include \
    firmware/src/lab2350_protocol.c tests/firmware_vectors.c -o /tmp/lab2350_vectors
/tmp/lab2350_vectors
# 输出：PASS CRC32 IEEE vector / PASS GET_INFO frame / ... ALL C FIRMWARE VECTORS PASSED
```

---

## 验证与测试矩阵

本项目经过自动化单元测试、跨语言编译测试与真实浏览器端到端测试三重验证：

| 测试层级 | 覆盖内容 | 结果 |
| --- | --- | --- |
| JS 协议与端到端单测 (`tests/protocol.test.mjs`) | CRC32 标准向量、跨包拆帧、坏 CRC/坏 Magic 恢复、64 位整数/浮点编解码、RLE16 解码、命令结构体长度、错误帧透传（BAD_PARAM / UNSUPPORTED_CMD）、模拟器完整握手与采集 | **全部通过** |
| DSP 与解码器单测 (`tests/dsp.test.mjs`) | Min/Max 降采样保极值、移动平均、测量精度、边沿触发、正弦/方波/脉冲合成、12-bit 量化、UART/I²C/SPI 模拟总线解码、VCD 导出、1M 样本性能基准 | **26/26 通过** |
| 固件 C 侧向量 (`tests/firmware_vectors.c`) | `gcc -Wall -Wextra -Werror` 零警告编译、CRC32 IEEE 向量、GET_INFO 组帧与 JS 向量逐字节一致、负向解析、packed 结构体大小 | **全部通过** |
| 浏览器 E2E (`tests/run-ui-tests.py`) | 启动自动连接、协议握手解析、信号源→示波器回环改频测量、显示开关、CSV/PNG 下载、触发超时容错、UART/I²C/SPI UI 解码与点击高亮、VCD/RAW 模式、任意波手绘上传、预设存取、原始帧收发与错误码、命令面板键盘执行、快捷键、三态外观、按钮无障碍标签、1024px 响应式无横向溢出、0 未捕获异常、离线单文件启动 | **36/36 通过** |

### 实测性能（Node / Chromium Headless 实测值）

- **1,000,000 点 Min/Max 降采样到 1200 列**：平均 **0.73 ms**
- **1,000,000 点全量自动测量（极值/均值/RMS/过零周期/上升时间）**：平均 **2.18 ms**
- **内置模拟器链路 RTT**：平均 **~0.55 ms**（虚拟仪器控制面微任务让出，避免浏览器 4 ms 定时器钳制）
- **单帧 Canvas 渲染命令提交**：亚毫秒级（Chromium GPU 合成异步提交）
- **打包体积**：压缩 JS `app.bundle.js` **~103.6 KB**；完全自包含单文件 HTML **~185 KB**

> 说明：真实硬件在 50 MS/s 连续流下的吞吐上限取决于 USB 控制器类型（RP2350 USB 控制器支持 High-Speed 480 Mb/s，建议固件在 PIO/DMA 层使用双缓冲并开启 RLE16），协议栈已通过 `max_frames`、Credit 计数与 `STREAM_ACK` 为流式连续采集预留流控机制。

---

## 键盘快捷键与操作指南

| 快捷键 | 功能 |
| --- | --- |
| `1` / `2` / `3` / `4` | 切换：示波器 / 逻辑分析仪 / 信号发生器 / 协议中心 |
| `Space` | 示波器连续运行 / 停止切换（输入框聚焦时不生效） |
| `T` | 切换到示波器并执行单次触发采集 |
| `A` | 示波器自适应（时基 + 垂直档位） |
| `C` | 显示 / 隐藏测量游标 |
| `⌘K` / `Ctrl+K` | 打开命令面板（支持模糊过滤、↑↓ 选择、Enter 执行） |
| `Esc` | 关闭模态框 / 命令面板 |
| 鼠标滚轮（波形上） | 缩放水平时基 / 时间轴 |
| 鼠标拖拽（波形上） | 平移波形（拖动游标附近位置可单独移动游标） |
| 双击波形 | 自适应显示 |

---

## 目录结构

```text
Lab2350/
├── docs/
│   ├── PROTOCOL.md                 # 完整 USB 协议规范 v1.0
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
│   ├── styles/{tokens,app}.css     # Apple HIG 语义令牌 + Liquid Glass 样式
│   ├── assets/icon.svg             # 应用图标
│   └── js/
│       ├── main.js                 # 应用主控、状态绑定、快捷键、持久化
│       ├── protocol/               # constants / codec / commands / client
│       ├── transport/              # WebUSB 传输与全协议虚拟仪器
│       ├── dsp/                    # 降采样、测量、触发、合成、协议解码
│       └── views/                  # scope / logic / generator Canvas 渲染器
├── tests/
│   ├── protocol.test.mjs           # 协议与链路单元/集成测试
│   ├── dsp.test.mjs                # DSP 与解码测试 + 1M 样本性能基准
│   ├── firmware_vectors.c          # 跨语言一致性 C 测试
│   └── run-ui-tests.py             # 36 项 Playwright 端到端测试
└── package.json
```

---

## License

[MIT](LICENSE) © 2026 Yvonne-OH
