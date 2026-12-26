/**
 * Lab2350 USB Protocol v1.1 — constants
 * Must stay in sync with firmware/include/lab2350_protocol.h
 */

export const PROTOCOL_VERSION = 0x01; // Protocol v1.1 (minor in GET_INFO)
export const FRAME_MAGIC = 0x4c423235; // "LB25"
export const HEADER_SIZE = 16;
export const CRC_SIZE = 4;
export const MAX_PAYLOAD = 65536;

export const USB_FILTER = { vendorId: 0x2e8a, productId: 0x2350 };
export const USB_CLASS = 0xff;
export const USB_SUBCLASS = 0x01;
export const USB_PROTOCOL = 0x00;

export const FLAGS = Object.freeze({
  FRAG_FIRST: 0x01,
  FRAG_LAST: 0x02,
  SINGLE_FRAME: 0x03,
  ACK_REQ: 0x04,
  ERROR: 0x08,
  STREAM: 0x10,
  TIMESTAMPED: 0x20,
});

export const CMD = Object.freeze({
  // System
  GET_INFO: 0x0001,
  SET_MODE: 0x0002,
  PING: 0x0003,
  GET_STATUS: 0x0004,
  RESET: 0x0005,
  SET_TIMEBASE: 0x0006,
  GET_CAPABILITIES: 0x0007,
  // Scope
  SCOPE_CONFIGURE: 0x0101,
  SCOPE_ARM: 0x0102,
  SCOPE_FORCE: 0x0103,
  SCOPE_ABORT: 0x0104,
  SCOPE_SET_TRIGGER: 0x0105,
  SCOPE_GET_BLOCK: 0x0106,
  SCOPE_STREAM_START: 0x0107,
  SCOPE_STREAM_STOP: 0x0108,
  // Logic
  LOGIC_CONFIGURE: 0x0201,
  LOGIC_ARM: 0x0202,
  LOGIC_FORCE: 0x0203,
  LOGIC_ABORT: 0x0204,
  LOGIC_SET_TRIGGER: 0x0205,
  LOGIC_GET_BLOCK: 0x0206,
  LOGIC_STREAM_START: 0x0207,
  LOGIC_STREAM_STOP: 0x0208,
  // Generator
  GEN_CONFIGURE: 0x0301,
  GEN_ENABLE: 0x0302,
  GEN_DISABLE: 0x0303,
  GEN_SET_ARB: 0x0304,
  GEN_SET_MODULATION: 0x0305,
  GEN_SYNC_PHASE: 0x0306,
  GEN_GET_STATE: 0x0307,
  // Stream / diagnostics
  STREAM_ACK: 0x0401,
  STREAM_ABORT: 0x0402,
  GET_DIAGNOSTICS: 0x0403,
  SET_LED: 0x0404,
  // DFU
  DFU_ENTER: 0x0501,
  // ESP32 Spectrum Analyzer
  SPECTRUM_CONFIGURE: 0x0601,
  SPECTRUM_START: 0x0602,
  SPECTRUM_STOP: 0x0603,
  SPECTRUM_GET_FRAME: 0x0604,
  SPECTRUM_SET_MARKER: 0x0605,
  SPECTRUM_GET_PEAKS: 0x0606,
  SPECTRUM_SET_WATERFALL: 0x0607,
});

export const RESPONSE_FLAG = 0x8000;
export const STREAM_FLAG = 0x9000;

export const STREAM_ID = Object.freeze({
  SCOPE: 0x9000,
  LOGIC: 0x9001,
  GEN_MONITOR: 0x9002,
  SPECTRUM: 0x9003,
});

export const ERR = Object.freeze({
  OK: 0x0000,
  BAD_LENGTH: 0x0001,
  BAD_CRC: 0x0002,
  UNSUPPORTED_CMD: 0x0003,
  INVALID_STATE: 0x0004,
  BUSY: 0x0005,
  OVERRUN: 0x0006,
  TIMEOUT: 0x0007,
  BAD_PARAM: 0x0008,
  FLASH_ERROR: 0x0009,
  USB_ERROR: 0x000a,
  NOT_IMPLEMENTED: 0x000b,
});

export const ERR_NAME = Object.fromEntries(
  Object.entries(ERR).map(([k, v]) => [v, k])
);

export const MODE = Object.freeze({
  IDLE: 0,
  SCOPE: 1,
  LOGIC: 2,
  GEN: 3,
  COMBINED: 4,
  SPECTRUM: 5,
});

export const TRIGGER_MODE = Object.freeze({ AUTO: 0, NORMAL: 1, SINGLE: 2 });
export const TRIGGER_SLOPE = Object.freeze({ RISING: 0, FALLING: 1, BOTH: 2 });
export const SCOPE_RANGE = Object.freeze([1, 2, 5, 10]); // ±V
export const LOGIC_ENCODING = Object.freeze({ RAW: 0, RLE16: 1 });

export const WAVEFORM = Object.freeze({
  SINE: 0,
  SQUARE: 1,
  TRIANGLE: 2,
  RAMP_UP: 3,
  RAMP_DOWN: 4,
  DC: 5,
  NOISE: 6,
  ARB: 7,
  PULSE: 8,
});

export const WAVEFORM_NAME = Object.freeze([
  '正弦波', '方波', '三角波', '递增锯齿', '递减锯齿', '直流', '噪声', '任意波', '脉冲',
]);

export const MOD_TYPE = Object.freeze({
  NONE: 0, AM: 1, FM: 2, PM: 3, SWEEP: 4, BURST: 5,
});

export const FEATURE = Object.freeze({
  SCOPE: 1 << 0,
  LOGIC: 1 << 1,
  GEN: 1 << 2,
  PSRAM: 1 << 3,
  RLE: 1 << 4,
  DFU: 1 << 5,
  SPECTRUM: 1 << 6,
});

export const DEFAULT_INFO = Object.freeze({
  protocolVersion: 0x0101,
  firmwareVersion: 0x0100,
  hardwareRev: 2,
  featureFlags: 0x7f,
  psramBytes: 8 * 1024 * 1024,
  scopeMaxSps: 1000000,
  logicMaxSps: 50000000,
  genMaxSps: 10000000,
  adcBits: 12,
  dacBits: 12,
  serial: 'LAB2350-SIM0001',
});

export const CMD_NAME = Object.fromEntries(
  Object.entries(CMD).map(([k, v]) => [v, k])
);
