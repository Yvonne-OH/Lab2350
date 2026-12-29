> 当前分支请先读 [1.02 运行、板型、测试与恢复](Native-1.02.md)。以下保留历史说明或通用协议，硬件能力以握手结果为准。

# Lab2350 USB 协议栈规范 v1.1

> 上位机（Host，运行于浏览器 / 桌面端）与 RP2350 主控 + ESP32 频谱协处理器（Device）之间的完整通信协议。
> 所有多字节整数均为 **小端序（Little-Endian）**，浮点数遵循 IEEE-754 binary32。
> 本文档与 `src/js/protocol/`（JavaScript 实现）及 `firmware/`（C 参考实现）严格一一对应，并附跨语言测试向量。
> v1.1 新增 EP3 ESP32 频谱流与 `0x06xx` 频谱命令组，帧头与其余命令保持向后兼容。

---

## 1. 设计目标

| 目标 | 设计取舍 |
| --- | --- |
| 低延迟控制 | 独立 Bulk 控制端点，命令–响应 RTT 目标 < 2 ms（USB HS） |
| 高吞吐采集 | 独立 Bulk 流端点 + 信用点流控，避免控制帧队头阻塞 |
| 数据完整性 | 每帧 CRC32 + 单调序列号 + 块级重传 |
| 可演进 | 6 位版本字段 + 能力协商（GET_CAPABILITIES），新增命令向后兼容 |
| 易实现 | 固定 16 字节帧头，无变长整数，无内存对齐填充，C/JS 均可零拷贝解析 |
| 多芯片协同 | RP2350 统一 USB 枚举，ESP32 频谱协处理器通过独立 EP3 流式上报 FFT 结果 |

---

## 2. USB 层

### 2.1 设备与接口描述符

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `bcdUSB` | `0x0200` | USB 2.0，支持 High-Speed（480 Mbps）与 Full-Speed 回退 |
| `idVendor` | `0x2E8A` | Raspberry Pi Ltd.（官方 RP2350 开发板 VID；DIY 可改） |
| `idProduct` | `0x2350` | Lab2350 四仪器平台（WebUSB 过滤器使用此组合） |
| `bDeviceClass` | `0x00` | 类定义在接口层 |
| `iManufacturer` | `"Lab2350"` | |
| `iProduct` | `"Lab2350 Instrument"` | |
| `iSerialNumber` | 16 字节芯片唯一 ID 的十六进制 | 用于多设备区分 |

接口 0（Vendor-Specific Interface）：

| 字段 | 值 |
| --- | --- |
| `bInterfaceNumber` | `0` |
| `bInterfaceClass` | `0xFF`（Vendor Specific） |
| `bInterfaceSubClass` | `0x01` |
| `bInterfaceProtocol` | `0x00` |
| `bNumEndpoints` | `4` |

| 端点 | 方向 | 类型 | HS 包长 | FS 包长 | 用途 |
| --- | --- | --- | --- | --- | --- |
| `EP0` | IN/OUT | Control | 64 | 64 | 标准请求 + 厂商控制请求 |
| `EP1 OUT` | OUT | Bulk | 512 | 64 | 主机命令、任意波形分片、频谱配置 |
| `EP1 IN` | IN | Bulk | 512 | 64 | 命令响应、状态、诊断、峰值列表 |
| `EP2 IN` | IN | Bulk | 512 | 64 | 采集数据流（示波器 / 逻辑分析仪） |
| `EP3 IN` | IN | Bulk | 512 | 64 | ESP32 频谱数据流（v1.1 新增） |

> USB 高带宽端点推荐最大包长 512 B；一帧最大 1024 B 载荷（即 HS 下 2 个 USB 包 / 帧），Host 侧按 `maxPacketSize` 自动重组。

### 2.2 厂商控制请求（EP0，可选但推荐）

`bmRequestType = 0x40`（Host→Device, Vendor, Interface）或 `0xC0`（Device→Host）：

| `bRequest` | 名称 | `wValue` | `wIndex` | 说明 |
| --- | --- | --- | --- | --- |
| `0x01` | `GET_PROTOCOL_VERSION` | 0 | 0 | 返回 `uint16` = `0x0101` |
| `0x02` | `SET_INTERFACE_MODE` | mode | 0 | 独占模式切换（见 §5.2），切换时中止未完成流 |
| `0x03` | `ABORT_ALL_TRANSFERS` | 0 | 0 | 清空 EP1/EP2 FIFO 与 DMA 描述符 |
| `0x04` | `GET_USB_STATS` | 0 | 0 | 返回过载/丢包/USB 错误计数 |

