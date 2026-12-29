/**
 * Lab2350 USB Protocol v1.0 — RP2350 firmware-side reference header.
 * Little-endian, packed structures, no padding. Must match docs/PROTOCOL.md
 * and src/js/protocol/constants.js.
 */
#ifndef LAB2350_PROTOCOL_H
#define LAB2350_PROTOCOL_H

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

#define LAB2350_PROTOCOL_VERSION   0x01u /* v1.1, minor encoded in GET_INFO protocolVersion */
#define LAB2350_FRAME_MAGIC        0x4C423235u /* "LB25" */
#define LAB2350_HEADER_SIZE        16u
#define LAB2350_CRC_SIZE           4u
#define LAB2350_MAX_PAYLOAD        65536u
#define LAB2350_USB_VID            0x2E8Au
#define LAB2350_USB_PID            0x2350u

/* flags */
#define LAB2350_F_FRAG_FIRST       0x01u
#define LAB2350_F_FRAG_LAST        0x02u
#define LAB2350_F_SINGLE_FRAME     0x03u
#define LAB2350_F_ACK_REQ          0x04u
#define LAB2350_F_ERROR            0x08u
#define LAB2350_F_STREAM           0x10u
#define LAB2350_F_TIMESTAMPED      0x20u
#define LAB2350_F_STREAM_END       0x40u

#define LAB2350_RESPONSE_FLAG      0x8000u
#define LAB2350_STREAM_FLAG        0x9000u

typedef enum {
    LAB2350_CMD_GET_INFO           = 0x0001u,
    LAB2350_CMD_SET_MODE           = 0x0002u,
    LAB2350_CMD_PING               = 0x0003u,
    LAB2350_CMD_GET_STATUS         = 0x0004u,
    LAB2350_CMD_RESET              = 0x0005u,
    LAB2350_CMD_SET_TIMEBASE       = 0x0006u,
    LAB2350_CMD_GET_CAPABILITIES   = 0x0007u,

    LAB2350_CMD_SCOPE_CONFIGURE    = 0x0101u,
    LAB2350_CMD_SCOPE_ARM          = 0x0102u,
    LAB2350_CMD_SCOPE_FORCE        = 0x0103u,
    LAB2350_CMD_SCOPE_ABORT        = 0x0104u,
    LAB2350_CMD_SCOPE_SET_TRIGGER  = 0x0105u,
    LAB2350_CMD_SCOPE_GET_BLOCK    = 0x0106u,
    LAB2350_CMD_SCOPE_STREAM_START = 0x0107u,
    LAB2350_CMD_SCOPE_STREAM_STOP  = 0x0108u,

    LAB2350_CMD_LOGIC_CONFIGURE    = 0x0201u,
    LAB2350_CMD_LOGIC_ARM          = 0x0202u,
    LAB2350_CMD_LOGIC_FORCE        = 0x0203u,
    LAB2350_CMD_LOGIC_ABORT        = 0x0204u,
    LAB2350_CMD_LOGIC_SET_TRIGGER  = 0x0205u,
    LAB2350_CMD_LOGIC_GET_BLOCK    = 0x0206u,
    LAB2350_CMD_LOGIC_STREAM_START = 0x0207u,
    LAB2350_CMD_LOGIC_STREAM_STOP  = 0x0208u,

    LAB2350_CMD_GEN_CONFIGURE      = 0x0301u,
    LAB2350_CMD_GEN_ENABLE         = 0x0302u,
    LAB2350_CMD_GEN_DISABLE        = 0x0303u,
    LAB2350_CMD_GEN_SET_ARB        = 0x0304u,
    LAB2350_CMD_GEN_SET_MODULATION = 0x0305u,
    LAB2350_CMD_GEN_SYNC_PHASE     = 0x0306u,
    LAB2350_CMD_GEN_GET_STATE      = 0x0307u,

    LAB2350_CMD_STREAM_ACK         = 0x0401u,
    LAB2350_CMD_STREAM_ABORT       = 0x0402u,
    LAB2350_CMD_GET_DIAGNOSTICS    = 0x0403u,
    LAB2350_CMD_SET_LED            = 0x0404u,

    LAB2350_CMD_DFU_ENTER          = 0x0501u,
    LAB2350_CMD_SPEC_CONFIGURE     = 0x0601u,
    LAB2350_CMD_SPEC_START         = 0x0602u,
    LAB2350_CMD_SPEC_STOP          = 0x0603u,
    LAB2350_CMD_SPEC_GET_FRAME     = 0x0604u,
    LAB2350_CMD_SPEC_SET_MARKER    = 0x0605u,
    LAB2350_CMD_SPEC_GET_PEAKS     = 0x0606u,
    LAB2350_CMD_SPEC_SET_WATERFALL = 0x0607u
} lab2350_cmd_t;

