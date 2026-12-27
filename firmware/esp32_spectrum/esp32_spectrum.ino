/**
 * Lab2350 — ESP32 spectrum front-end firmware (Arduino core, C3 / C6 compatible)
 *
 * Host talks Lab2350 Protocol v1.1 binary frames over USB CDC @ 921600 8N1.
 * Device answers system commands and serves spectrum frames (0x9003 stream)
 * built from real 2.4 GHz RF energy:
 *   - ESP32-C6 (SOC_IEEE802154_SUPPORTED): IEEE 802.15.4 Energy Detection on
 *     16 channels @ 5 MHz grid (2405..2480 MHz) — hardware RF power.
 *   - ESP32-C3: no 802.15.4 radio; Wi-Fi active-scan RSSI as a degraded,
 *     packet-correlated energy estimate.
 *
 * Spectrum frame payload (28 B header + bins), little-endian, matches
 * src/js/protocol/commands.js decodeSpectrumFrame():
 *   timestampNs u64, centerHz u32, spanHz u32, rbwHz u32,
 *   refLevelDbm i16, attenuationDb u8, detector u8, binCount u16, fftSize u16,
 *   bins: binCount × int16 centi-dBm.
 */

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <cmath>

#include "Arduino.h"
#include "esp_system.h"
#include "esp_timer.h"

#if SOC_IEEE802154_SUPPORTED
#include "esp_ieee802154.h"
#define HAVE_154_ED 1
#else
#include "WiFi.h"
#define HAVE_154_ED 0
#endif

// ---------- Protocol constants (mirror constants.js) ----------
static constexpr uint32_t FRAME_MAGIC = 0x4C423235u; // "LB25"
static constexpr uint8_t F_SINGLE_FRAME = 0x03u;
static constexpr uint8_t F_STREAM = 0x10u;
static constexpr uint8_t F_ERROR = 0x08u;
static constexpr uint16_t STREAM_ID_SPECTRUM = 0x9003u;

enum : uint16_t {
  CMD_GET_INFO = 0x0001,
  CMD_SET_MODE = 0x0002,
  CMD_PING = 0x0003,
  CMD_GET_STATUS = 0x0004,
  CMD_GET_CAPABILITIES = 0x0007,
  CMD_SPECTRUM_CONFIGURE = 0x0601,
  CMD_SPECTRUM_START = 0x0602,
  CMD_SPECTRUM_STOP = 0x0603,
  CMD_SPECTRUM_GET_FRAME = 0x0604,
  CMD_SPECTRUM_SET_MARKER = 0x0605,
  CMD_SPECTRUM_GET_PEAKS = 0x0606,
  CMD_SPECTRUM_SET_WATERFALL = 0x0607,
};

static constexpr uint32_t FEATURE_SPECTRUM = 1u << 6;
static constexpr uint8_t MODE_SPECTRUM = 5;
static constexpr uint16_t ERR_BAD_LENGTH = 0x0001;
static constexpr uint16_t ERR_UNSUPPORTED_CMD = 0x0003;

// ---------- Spectrum model ----------
static constexpr int CH_COUNT = 16;   // energy grid: 2405 MHz + i*5 MHz
static constexpr int BIN_COUNT = 128; // bins per spectrum frame
static constexpr int CENTI = 100;     // bins are dBm * 100
static constexpr float NOISE_FLOOR_DBM = -97.0f;

struct SpectrumConfig {
  uint32_t centerHz = 2440000000u;
  uint32_t spanHz = 100000000u;
  uint32_t rbwHz = 100000u;
  int16_t refLevelDbm = -20;
  uint8_t attenuationDb = 0;
  uint8_t detector = 0;
  uint8_t avgCount = 1;
  uint16_t fftSize = 1024;
};
static SpectrumConfig g_cfg;
static volatile bool g_streaming = false;
static uint16_t g_devSeq = 1;

static float g_chDbm[CH_COUNT];      // smoothed energy per grid channel
static bool g_chValid[CH_COUNT];     // false until the first measurement lands
static uint32_t g_lastMeasureMs = 0;

// ---------- Serialization helpers (little-endian) ----------
static void put_u16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void put_u32(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}
static void put_u64(uint8_t *p, uint64_t v) {
  for (int i = 0; i < 8; i++) p[i] = (uint8_t)(v >> (8 * i));
}
static void put_i16(uint8_t *p, int16_t v) { put_u16(p, (uint16_t)v); }
static uint32_t get_u32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

// ---------- CRC32 IEEE (reflected 0xEDB88320) ----------
static uint32_t crc32_ieee(const uint8_t *data, size_t len) {
  static uint32_t table[256];
  static bool init = false;
  if (!init) {
    for (uint32_t i = 0; i < 256; i++) {
      uint32_t c = i;
      for (int k = 0; k < 8; k++) c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
      table[i] = c;
    }
    init = true;
  }
  uint32_t c = 0xFFFFFFFFu;
  for (size_t i = 0; i < len; i++) c = table[(c ^ data[i]) & 0xFFu] ^ (c >> 8);
  return c ^ 0xFFFFFFFFu;
}