EP0 请求用于快速、同步的硬件控制；常规业务统一走 EP1 Bulk 帧协议。

---

## 3. 帧格式

### 3.1 通用帧（EP1 IN/OUT、EP2 IN 与 EP3 IN 共用）

```
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                       magic = 0x4C423235                        |  "LB25"
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|             seq               | version |    flags    |  cmd    |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                         payload_length                          |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                          reserved (0)                           |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    payload[0 .. length-1]                       |
|                             ...                                 |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                       crc32 (IEEE 802.3)                        |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

| 偏移 | 长度 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | 4 | `magic` | 固定 `0x4C423235`（小端字节序列 `35 32 42 4C`） |
| 4 | 2 | `seq` | 发送方向独立单调递增序号，模 65536 回绕 |
| 6 | 1 | `version` | 协议版本，当前 `0x01` |
| 7 | 1 | `flags` | 见 §3.2 |
| 8 | 2 | `cmd` | 命令码 / 响应码，见 §5 |
| 10 | 4 | `length` | 载荷字节数，`0 ≤ length ≤ 65536` |
| 14 | 2 | `reserved` | 必须为 `0`，接收端忽略 |
| 16 | `length` | `payload` | 命令参数 / 响应数据 / 采样数据 |
| `16+length` | 4 | `crc32` | 对偏移 `0 .. 16+length-1` 计算 CRC32-IEEE |

**CRC32 参数**：多项式 `0xEDB88320`（反射形式），初值 `0xFFFFFFFF`，结果异或 `0xFFFFFFFF`。
接收端校验失败必须丢弃该帧并递增 `crc_error_count`，不得向 Host 发送 NACK（避免错误风暴），由 Host 超时或序列号缺口触发恢复。

### 3.2 flags 位定义

| 位 | 掩码 | 名称 | 含义 |
| --- | --- | --- | --- |
| 0 | `0x01` | `FRAG_FIRST` | 多帧载荷的首片（任意波形大表上传） |
| 1 | `0x02` | `FRAG_LAST` | 多帧载荷的末片 |
| 2 | `0x04` | `ACK_REQ` | 要求接收方尽快回复 `STREAM_ACK` |
| 3 | `0x08` | `ERROR` | 响应为错误帧，载荷为 `ErrorPayload` |
| 4 | `0x10` | `STREAM` | 该帧属于采集数据流（EP2 / EP3） |
| 5 | `0x20` | `TIMESTAMPED` | 载荷前 8 字节为 `uint64 hw_time_ns`（首采样点硬件时间戳） |
| 6 | `0x40` | `END` | 数据流末帧标记（模拟器与固件用于结束一次块传输） |
| 7 | `0x80` | `RESERVED` | 保留，须为 0 |

单帧消息同时置 `FRAG_FIRST | FRAG_LAST`（`0x03`）。

### 3.3 分片与重组

- 最大单帧载荷 `65536` 字节；EP1 上单次 USB 传输可跨越多个 USB 包，由 TinyUSB 重组后一次交付。
- 多帧载荷（例如 64k 点任意波形 = 128 KiB）按 `FRAG_FIRST` → 中间片 → `FRAG_LAST` 顺序发送，所有片共用同一 `cmd` 与 `seq` 基值（中间片 `seq` 逐帧 +1）。
- 接收端按 `(cmd, seq_base)` 分配重组缓冲，超 30 s 未收齐则释放并回报 `ERR_TIMEOUT`。

---

## 4. 命令与响应约定

- 请求码：`0x0001 ~ 0x06FF`
- 成功响应码：`请求码 | 0x8000`，`flags.ERROR = 0`
- 失败响应码：`请求码 | 0x8000`，`flags.ERROR = 1`，载荷为 `ErrorPayload`
- 数据流帧（EP2 IN / EP3 IN）：`cmd = 0x9000 | stream_id`，其中
  - `0x9000` = 示波器 ADC 流（EP2）
  - `0x9001` = 逻辑分析仪流（EP2）
  - `0x9002` = 信号发生器回读/监控流（EP2）
  - `0x9003` = ESP32 频谱 FFT 流（EP3，v1.1 新增）

### 4.1 错误载荷 `ErrorPayload`（8 B）

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | `uint16` | `error_code`（见 §6） |
| 2 | `uint16` | `failed_cmd` |
| 4 | `uint32` | `detail`（附加信息，如期望/实际长度） |

### 4.2 通用时间戳

`hw_time_ns`：`uint64`，RP2350 上电后单调递增的硬件纳秒计数器（由 150 MHz 定时器 + 分频/插值得到），Host 首次通过 `GET_INFO` 或 `SET_TIMEBASE` 建立 `host_epoch ↔ hw_time_ns` 映射，用于将多通道、多设备数据对齐到统一时间轴。

---

## 5. 命令集

### 5.1 系统类（0x00xx）

| 码 | 名称 | 请求载荷 | 响应载荷 |
| --- | --- | --- | --- |
| `0x0001` | `GET_INFO` | 空 | `InfoPayload`（64 B，见 §5.7） |
| `0x0002` | `SET_MODE` | `ModePayload`（4 B） | 空 |
| `0x0003` | `PING` | `{uint32 nonce}` | `{uint32 nonce, uint32 uptime_ms}` |
| `0x0004` | `GET_STATUS` | 空 | `StatusPayload`（32 B） |
| `0x0005` | `RESET` | 空 | 无响应，设备重新枚举 |
| `0x0006` | `SET_TIMEBASE` | `{uint64 host_epoch_ns}` | `{uint64 hw_time_ns}` |
| `0x0007` | `GET_CAPABILITIES` | 空 | `CapabilitiesPayload`（48 B） |

`ModePayload`: `uint8 mode`（`0=IDLE, 1=SCOPE, 2=LOGIC, 3=GEN, 4=COMBINED, 5=SPECTRUM`）, `uint8 reserved[3]`。

### 5.2 示波器类（0x01xx）

| 码 | 名称 | 请求载荷 | 响应载荷 |
| --- | --- | --- | --- |
| `0x0101` | `SCOPE_CONFIGURE` | `ScopeConfigPayload`（36 B） | `{uint64 hw_time_ns, uint32 actual_sample_rate, uint16 record_length, uint16 reserved}` |
| `0x0102` | `SCOPE_ARM` | `{uint32 timeout_ms}` | `{uint64 armed_at_ns}` |
| `0x0103` | `SCOPE_FORCE` | 空 | `{uint64 captured_at_ns}` |
| `0x0104` | `SCOPE_ABORT` | 空 | 空 |
| `0x0105` | `SCOPE_SET_TRIGGER` | `ScopeTriggerPayload`（16 B） | 空 |
| `0x0106` | `SCOPE_GET_BLOCK` | `{uint32 block_index, uint16 channel_mask, uint16 max_frames}` | EP2 流帧（直到 `END` 标志） |
| `0x0107` | `SCOPE_STREAM_START` | `{uint32 sample_rate, uint16 channel_mask, uint16 frame_samples, uint32 credits}` | `{uint64 hw_time_ns, uint32 actual_sample_rate}` |
| `0x0108` | `SCOPE_STREAM_STOP` | 空 | `{uint32 samples_delivered, uint32 samples_dropped}` |

`ScopeConfigPayload`（36 B）：

| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | `uint32` | `sample_rate` | 采样率（S/s），范围 `1k ~ 1M` |
| 4 | `uint32` | `record_length` | 每通道采样点数，最多 `262144` |
| 8 | `uint16` | `channel_mask` | bit0=CH1, bit1=CH2 |
| 10 | `uint8` | `coupling` | 每通道 2 bit：`0=DC, 1=AC` |
| 11 | `uint8` | `range` | 每通道 2 bit 档位 `rangeIdx`：`0=0.5 V/div, 1=1 V/div, 2=2 V/div, 3=5 V/div` |
| 12 | `uint32` | `pre_trigger_samples` | 触发前保留点数 |
| 16 | `uint8` | `trigger_mode` | `0=AUTO, 1=NORMAL, 2=SINGLE` |
| 17 | `uint8` | `trigger_source` | `0=CH1, 1=CH2, 2=EXT` |
| 18 | `uint8` | `trigger_slope` | `0=RISING, 1=FALLING, 2=BOTH` |
| 19 | `uint8` | `flags` | bit0=peak_detect, bit1=50ohm_term |
| 20 | `float32` | `trigger_level` | 触发电平（伏特） |
| 24 | `uint32` | `holdoff_ns` | 触发释抑时间 |
| 28 | `uint16` | `probe_attenuation_x10` | 每通道 1 bit：1=10× 探头 |
| 30 | `uint8[6]` | `reserved` | 6 字节保留（填 0） |

`ScopeTriggerPayload`（16 B）：`uint8 mode, source, slope, flags; float32 level; uint32 holdoff_ns; uint32 pre_trigger_samples`。

**ADC 载荷编码**：`uint16_t` 小端，范围 `0..4095`（12-bit 无符号原始码），按通道号升序交错排列。
例如 `channel_mask = 0x03` 时，每 4 字节对应一个时间点：`[CH1_lo, CH1_hi, CH2_lo, CH2_hi]`。
电压换算：`V = (raw - 2048) / 4095 * full_scale_range * (probe10x ? 10 : 1)`。8 格垂直显示对应满量程峰峰值 `full_scale_range`：`rangeIdx=0/1/2/3` 分别对应 `[4, 8, 16, 40] V`（即 0.5 / 1 / 2 / 5 V/div，输入满量程 ±2 / ±4 / ±8 / ±20 V）。AC 耦合由主机端减去窗口均值实现。

### 5.3 逻辑分析仪类（0x02xx）

| 码 | 名称 | 请求载荷 | 响应载荷 |
| --- | --- | --- | --- |
| `0x0201` | `LOGIC_CONFIGURE` | `LogicConfigPayload`（24 B） | `{uint64 hw_time_ns, uint32 actual_sample_rate}` |
| `0x0202` | `LOGIC_ARM` | `{uint32 timeout_ms}` | `{uint64 armed_at_ns}` |
| `0x0203` | `LOGIC_FORCE` | 空 | `{uint64 captured_at_ns}` |
| `0x0204` | `LOGIC_ABORT` | 空 | 空 |
| `0x0205` | `LOGIC_SET_TRIGGER` | `LogicTriggerPayload`（12 B） | 空 |
| `0x0206` | `LOGIC_GET_BLOCK` | `{uint32 block_index, uint8 encoding, uint8 reserved[3]}` | EP2 流帧 |
| `0x0207` | `LOGIC_STREAM_START` | `{uint32 sample_rate, uint8 channel_mask, uint8 encoding, uint16 frame_samples, uint32 credits}` | `{uint64 hw_time_ns, uint32 actual_sample_rate}` |
| `0x0208` | `LOGIC_STREAM_STOP` | 空 | `{uint32 samples_delivered, uint32 samples_dropped}` |

`LogicConfigPayload`（24 B）：

| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | `uint32` | `sample_rate` | `1k ~ 50M` S/s（PIO 状态机） |
| 4 | `uint32` | `record_length` | 每通道采样点数，最多 `8388608`（8 M） |
| 8 | `uint8` | `channel_mask` | D0..D7 |
| 9 | `uint8` | `encoding` | `0=RAW, 1=RLE16` |
| 10 | `uint8` | `trigger_mode` | `0=AUTO, 1=NORMAL, 2=SINGLE` |
| 11 | `uint8` | `unused` | |
| 12 | `uint32` | `pre_trigger_samples` | |
| 16 | `uint8` | `pattern` | 并行触发模式值 |
| 17 | `uint8` | `mask` | 并行触发比较掩码 |
| 18 | `uint8` | `edge_mask` | 边沿触发使能位掩码 |
| 19 | `uint8` | `edge_type` | `0=RISING, 1=FALLING, 2=EITHER` |
| 20 | `uint32` | `reserved` | |

`LogicTriggerPayload`（12 B）：`uint8 mode, pattern, mask, edge_mask, edge_type, reserved[3]; uint32 pre_trigger_samples`。

**逻辑载荷编码**：

- `RAW (0)`：每采样 1 字节，bit `i` = 通道 `Di` 电平（0/1）。
- `RLE16 (1)`：每个游程 3 字节 `[uint16 run_length (1..65535)][uint8 mask]`；末尾游程可不足 65535。适用于安静总线，压缩率通常 > 20×。

主机侧逻辑解码栈完全基于上述 8 路打包电平样本，不依赖固件特定协议：支持 UART、I²C、SPI、CAN 2.0A/B（位填充 + CRC-15）、LIN 2.x（PID 奇偶 + 增强/经典校验）、1-Wire（Reset/Presence + ROM/功能命令）、I²S（Philips 标准 1 BCLK 延迟 + 有符号 PCM）、PS/2（奇校验 + 键码）、PWM（频率/占空比）、Manchester（IEEE 802.3）共 10 种协议。虚拟仪器提供对应自检图案，便于无硬件验证。

### 5.4 信号发生器类（0x03xx）

| 码 | 名称 | 请求载荷 | 响应载荷 |
| --- | --- | --- | --- |
| `0x0301` | `GEN_CONFIGURE` | `GenConfigPayload`（28 B） | 空 |
| `0x0302` | `GEN_ENABLE` | `{uint8 channel_mask}` | `{uint8 active_mask}` |
| `0x0303` | `GEN_DISABLE` | `{uint8 channel_mask}` | `{uint8 active_mask}` |
| `0x0304` | `GEN_SET_ARB` | `ArbChunkPayload`（变长，支持分片） | 空 |
| `0x0305` | `GEN_SET_MODULATION` | `ModPayload`（24 B） | 空 |
| `0x0306` | `GEN_SYNC_PHASE` | `{uint8 channel_mask}` | 空 |
| `0x0307` | `GEN_GET_STATE` | 空 | `GenStatePayload`（32 B） |

`GenConfigPayload`（28 B）：

| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | `uint8` | `channel` | `0=CH1, 1=CH2` |
| 1 | `uint8` | `waveform` | `0=SINE, 1=SQUARE, 2=TRIANGLE, 3=RAMP_UP, 4=RAMP_DOWN, 5=DC, 6=NOISE, 7=ARB, 8=PULSE` |
| 2 | `uint8` | `flags` | bit0=phase_reset, bit1=50ohm, bit2=burst_enable |
| 3 | `uint8` | `reserved` | |
| 4 | `float32` | `frequency_hz` | `0.001 ~ 10,000,000` Hz |
| 8 | `float32` | `amplitude_vpp` | `0.0 ~ 10.0` V |
| 12 | `float32` | `offset_v` | `-5.0 ~ +5.0` V |
| 16 | `float32` | `phase_deg` | `0 ~ 360` ° |
| 20 | `float32` | `duty` | `0.01 ~ 0.99`（方波 / 脉冲） |
| 24 | `uint32` | `arb_length` | 任意波形表长度（点），最多 `65536` |

`ArbChunkPayload`：

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | `uint8` | `channel` |
| 1 | `uint8` | `reserved` |
| 2 | `uint16` | `total_points` |
| 4 | `uint16` | `offset_points` |
| 6 | `uint16` | `chunk_points` |
| 8 | `uint8[chunk_points*2]` | `int16` 采样点（`0..4095` 对应 `-full_scale..+full_scale`） |

`ModPayload`（24 B）：`uint8 channel, mod_type (0=NONE,1=AM,2=FM,3=PM,4=SWEEP,5=BURST), reserved[2]; float32 mod_freq_hz, mod_depth_or_dev, sweep_start_hz, sweep_stop_hz, uint32 burst_cycles`。

### 5.5 流控与诊断类（0x04xx）

| 码 | 名称 | 请求载荷 | 响应载荷 |
| --- | --- | --- | --- |
| `0x0401` | `STREAM_ACK` | `StreamAckPayload`（10 B） | 空（仅当 `ACK_REQ` 时回复） |
| `0x0402` | `STREAM_ABORT` | 空 | 空 |
| `0x0403` | `GET_DIAGNOSTICS` | 空 | `DiagnosticsPayload`（40 B） |
| `0x0404` | `SET_LED` | `{uint8 mode, brightness; uint16 rgb565; uint32 blink_ms}` | 空 |

`StreamAckPayload`（10 B）：`uint16 last_seq, uint32 credits, uint32 resume_seq`。
- `credits`：主机新增可接收的数据帧数；设备每发一帧扣 1，扣至 0 暂停发送。
- `resume_seq`：`0xFFFFFFFF` 表示无需重传；否则设备从该序号重发（要求设备保留最近一个数据块于 PSRAM）。

### 5.6 ESP32 频谱分析仪类（0x06xx，v1.1 新增）

RP2350 作为 USB 主控统一枚举；ESP32 通过 UART/SPI 链路接收扫描配置，完成 2.4 GHz ISM 频段 FFT 后把功率谱经 RP2350 转发至 EP3。所有频谱命令沿用 EP1 帧格式。

| 码 | 名称 | 请求载荷 | 响应载荷 |
| --- | --- | --- | --- |
| `0x0601` | `SPECTRUM_CONFIGURE` | `SpectrumConfigPayload`（20 B） | 空 |
| `0x0602` | `SPECTRUM_START` | 空 | 空 |
| `0x0603` | `SPECTRUM_STOP` | 空 | 空 |
| `0x0604` | `SPECTRUM_GET_FRAME` | 空 | EP3 流帧 `0x9003` |
| `0x0605` | `SPECTRUM_SET_MARKER` | `{uint8 marker_index, uint32 freq_hz}`（5 B） | 空 |
| `0x0606` | `SPECTRUM_GET_PEAKS` | 空 | `{uint8 count, {uint32 freq_hz, int16 power_centi_dbm}[count]}` |
| `0x0607` | `SPECTRUM_SET_WATERFALL` | `{uint8 enabled, uint16 interval_ms}`（3 B） | 空 |

`SpectrumConfigPayload`（20 B，与 C `lab2350_spectrum_config_t` 严格一致）：

| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | `uint32` | `center_hz` | 中心频率，默认 `2440e6`（2.400–2.480 GHz） |
| 4 | `uint32` | `span_hz` | 扫宽，默认 `100e6`（最大 100 MHz） |
| 8 | `uint32` | `rbw_hz` | 分辨率带宽，默认 `100e3` |
| 12 | `int16` | `ref_level_dbm` | 参考电平（dBm），默认 `-20` |
| 14 | `uint8` | `attenuation_db` | 前端衰减（dB） |
| 15 | `uint8` | `detector` | `0=PEAK, 1=RMS, 2=AVG` |
| 16 | `uint8` | `avg_count` | 平均次数，`1..32` |
| 17 | `uint16` | `fft_size` | FFT 点数，默认 `1024` |
| 19 | `uint8` | `reserved` | 填 0 |

**EP3 频谱流帧载荷**（`0x9003`，`SpectrumFramePayload`）：

| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | `uint64` | `timestamp_ns` | 硬件时间戳 |
| 8 | `uint32` | `center_hz` | 本次扫描中心频率 |
| 12 | `uint32` | `span_hz` | 本次扫描宽度 |
| 16 | `uint32` | `rbw_hz` | 分辨率带宽 |
| 20 | `int16` | `ref_level_dbm` | 参考电平 |
| 22 | `uint8` | `attenuation_db` | 衰减 |
| 23 | `uint8` | `detector` | 检波方式 |
| 24 | `uint16` | `bin_count` | 频率 bin 数（通常 256） |
| 26 | `uint16` | `fft_size` | FFT 点数 |
| 28 | `int16[bin_count]` | `bins[]` | 功率谱，**centi-dBm 整数**（`dBm × 100`），`dBm = raw / 100` |

bin `i` 对应频率：`f_i = center_hz - span_hz / 2 + i * span_hz / (bin_count - 1)`。C 结构体 `lab2350_spectrum_frame_t` 固定头部 28 B，与 JS `decodeSpectrumFrame()` 一致。

### 5.7 固件升级预留（0x05xx）

| 码 | 名称 | 说明 |
| --- | --- | --- |
| `0x0501` | `DFU_ENTER` | 跳转 RP2350 USB Bootloader（UF2），仅签名/授权命令可触发 |

### 5.8 关键结构体布局

`InfoPayload`（64 B）：

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | `uint16` | `protocol_version`（`0x0101`） |
| 2 | `uint16` | `firmware_version_packed`（主<<8 \| 次） |
| 4 | `uint32` | `hardware_rev` |
| 8 | `uint32` | `feature_flags`（bit0=scope, bit1=logic, bit2=gen, bit3=psram, bit4=rle, bit5=dfu, bit6=spectrum） |
| 12 | `uint32` | `psram_bytes` |
| 16 | `uint32` | `scope_max_sps` |
| 20 | `uint32` | `logic_max_sps` |
| 24 | `uint32` | `gen_max_sps` |
| 28 | `uint16` | `adc_bits`（12） |
| 30 | `uint16` | `dac_bits`（12） |
| 32 | `uint8[32]` | `serial` (ASCII, 0 结尾) |

`StatusPayload`（32 B）：`uint8 state, active_mode, channel_active_mask; uint8 reserved; uint32 uptime_ms, temperature_mdegC, buffer_used_bytes, samples_delivered, samples_dropped, crc_error_count, usb_error_count`。

`CapabilitiesPayload`（48 B）：`uint32 scope_channels, logic_channels, gen_channels; uint32 scope_max_depth, logic_max_depth, arb_max_points; uint32 scope_rates_bitmask...`（完整定义见头文件 `lab2350_protocol.h`）。

`DiagnosticsPayload`（40 B）：`uint32 frames_tx, frames_rx, crc_errors, timeouts, overruns, drops, retries, avg_rtt_us, peak_rtt_us; uint16 vbus_mv, uint8 flags, uint8 reserved[3]`。

---

## 6. 错误码

| 码 | 名称 | 说明 |
| --- | --- | --- |
| `0x0000` | `OK` | 成功 |
| `0x0001` | `BAD_LENGTH` | 载荷长度不合法或越界 |
| `0x0002` | `BAD_CRC` | CRC32 校验失败 |
| `0x0003` | `UNSUPPORTED_CMD` | 未知命令码 |
| `0x0004` | `INVALID_STATE` | 当前仪器模式下不允许此命令 |
| `0x0005` | `BUSY` | 采集/波形上传进行中 |
| `0x0006` | `OVERRUN` | 设备缓冲溢出，数据已丢包 |
| `0x0007` | `TIMEOUT` | 触发或分片重组超时 |
| `0x0008` | `BAD_PARAM` | 参数超出硬件能力范围 |
| `0x0009` | `FLASH_ERROR` | Flash / PSRAM 访问错误 |
| `0x000A` | `USB_ERROR` | USB 传输层错误 |
| `0x000B` | `NOT_IMPLEMENTED` | 已定义但未实现 |

---

## 7. 时序与状态机

### 7.1 采集流程（单次触发）

```mermaid
sequenceDiagram
    participant H as Host (上位机)
    participant D as RP2350 (下位机)
    H->>D: SET_MODE(SCOPE)
    D-->>H: ACK (0x8002)
    H->>D: SCOPE_CONFIGURE (rate, mask, depth, trigger)
    D-->>H: ACK + hw_time_ns, actual_rate
    H->>D: SCOPE_ARM (timeout_ms)
    D-->>H: ACK + armed_at_ns
    Note over D: PIO/ADC 采样 → 比较器命中触发 → PSRAM 存满预触发+后触发数据
    D-->>H: EP1 IN: ACK (0x8102) [采集完成，可选状态通知]
    H->>D: SCOPE_GET_BLOCK (block=0, credits=64)
    loop 直到 flags & FRAG_LAST
        D-->>H: EP2 IN: STREAM 帧 (seq++, flags=STREAM|TIMESTAMPED)
        H->>D: EP1 OUT: STREAM_ACK (credits=+16)
    end
    H->>D: SCOPE_STREAM_STOP
    D-->>H: ACK (delivered, dropped)