typedef enum {
    LAB2350_STREAM_SCOPE    = 0x9000u,
    LAB2350_STREAM_LOGIC    = 0x9001u,
    LAB2350_STREAM_GEN_MON  = 0x9002u,
    LAB2350_STREAM_SPECTRUM = 0x9003u
} lab2350_stream_id_t;

typedef enum {
    LAB2350_ERR_OK               = 0x0000u,
    LAB2350_ERR_BAD_LENGTH       = 0x0001u,
    LAB2350_ERR_BAD_CRC          = 0x0002u,
    LAB2350_ERR_UNSUPPORTED_CMD  = 0x0003u,
    LAB2350_ERR_INVALID_STATE    = 0x0004u,
    LAB2350_ERR_BUSY             = 0x0005u,
    LAB2350_ERR_OVERRUN          = 0x0006u,
    LAB2350_ERR_TIMEOUT          = 0x0007u,
    LAB2350_ERR_BAD_PARAM        = 0x0008u,
    LAB2350_ERR_FLASH_ERROR      = 0x0009u,
    LAB2350_ERR_USB_ERROR        = 0x000Au,
    LAB2350_ERR_NOT_IMPLEMENTED  = 0x000Bu
} lab2350_err_t;

typedef enum { LAB2350_MODE_IDLE = 0, LAB2350_MODE_SCOPE, LAB2350_MODE_LOGIC, LAB2350_MODE_GEN, LAB2350_MODE_COMBINED, LAB2350_MODE_SPECTRUM } lab2350_mode_t;
typedef enum { LAB2350_TRIG_AUTO = 0, LAB2350_TRIG_NORMAL, LAB2350_TRIG_SINGLE } lab2350_trig_mode_t;
typedef enum { LAB2350_SLOPE_RISING = 0, LAB2350_SLOPE_FALLING, LAB2350_SLOPE_BOTH } lab2350_slope_t;
typedef enum { LAB2350_ENC_RAW = 0, LAB2350_ENC_RLE16 = 1 } lab2350_logic_enc_t;
typedef enum {
    LAB2350_WAVE_SINE = 0, LAB2350_WAVE_SQUARE, LAB2350_WAVE_TRIANGLE,
    LAB2350_WAVE_RAMP_UP, LAB2350_WAVE_RAMP_DOWN, LAB2350_WAVE_DC,
    LAB2350_WAVE_NOISE, LAB2350_WAVE_ARB, LAB2350_WAVE_PULSE
} lab2350_wave_t;
typedef enum {
    LAB2350_MOD_NONE = 0, LAB2350_MOD_AM, LAB2350_MOD_FM,
    LAB2350_MOD_PM, LAB2350_MOD_SWEEP, LAB2350_MOD_BURST
} lab2350_mod_t;

#define LAB2350_FEATURE_SCOPE  (1u << 0)
#define LAB2350_FEATURE_LOGIC  (1u << 1)
#define LAB2350_FEATURE_GEN    (1u << 2)
#define LAB2350_FEATURE_PSRAM  (1u << 3)
#define LAB2350_FEATURE_RLE    (1u << 4)
#define LAB2350_FEATURE_DFU    (1u << 5)
#define LAB2350_FEATURE_SPECTRUM (1u << 6)

/* Wire frame header (16 bytes) */
typedef struct __attribute__((packed)) {
    uint32_t magic;
    uint16_t seq;
    uint8_t  version;
    uint8_t  flags;
    uint16_t cmd;
    uint32_t length;
    uint16_t reserved;
} lab2350_frame_hdr_t;

_Static_assert(sizeof(lab2350_frame_hdr_t) == LAB2350_HEADER_SIZE, "frame header must be 16 bytes");

/* Payload structures */
typedef struct __attribute__((packed)) {
    uint16_t protocol_version;
    uint16_t firmware_version;
    uint32_t hardware_rev;
    uint32_t feature_flags;
    uint32_t psram_bytes;
    uint32_t scope_max_sps;
    uint32_t logic_max_sps;
    uint32_t gen_max_sps;
    uint16_t adc_bits;
    uint16_t dac_bits;
    char     serial[32];
} lab2350_info_t;