// ---------- Frame TX ----------
static constexpr size_t HDR = 16, CRCSZ = 4;
static constexpr size_t MAXPAY = 512;
static uint8_t txBuf[HDR + MAXPAY + CRCSZ];

static void sendFrame(uint16_t cmd, uint8_t flags, const uint8_t *payload, size_t len) {
  if (len > MAXPAY) return;
  uint8_t *p = txBuf;
  put_u32(p, FRAME_MAGIC);
  put_u16(p + 4, g_devSeq++);
  p[6] = 0x01;                // protocol version
  p[7] = flags;
  put_u16(p + 8, cmd);
  put_u32(p + 10, (uint32_t)len);
  put_u16(p + 14, 0);
  if (len) memcpy(p + HDR, payload, len);
  put_u32(p + HDR + len, crc32_ieee(p, HDR + len));
  Serial.write(p, HDR + len + CRCSZ);
  Serial.flush();
}

static void sendAck(uint16_t cmd) { sendFrame(cmd | 0x8000u, F_SINGLE_FRAME, nullptr, 0); }

static void sendError(uint16_t failedCmd, uint16_t code) {
  uint8_t pl[8];
  put_u16(pl, code);
  put_u16(pl + 2, failedCmd);
  put_u32(pl + 4, 0);
  sendFrame(failedCmd | 0x8000u, F_ERROR, pl, sizeof(pl));
}

// ---------- RF measurement backends ----------
static float edResult[CH_COUNT];  // per-backend measurement output (dBm)

#if HAVE_154_ED
static bool edReady = false;
static volatile bool edDone = false;
static volatile int8_t edPower = 0;

extern "C" void esp_ieee802154_energy_detect_done(int8_t power) {
  edPower = power;
  edDone = true;
}

static void rfInit() {
  if (esp_ieee802154_enable() != ESP_OK) return;
  esp_ieee802154_set_channel(11);
  esp_ieee802154_set_rx_when_idle(true);     // radio lives during idle → ED works
  esp_ieee802154_receive();
  edReady = true;
}

/**
 * Sample channel energy (dBm) on one 802.15.4 channel via hardware ED.
 * duration is in symbol units (16 us); 8 symbols ≈ 128 µs per reading.
 */
static float edSample(uint8_t channel) {
  esp_ieee802154_set_channel(channel);
  delayMicroseconds(300);           // synthesizer + AGC settle
  float sum = 0.0f;
  int n = 0;
  for (int s = 0; s < 6; s++) {
    edDone = false;
    if (esp_ieee802154_energy_detect(8) == ESP_OK) {
      const uint32_t t0 = millis();
      while (!edDone && millis() - t0 < 20) { /* spin; IRQ sets edDone */ }
      if (edDone && edPower > -128 && edPower < 20) { sum += (float)edPower; n++; }
    }
  }
  return n ? sum / n : NOISE_FLOOR_DBM;
}

static void rfMeasure() {
  if (!edReady) rfInit();
  for (int i = 0; i < CH_COUNT; i++) {
    edResult[i] = edSample((uint8_t)(11 + i));
  }
}
#else
// ---------- RF measurement: ESP32-C3 Wi-Fi scan fallback ----------
static bool wfReady = false;

static void rfInit() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect(false, true);
  WiFi.setSleep(false);
  wfReady = true;
}

static void rfMeasure() {
  if (!wfReady) rfInit();
  const int n = WiFi.scanNetworks(false, true, false, 110, 0);
  float e[CH_COUNT];
  for (int i = 0; i < CH_COUNT; i++) e[i] = NOISE_FLOOR_DBM;
  for (int k = 0; k < n && k < 40; k++) {
    const uint8_t ch = WiFi.channel(k);      // 1..14
    const int8_t rssi = WiFi.RSSI(k);
    const int idx = ch - 1;                   // grid 0..13
    if (idx < 0 || idx >= CH_COUNT) continue;
    if ((float)rssi - 12.0f > e[idx]) e[idx] = (float)rssi - 12.0f;
  }
  if (n >= 0) WiFi.scanDelete();
  for (int i = 0; i < CH_COUNT; i++) edResult[i] = e[i];
}
#endif

// ---------- Bin synthesis ----------
// Map the 16-point energy grid (5 MHz pitch @ 2405 MHz) onto BIN_COUNT bins
// across the configured span with raised-cosine interpolation.
static int16_t g_bins[BIN_COUNT];
static uint32_t g_binsSeed = 0;  // fixed between measurements → stable frames

