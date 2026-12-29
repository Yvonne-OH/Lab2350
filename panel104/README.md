# Lab2350 1.04 · V4 胖橘 C5 原生面板（V4.4.1，HOLD）

已编译、主机模拟与全栈回归通过，尚未装机。未接触当前 RP、未烧写、未变动 PCB。独立目录内有 1.03 源码快照 backup/pre-panel103.tar.gz。无设备备份或凭据随附。

## 本轮 V4 升级总览

1. **逻辑分析仪 8ch → 12ch（D0–D11）**：
   - 核查 V4.4.1 `Mid_Core/sch.json`、`pins.csv`、`mating.csv` 与 `tests/pins.py`：`LA_CH0–LA_CH11` 全部**连续**映射到 RP2350B `GP20–GP31`（模块脚位依次 26、21–25、27–28、32–35），经中板 `J3` → 底板 `J4` → `U26/U27/U28`（三片 TXU0104 电平转换）。**`D8–D11`（GP28–GP31）与 GP19 PSRAM、GP32–35 NAND SPI、GP41 RDY、GP44–47 RP_SPI 均无冲突，无需 bit-gather**。仅 `GP20`（D0）带板载 WS2812 输入、`GP24`（D4）带板载 VBUS 5.6 kΩ/10 kΩ 分压负载（须实机验证驱动余量）。
   - RP `1.04` 逻辑采集升级为 PIO `in pins, 12` + `DMA_SIZE_16`（掩码 `0x0FFF`）；SPI `op 5` 逻辑分片由 6 片（192 B）升级为 **12 片 × 32 B = 384 B（16 samples/slice）**，C5 `Collector` 同时兼容 12 片 12ch 与旧版 6 片 8ch 对端。
   - USB 协议 `GET_CAPABILITIES` 上报 `logic_channels = 12`，新增 12-bit 编码 `RAW16`（`encoding=2`，2 B/点）与模拟器 `RLE16-12`（`encoding=3`），并将 `LOGIC_CONFIGURE` 保留字节 11、20–22 用于通道/触发高 4 位，完整保留旧版 8-bit（`encoding=0/1`）向后兼容。
   - C5 `02 · 逻辑分析` 界面由 `4×2` 升级为 **`4×3`（12 格 `D0–D11`，单格 `51×40 px`）**，顶部显示 `X/12 跳变` 与速率/触发状态。上位机 `Lab2350-standalone.html` 同步升级为 12 通道显示、12-bit HEX 触发、CSV 与 IEEE 1364 VCD 导出。
2. **示波器信息增强与苹果健康区间仪表风格（01 · 示波器，仍不画波形）**：
   - 顶部改为 **88 px 青色微光主卡**（`#102028 → #13151A` 渐变 + `#64D2FF` 28% 边框）：顶行 `峰峰值 · Vpp` / `CH1 温敏 · DC`；中行 `2.369 V` 大读数配青色半透明 `RMS 0.84V` 微胶囊；下方为 **Apple Health 风格浮动 `[Vmin..Vmax]` 区间条**（按 `0~3.3 V` 真实起止比例绘制青色水平渐变段与白色触发竖标）及底行三点对齐 `底 0.47` · `均 1.65V` · `顶 2.84`（英文 `MIN` / `AVG` / `MAX`），所有统计量均由真实 192 点样本计算。
   - 底部双 Bento 副卡（74 px 高）：左卡 `采样率 · 深度`（`100 kS/s` + `192 点`），右卡 `触发 · 边沿`（`1.65 V` + `上升沿 ↗`）。
3. **新增独立电压表页（02 · 电压表 / Voltmeter，全功能共 7 主页 + 胖橘猫开机页）**：
   - **真实数据复用**：直接复用示波器 `ADC_VIEW` 采样流（无需新增 RP 协议），每次刷新将 DC 均值与 AC 真有效值（RMS）分别推入 32 点环形历史缓冲；短按旋钮实时切换 `DC` / `AC RMS`，长按暂停/恢复采集。
   - **Apple Mint-Teal `#66D4CF` 排版**：定制 `V` 表盘小图标，上部 68 px 微渐变主卡（`#0F2020 → #131518` + `#66D4CF` 30% 亮边）显示 `+2.369 V` 大读数及 `RMS / 峰` 辅助值；下部 92 px 趋势卡内置 **LVGL 原生 `lv_chart`** 绘制近 32 点平滑折线（2 px `#66D4CF` + 均值虚线 + 实时白点）及 `均 / Δ / 最近 32 点` 统计。
   - **硬件量程与边界明示**：V4.4.1 前端硬件支持 `±10 V`（LO）/ `±1 V`（HI）DC/AC 电压测量；当前 RP2350B 裸板仅启用片内温敏 ADC8（`CH1 0~3.3V`）；均严禁测市电或超压输入。板上无恒流源与分流电阻，**不支持测电阻（Ω）、电流（mA/A）、电容、二极管或通断等万用表非电压档位**。