typedef struct __attribute__((packed)) {
    uint32_t scope_channels, logic_channels, gen_channels;
    uint32_t scope_max_depth, logic_max_depth, arb_max_points;
    uint32_t scope_rate_flags, logic_rate_flags, reserved;
    uint8_t  usb_high_speed, dma_channels, pio_sm_count;
    uint8_t  pad[9];
} lab2350_capabilities_t;

typedef struct __attribute__((packed)) {
    uint8_t  state, active_mode, channel_active_mask, reserved;
    uint32_t uptime_ms, temperature_mdegC, buffer_used_bytes;
    uint32_t samples_delivered, samples_dropped, crc_error_count, usb_error_count;
} lab2350_status_t;

typedef struct __attribute__((packed)) {
    uint16_t error_code, failed_cmd;
    uint32_t detail;
} lab2350_error_payload_t;

typedef struct __attribute__((packed)) {
    uint32_t sample_rate, record_length;
    uint16_t channel_mask;
    uint8_t  coupling, range;
    uint32_t pre_trigger_samples;
    uint8_t  trigger_mode, trigger_source, trigger_slope, flags;
    float    trigger_level;
    uint32_t holdoff_ns;
    uint16_t probe_attenuation_x10;
    uint8_t  reserved[6];
} lab2350_scope_config_t;

typedef struct __attribute__((packed)) {
    uint32_t sample_rate, record_length;
    uint8_t  channel_mask, encoding, trigger_mode, unused;
    uint32_t pre_trigger_samples;
    uint8_t  pattern, mask, edge_mask, edge_type;
    uint32_t reserved;
} lab2350_logic_config_t;

typedef struct __attribute__((packed)) {
    uint8_t  channel, waveform, flags, reserved;
    float    frequency_hz, amplitude_vpp, offset_v, phase_deg, duty;
    uint32_t arb_length;
} lab2350_gen_config_t;

typedef struct __attribute__((packed)) {
    uint8_t  channel, mod_type;
    uint8_t  reserved[2];
    float    mod_freq_hz, mod_depth_or_dev, sweep_start_hz, sweep_stop_hz;
    uint32_t burst_cycles;
} lab2350_mod_config_t;

typedef struct __attribute__((packed)) {
    uint16_t last_seq;
    uint32_t credits, resume_seq;
} lab2350_stream_ack_t;


/* ESP32 spectrum analyzer (Protocol v1.1) */
typedef struct __attribute__((packed)) {
    uint32_t center_hz;
    uint32_t span_hz;
    uint32_t rbw_hz;
    int16_t  ref_level_dbm;
    uint8_t  attenuation_db;
    uint8_t  detector;       /* 0=peak, 1=RMS, 2=sample */
    uint8_t  avg_count;
    uint16_t fft_size;
    uint8_t  reserved;
} lab2350_spectrum_config_t;

typedef struct __attribute__((packed)) {
    uint64_t timestamp_ns;
    uint32_t center_hz;
    uint32_t span_hz;
    uint32_t rbw_hz;
    int16_t  ref_level_dbm;
    uint8_t  attenuation_db;
    uint8_t  detector;
    uint16_t bin_count;
    uint16_t fft_size;
    int16_t  bins[];         /* centi-dBm (dBm * 100), little-endian */
} lab2350_spectrum_frame_t;

/* Codec API */
uint32_t lab2350_crc32(const uint8_t *data, size_t len);

/** Encode one complete frame (header + payload + crc32) into out.
 *  out must have at least LAB2350_HEADER_SIZE + payload_len + LAB2350_CRC_SIZE bytes.
 *  Returns total encoded bytes, or 0 on error. */
size_t lab2350_encode_frame(uint8_t *out, size_t out_cap, uint16_t seq,
                            uint16_t cmd, uint8_t flags,
                            const uint8_t *payload, size_t payload_len);

typedef enum {
    LAB2350_PARSE_INCOMPLETE = 0,
    LAB2350_PARSE_OK = 1,
    LAB2350_PARSE_BAD_MAGIC = 2,
    LAB2350_PARSE_BAD_CRC = 3,
    LAB2350_PARSE_TOO_LARGE = 4
} lab2350_parse_result_t;

/** Decode one frame from a contiguous buffer. */
lab2350_parse_result_t lab2350_decode_frame(const uint8_t *buf, size_t len,
                                            lab2350_frame_hdr_t *hdr,
                                            const uint8_t **payload,
                                            uint32_t *crc);

#ifdef __cplusplus
}
#endif
#endif /* LAB2350_PROTOCOL_H */