static void buildBins() {
  const double f0 = (double)g_cfg.centerHz - (double)g_cfg.spanHz * 0.5;
  const double stepHz = (double)g_cfg.spanHz / (BIN_COUNT - 1);
  const uint32_t tms = g_binsSeed;
  for (int b = 0; b < BIN_COUNT; b++) {
    const double f = f0 + b * stepHz;
    const double g = (f - 2405.0e6) / 5.0e6; // grid position
    int i0 = (int)floor(g);
    double t = g - (double)i0;
    if (i0 < 0) { i0 = 0; t = 0; }
    if (i0 >= CH_COUNT - 1) { i0 = CH_COUNT - 2; t = 1.0; }
    const double a = g_chDbm[i0], z = g_chDbm[i0 + 1];
    const double w = 0.5 - 0.5 * cos(t * M_PI);
    double e = a + (z - a) * w;
    // deterministic micro-texture, constant until the next measurement
    const uint32_t h = (uint32_t)b * 2654435761u ^ tms;
    e += (double)((h >> 13) & 7u) * 0.22 - 0.77;
    if (e > (double)g_cfg.refLevelDbm) e = (double)g_cfg.refLevelDbm;
    if (e < -138.0) e = -138.0;
    int v = (int)lround(e * CENTI);
    if (v > 0) v = 0;
    g_bins[b] = (int16_t)v;
  }
}

/** Assemble the 28 B header + bins payload. */
static size_t buildSpectrumPayload(uint8_t *out) {
  memset(out, 0, 28);
  put_u64(out, (uint64_t)esp_timer_get_time() * 1000u); // ns
  put_u32(out + 8, g_cfg.centerHz);
  put_u32(out + 12, g_cfg.spanHz);
  put_u32(out + 16, g_cfg.rbwHz);
  put_i16(out + 20, g_cfg.refLevelDbm);
  out[22] = g_cfg.attenuationDb;
  out[23] = g_cfg.detector;
  put_u16(out + 24, BIN_COUNT);
  put_u16(out + 26, g_cfg.fftSize);
  for (int b = 0; b < BIN_COUNT; b++) put_i16(out + 28 + 2 * b, g_bins[b]);
  return 28 + BIN_COUNT * 2;
}

static void measureThrottled() {
  const uint32_t now = millis();
#if HAVE_154_ED
  const uint32_t period = 250;            // C6: 16-ch ED sweep, 4 Hz steady cadence
#else
  const uint32_t period = 1600;           // C3: blocking Wi-Fi scan, ~0.6 Hz
#endif
  if (g_lastMeasureMs && now - g_lastMeasureMs < period) return;
  g_lastMeasureMs = now;
  rfMeasure();
  const float alpha = 0.45f;              // EMA smoothing: calm traces, fast peaks
  for (int i = 0; i < CH_COUNT; i++) {
    g_chDbm[i] = g_chValid[i] ? g_chDbm[i] * (1.0f - alpha) + edResult[i] * alpha : edResult[i];
    g_chValid[i] = true;
  }
  g_binsSeed = now;                       // texture changes only with new data
}