```

### 7.2 连续流传输与信用点流控

```mermaid
flowchart LR
    A[Host 发送 START + credits=N] --> B[Device 发送帧 seq++ 并扣减 credit]
    B --> C{credit > 0 ?}
    C -->|是| B
    C -->|否| D[Device 暂停 EP2 发送]
    D --> E[Host 消费缓冲并发送 STREAM_ACK + credits]
    E --> C
    B --> F[Host 检测 seq 缺口 → STREAM_ACK.resume_seq 请求重传]
    F --> B
```

### 7.3 设备状态机

```
        SET_MODE / RESET
   ┌─────────────────────┐
   ▼                     │
 IDLE ──SCOPE_CONFIGURE──► SCOPE_READY ──SCOPE_ARM──► SCOPE_ARMED
   │                          │                          │ trigger/force
   ├──LOGIC_CONFIGURE────────► LOGIC_READY ──ARM───────► LOGIC_ARMED
   │                          │                          │
   ├──GEN_CONFIGURE──────────► GEN_ACTIVE                 │
   └──SPECTRUM_CONFIGURE─────► SPECTRUM_READY ──START────► SPECTRUM_SCANNING
                                                          ▼
                                                     CAPTURED (PSRAM)
                                                          │ GET_BLOCK
                                                          ▼
                                                     STREAMING ──END──► READY