4. **多协议频谱 / 无线扫描（05 · 频谱扫描）与 Flash 分区**：
   - 实查 `waveshare_esp32_c5_zero`（Arduino 3.3.12 / ESP-IDF 5.5.5）：SDK 已同时编入 Wi-Fi（含 `show_hidden=true` 隐藏 SSID）、NimBLE 5.0（`CONFIG_BT_NIMBLE_ENABLED=1`）、IEEE 802.15.4（`CONFIG_IEEE802154_ENABLED=1`）与软件共存（`CONFIG_ESP_COEX_SW_COEXIST_ENABLE=1`）。
   - **Flash 分区切换**：启用 NimBLE + 802.15.4 + `lv_chart` + 双语字体后程序体积为 **`1,673,233 B`**，超出原默认 `1,310,720 B`（1.25 MB）分区 `362,513 B`。现已切换为 4 MiB Flash 下的标准 **`PartitionScheme=huge_app`（单 app 3 MiB = `3,145,728 B`，位于 `0x10000`）**，最终占 **`53.19%`（剩余 `1,472,495 B`）**；静态 RAM **`111,156 / 327,680 B`（33.92%，余 `216,524 B`）**。
   - **实机分时扫描策略（禁止造假）**：触发扫描时按顺序执行三阶段：① Wi-Fi 2.4G/5G 被动扫描（非隐藏记 `[Wi-Fi]`，隐藏 SSID 记 `[未知]`，并同步更新 CH1–13 兼容槽）；② NimBLE 被动扫描 600 ms（解析 AD `0x09`/`0x08` 名称或 `BLE-XXYY`，记 `[BLE]`，因 NimBLE legacy HCI 不上报主广播单信道，统一标示主广播频段 `2.402 GHz / CH 37`）；③ `esp_ieee802154_energy_detect` 扫 11–26 信道（`2.405–2.480 GHz`）能量检测，若初始化失败或被共存拒绝则安全跳过不造假。
   - **`07 · 关于本机` BLE 联动**：蓝牙瓷砖直接绑定 `ui.bleReady`（NimBLE `sync_cb` 真实就绪状态）：扫描中蓝亮 `扫描中 / Scan`，就绪待机淡蓝 `就绪 / Ready`，未启动/故障暗灰 `未启用 / Off`。
5. **常用多语言支持**：
   - **C5 小屏 UI**：支持 **简体中文 (`ZH`) + English (`EN`)** 实时切换（`06 · 设备设置` 顶部第 1 项 `界面语言 / Language`），中/英全八屏（胖橘开机 + 7 主页）通过无缺失字形与 `12 px` 安全边距自动化验收（`evidence/panels.png` 与 `evidence/panels-en.png`）。
   - **上位机 HTML（`Lab2350-standalone.html`）与 `preview.html`**：顶部工具栏新增语言选择器，支持 **简体中文 / English / 日本語 / 繁體中文** 4 种常用语言实时切换（`preview.html` 同步联动 C5 模拟器中/英界面）。

## 看界面

- Apple Silicon Mac 上运行同目录 `./Preview.command`（需要 Python 3），会打开随机端口的 127.0.0.1 页面，Ctrl-C 停止。解压后如无执行位可用 `chmod +x dist/panel-mac; bash Preview.command`。其他主机先运行 `scripts/host.sh`。直接打开 `preview.html` 可离线浏览中/英截图，不运行固件模拟。
- 左右键旋转，回车按下 SW1，Esc 对应 SW2。无焦点时转动翻页，按下进入本页，再转动选择，按下编辑、转动立即生效、再按结束。SW2 退到翻页并停模拟输出。空格或按住 SW1 900 ms 触发长按：发生器页仅在模拟器切换模拟启停；设置页第 1 项切换语言、第 2 项短按切换方向 / 长按切换 80 行偏移、第 3 项模拟亮度、第 4 项安全互锁不可关闭。
- 主机 `tests/host.cpp` 与板端共享 `firmware/c5_link/ui.h`、`model.h`、字体和 LVGL 8.4.0。`evidence/boot.png`、`blink.png`、`0.png`–`6.png`（中文 7 主页）、`en-0.png`–`en-6.png`（英文 7 主页）、`vm-rms.png` 为原始 240×240，`panels.png` 与 `panels-en.png` 为八屏对比放大图。上位机完整波形和 12ch 逻辑轨迹请用 `dist/Lab2350-standalone.html`。

## 物理边界与布线

以 `V4.4.1/production_HOLD/Top_RF_Display/Top_RF_Display_Schematic.pdf`、`BOM.csv`、顶板与中板 `sch.json`、`pins.csv` 和 `mating.csv` 为准。