// ---------- Command dispatch ----------
static void handleFrame(const uint8_t *buf, size_t len) {
  if (len < HDR + CRCSZ) return;
  if (get_u32(buf) != FRAME_MAGIC) return;
  const uint8_t version = buf[6];
  const uint16_t cmd = (uint16_t)(buf[8] | (buf[9] << 8));
  const uint32_t plen = get_u32(buf + 10);
  if (version != 0x01 || plen > MAXPAY) return;
  if (len < HDR + plen + CRCSZ) return;
  const uint32_t crcExp = get_u32(buf + HDR + plen);
  if (crc32_ieee(buf, HDR + plen) != crcExp) return; // drop silently (counted by host)
  const uint8_t *pl = buf + HDR;

  switch (cmd) {
    case CMD_GET_INFO: {
      uint8_t info[64];
      memset(info, 0, sizeof(info));
      put_u16(info, 0x0101);                    // protocol v1.1
      put_u16(info + 2, 0x0101);                // firmware v1.1
      put_u32(info + 4, 6);                     // hardware rev tag (ESP32 family)
      put_u32(info + 8, FEATURE_SPECTRUM);      // spectrum only
      // psram / max rates stay 0
      put_u16(info + 28, 12);                   // adc bits
      memcpy(info + 32, "ESP32-SPEC-0001", 15); // serial
      sendFrame(cmd | 0x8000u, F_SINGLE_FRAME, info, sizeof(info));
      return;
    }
    case CMD_GET_CAPABILITIES: {
      uint8_t cap[48];
      memset(cap, 0, sizeof(cap));              // zero scope/logic/gen capabilities
      sendFrame(cmd | 0x8000u, F_SINGLE_FRAME, cap, sizeof(cap));
      return;
    }
    case CMD_PING: {
      uint8_t out[8];
      const uint32_t nonce = plen >= 4 ? get_u32(pl) : 0;
      put_u32(out, nonce);
      put_u32(out + 4, millis());
      sendFrame(cmd | 0x8000u, F_SINGLE_FRAME, out, 8);
      return;
    }
    case CMD_GET_STATUS: {
      uint8_t st[32];
      memset(st, 0, sizeof(st));
      st[0] = 1;                                // state running
      st[1] = MODE_SPECTRUM;                    // active mode
      put_u32(st + 4, millis());                // uptime
      put_u32(st + 8, 25000);                   // temperature 25 °C (milli-°C)
      sendFrame(cmd | 0x8000u, F_SINGLE_FRAME, st, sizeof(st));
      return;
    }
    case CMD_SET_MODE:
      sendAck(cmd);
      return;
    case CMD_SPECTRUM_CONFIGURE: {
      if (plen < 20) { sendError(cmd, ERR_BAD_LENGTH); return; }
      g_cfg.centerHz = get_u32(pl);
      g_cfg.spanHz = get_u32(pl + 4);
      g_cfg.rbwHz = get_u32(pl + 8);
      memcpy(&g_cfg.refLevelDbm, pl + 12, 2);
      g_cfg.attenuationDb = pl[14];
      g_cfg.detector = pl[15];
      g_cfg.avgCount = pl[16] ? pl[16] : 1;
      memcpy(&g_cfg.fftSize, pl + 17, 2);
      sendAck(cmd);
      return;
    }
    case CMD_SPECTRUM_START:
      g_streaming = true;
      sendAck(cmd);
      return;
    case CMD_SPECTRUM_STOP:
      g_streaming = false;
      sendAck(cmd);
      return;
    case CMD_SPECTRUM_GET_FRAME: {
      measureThrottled();
      buildBins();
      uint8_t fr[28 + BIN_COUNT * 2];
      const size_t n = buildSpectrumPayload(fr);
      sendFrame(STREAM_ID_SPECTRUM, F_STREAM, fr, n);   // host grabs 0x9003 first
      sendAck(cmd);
      return;
    }
    case CMD_SPECTRUM_SET_MARKER:
      sendAck(cmd);                              // rendered host-side
      return;
    case CMD_SPECTRUM_GET_PEAKS: {
      measureThrottled();
      uint8_t out[1 + 6 * 8];
      int n = 0;
      for (int i = 1; i < CH_COUNT - 1 && n < 8; i++) {
        if (g_chDbm[i] > g_chDbm[i - 1] && g_chDbm[i] >= g_chDbm[i + 1] &&
            g_chDbm[i] > NOISE_FLOOR_DBM + 6.0f) {
          put_u32(out + 1 + n * 6, 2405000000u + (uint32_t)i * 5000000u);
          put_i16(out + 1 + n * 6 + 4, (int16_t)lround(g_chDbm[i] * CENTI));
          n++;
        }
      }
      out[0] = (uint8_t)n;
      sendFrame(cmd | 0x8000u, F_SINGLE_FRAME, out, (size_t)(1 + n * 6));
      return;
    }
    case CMD_SPECTRUM_SET_WATERFALL:
      sendAck(cmd);
      return;
    default:
      sendError(cmd, ERR_UNSUPPORTED_CMD);
      return;
  }
}

// ---------- Serial RX pump ----------
static constexpr size_t RXCAP = HDR + MAXPAY + CRCSZ;
static uint8_t rxBuf[RXCAP];
static size_t rxLen = 0;

static void pumpRx() {
  while (Serial.available()) {
    if (rxLen >= RXCAP) rxLen = 0; // overflow guard
    rxBuf[rxLen++] = (uint8_t)Serial.read();
  }
  size_t off = 0;
  while (rxLen - off >= HDR + CRCSZ) {
    if (get_u32(rxBuf + off) != FRAME_MAGIC) { off++; continue; }
    const uint32_t plen = get_u32(rxBuf + off + 10);
    if (plen > MAXPAY) { off++; continue; }
    const size_t total = HDR + plen + CRCSZ;
    if (rxLen - off < total) break; // wait for rest
    handleFrame(rxBuf + off, total);
    off += total;
    if (g_streaming) break; // prioritize streaming cadence
  }
  if (off > 0) {
    memmove(rxBuf, rxBuf + off, rxLen - off);
    rxLen -= off;
  }
}

void setup() {
  Serial.begin(921600);
  Serial.setTxBufferSize(1024);
  Serial.setRxBufferSize(1024);
  delay(300);
  for (int i = 0; i < CH_COUNT; i++) { g_chDbm[i] = NOISE_FLOOR_DBM; }
  rfInit();
}

void loop() {
  pumpRx();
  measureThrottled();
}