```

- 任意状态收到 `RESET` / `SET_MODE` / `ABORT_ALL_TRANSFERS` → 回到 `IDLE` 并中止正在进行的流。
- `AUTO` 触发模式下若 `timeout_ms` 内未命中触发，设备自动强制采集并置状态字的 `TIMEOUT_CAPTURE` 标志，Host 仍可正常读取数据。
- `NORMAL` 模式超时则保持 `ARMED` 并返回 `ERR_TIMEOUT`，Host 可选择重新 ARM 或切换 AUTO。

### 7.4 超时与恢复策略（Host）

| 场景 | 超时 | 恢复 |
| --- | --- | --- |
| 普通命令响应 | 1000 ms | 重发一次（同 `seq`），仍失败则标记设备异常并提示重连 |
| `PING` 心跳 | 500 ms | 每 2 s 一次，连续 3 次失败断开 |
| 数据流帧间隔 | 250 ms | 发送 `STREAM_ABORT`，清 FIFO，请求重传或重新采集 |
| 分片上传 | 30 s | 释放重组缓冲，上报 `ERR_TIMEOUT` |

---

## 8. 跨语言一致性测试向量

以下向量用于验证 JS / C / Python 实现完全一致（详见 `tests/protocol.test.mjs` 与 `tests/firmware_vectors.c`）：

**向量 1 — CRC32**
```
输入: "123456789" (9 bytes)
期望 CRC32: 0xCBF43926
```

**向量 2 — GET_INFO 请求帧（seq = 1, cmd = 0x0001, flags = 0x03）**
```
字节流 (24 B):
35 32 42 4C  01 00  01 03  01 00  00 00 00 00  00 00
[CRC32 小端 4 字节]
```
计算 CRC32 覆盖前 16 字节，将结果以小端附于末尾。

**向量 3 — PING 请求（seq = 2, nonce = 0x12345678）**
```
Header: 35 32 42 4C | 02 00 | 01 03 | 03 00 | 04 00 00 00 | 00 00
Payload: 78 56 34 12
Trailer: CRC32(header+payload) LE
```

**向量 4 — 示波器采样载荷解码**
```
channel_mask = 0x03, 2 个时间点:
raw = [2048, 3000, 1000, 1500] (4 × int16 LE)
CH1 = [2048, 1000], CH2 = [3000, 1500]
CH1 电压 (rangeIdx=0, 0.5 V/div 档) = [(2048-2048)/4095*4, (1000-2048)/4095*4] = [0.000, -1.023 V]
```

---

## 9. 版本演进策略

1. `version` 字段递增表示不兼容的帧格式变更；当前为 `0x01`（GET_INFO 中 `protocol_version = 0x0101`）。
2. 新增命令码只追加，不复用；旧固件收到未知命令返回 `ERR_UNSUPPORTED_CMD`。
3. 结构体末尾保留字段必须置 0；接收端按 `length` 判断是否包含新字段，允许「短载荷向前兼容」。
4. 主机在连接时执行 `GET_INFO` + `GET_CAPABILITIES`，按能力动态启用 UI 功能（如 `FEATURE.SPECTRUM` 决定是否启用频谱视图）。
5. **v1.0 → v1.1 变更**：追加 EP3 端点、`0x9003` 流 ID、`0x0601..0x0607` 频谱命令、`MODE.SPECTRUM = 5`、`FEATURE.SPECTRUM = 1 << 6`；帧头、CRC 与既有全部命令载荷布局不变。

## SpotPear Native 1.02 实现补充

hardwareRev 0x53504d41，firmwareVersion 0x0102。EP1 双向 Bulk FS，命令单帧最大 620 B，0x9000/9001 GET_BLOCK 数据沿用请求 seq 并先于响应。featureFlags bit8 为 V4.4.1，bit9 为装配 PSRAM 的构建配置，bit3 和 psramBytes 指示探测结果。scopeRateFlags bit0–3 依次对应 10k、100k、250k、16M，logicRateFlags bit0–2 为 100k、1M、5M。

- SCOPE_CONFIGURE 的 triggerSource 在内部 ADC 配置时为 0、1、8，外部为 0 或 1。触发电平为浮点原码，网页换算电压。外部耦合位 0 共用，增益位 0 和 2 为两路 HI。数据为 u16 小端原码，双通道交织来自先后采集的两个块。LOGIC_CONFIGURE 仅 RAW8，edgeType 0 上升、1 下降、2 双边。两种配置响应均为 u64 时间 ns、u32 速率、u16 点数。
- CONFIGURE 后 ARM 或 FORCE 后 GET_BLOCK。另一种方式是 CONFIGURE 后 STREAM_START，frameSamples 与块深一致，首批 0–32 个信用点，逐块扣减，独立流序号从 1 开始。STREAM_ACK 用最新序号、补充额度、0xffffffff，不支持重传。flags=7 要求响应。持续流需 PING 续租。停止返回会话累计样本统计。诊断按 40 B 返回，未测字段保留零。
- GEN_SET_ARB 限通道 0、256 点，递增偏移上传。0x030a 载荷为两个小端 float32，代表码 32 和 224 的实测电压。0x030b 单字节 32 或 224 配置校准直流。两者都会先停输出，仍需 GEN_ENABLE 1。GEN_CONFIGURE 的幅度和偏置单位为 V，采样码超限拒绝。未校准的兼容配置只支持零幅度字段、零偏置及前三种固定码波形。GEN_DISABLE 停止后需重新配置。无 DAC 的构建拒绝输出。
- 1.01 按旧文档仅发即时采样，清零触发等扩展位。C3/C6 独立串口固件返回离散信道，RBW/FFT 为零，缺测 bin = -32768。模拟器保留独立的功能集合。