|端点|连接|
|---|---|
|J2.1–8|GND、3V3_ESP、IO9 SCK、IO10 MOSI、IO3 RES、IO2 DC、IO8 CS、BL 由 R6 100 Ω 接 3V3_ESP，常亮，不能软件调光|
|U2 PCF8574AMT|地址 0x38，A0–2 接地，IO9 SCL、IO7 SDA，10 kΩ 上拉，INT 未接。P0/P1 为 SIQ-02FVS3 A/B，P2 按下，P3 为 SKSCLBE010 返回，低有效。P4 STAT_K 保留|
|RP SPI1 → C5 SPI2|GP45 CS → IO1、GP46 CLK → IO4、GP47 MOSI → IO5，GP44 MISO ← IO6、GP41 RDY ← IO0。保留 TXU 转换和 LINK_OK 门控|
|RP 12ch LA (`D0–D11`)|GP20–GP31 连续映射至 `LA_CH0–LA_CH11`（中板 U1 脚 26, 21–25, 27–28, 32–35 → J3 → 底板 J4 → U26/U27/U28 TXU0104）。GP20 带 WS2812、GP24 带 VBUS 分压；GP28–31 无板载冲突|
|供电与天线|双 USB 时确认 R10 不装、共地，禁止并联两侧 VBUS。IO26 低选板载天线，不驱动 IO27 RGB、IO28 BOOT|

## 采集、安全与协议

- **仅输入安全边界**：示波器使用 RP 片内温敏 ADC8（12 bit，10/100/250 kS/s，192 点），按标称 3.3 V 计算 Vpp / Vmax / Vmin / Vavg / AC RMS。GP19 与 PSRAM 存在冲突，外部 AFE 保持禁用；没有外部 DAC 校准和输出级验收，硬件端保持 DAC HOLD，协议不含输出使能。
- **无线与上位机协议**：保留原 USB `0x0701`/`0x0702`、功能位 10、48 B 返回（CH1–13 Wi-Fi RSSI）及原 SPI HELLO/STATUS/SCAN/NOP；SPI `op 5`（64 B 小端 + CRC32-IEEE）支持 ADC 12 片、12ch 逻辑 12 片（兼容 6 片旧对端）。

## 编译、烧录与回退

安装 Arduino CLI 1.5.1、Espressif Arduino `esp32:esp32@3.3.12`、LVGL `8.4.0`、Pico SDK 2.2.0、Arm GNU 14.3.Rel1、CMake 和 Ninja，在 `panel104` 目录执行：

```sh
bash scripts/build.sh
python3 tests/images.py
```

目标 `esp32:esp32:waveshare_esp32_c5_zero:PartitionScheme=huge_app`（ESP-IDF 5.5.5，4 MiB Flash，3 MiB 单 app 分区，无 OTA，C/C++ 均设 `LV_CONF_SKIP`）。**注意：切换 `huge_app` 分区表会覆盖全片分区布局，烧录前必须先完整备份原 4 MiB Flash！**

```sh
esptool --chip esp32c5 --port PORT flash-id
esptool --chip esp32c5 --port PORT read-flash 0 ALL backup-c5.bin
esptool --chip esp32c5 --port PORT verify-flash 0 backup-c5.bin
esptool --chip esp32c5 --port PORT write-flash 0 release/esp32c5/c5_link.ino.merged.bin
esptool --chip esp32c5 --port PORT verify-flash 0 release/esp32c5/c5_link.ino.merged.bin
```

RP 仅适用于确认上述接线的斑梨 RP2350B-MINI-A，先以 `picotool save -a backup-rp.bin --ser SERIAL` 备份并校验，再 `picotool load -v release/c5-link-input.uf2 --ser SERIAL`。

## 镜像核验

- `release/esp32c5/c5_link.ino.bin`：文件 **`1,673,344 B`**（构建报告程序空间 **`1,673,233 / 3,145,728 B`，53.19%，余 `1,472,495 B`**；静态 RAM **`111,156 / 327,680 B`，33.92%，余 `216,524 B`**），合并全片 `4,194,304 B`，`app0` 偏移 `0x10000`。
- `release/c5-link-input.uf2`：**`64,000 B`**，125 个 UF2 块。
- 证据见 `evidence/build.log`、`images.log`、`image-info.log`、`check.log`、`visual.log`、`browser.log`、`pins.log`、`regression.log`。

## 实机限制与待实测项（HOLD）

所有模拟、Host 渲染与 Chromium 回归结果均**非实机板测**。装配样机上仍须实测验证：
1. **Wi-Fi + NimBLE + IEEE 802.15.4 实机共存与动态堆高水位**：当前三协议栈已静态编译通过并采用分时顺序扫描，仍须在实机确认 600 ms BLE 扫描 + 15.4 ED 扫描时的实时可用堆余量、`esp_ieee802154_enable()` 实际返回码及 2.4 GHz 单射频切换稳定性。
2. **BLE 广播信道口径**：NimBLE legacy `ble_gap_disc` 扫描 37/38/39 三个主广播信道但 HCI 报告不区分具体单信道，界面统一归并展示为 `2.402 GHz / CH 37`（主广播频段）。
3. **12ch 逻辑前端负载与串扰**：`D0`（GP20 WS2812 输入）与 `D4`（GP24 VBUS 分压）的板载负载影响，以及 `D8–D11`（GP28–31）在 5 MS/s 下的走线串扰与 TXU0104 3.3 V 驱动边沿。
4. **外设基础项**：上电绑带、PCF8574A 应答与共享 IO9 时钟电容负载、ST7789 方向/偏移/色序、编码器快速旋转丢步、SPI 500 kHz 电平与时序、USB 并发与断电重连。工程维持 HOLD。
