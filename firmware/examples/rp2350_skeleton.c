/**
 * RP2350 firmware integration skeleton for Lab2350 Protocol v1.0.
 *
 * Copy this file into a pico-sdk (TinyUSB) project and fill in the
 * hardware-specific acquisition / waveform generation hooks marked TODO.
 *
 * Suggested RP2350 resource mapping:
 *   - ADC: 2 × 12-bit SAR @ up to 1 MS/s interleaved, DMA → PSRAM ring buffer
 *   - Logic: PIO SM0 @ up to 50 MS/s, 8-bit IN → DMA → PSRAM
 *   - AWG: PIO SM1/SM2 + 12-bit resistor DAC (or external SPI DAC) @ up to 10 MS/s
 *   - Trigger: comparator / PIO IRQ, pre-trigger ring buffer in PSRAM
 *   - USB: TinyUSB vendor interface, EP1 OUT/IN + EP2 IN (512 B HS)
 */
#include "lab2350_protocol.h"
#include <string.h>

/* ------------------------------------------------------------------------- */
/* USB descriptor constants (TinyUSB)                                        */
/* ------------------------------------------------------------------------- */
#define LAB2350_EP_OUT      0x01u
#define LAB2350_EP_IN       0x81u
#define LAB2350_EP_STREAM   0x82u
#define LAB2350_EP_SIZE_HS  512u
#define LAB2350_EP_SIZE_FS  64u

#define LAB2350_IFACE_CLASS    0xFFu
#define LAB2350_IFACE_SUBCLASS 0x01u
#define LAB2350_IFACE_PROTOCOL 0x00u

/* ------------------------------------------------------------------------- */
/* Device state                                                              */
/* ------------------------------------------------------------------------- */
static lab2350_mode_t s_mode = LAB2350_MODE_IDLE;
static uint16_t s_device_seq = 1;
static uint32_t s_uptime_ms = 0;
static uint32_t s_samples_delivered = 0;
static uint32_t s_samples_dropped = 0;
static uint32_t s_crc_errors = 0;
static lab2350_scope_config_t s_scope;
static lab2350_logic_config_t s_logic;
static lab2350_gen_config_t s_gen[2];

/* TODO: platform hooks — implemented with pico-sdk DMA / PIO / ADC */
extern bool hw_set_scope(const lab2350_scope_config_t *cfg);
extern bool hw_arm_scope(uint32_t timeout_ms, uint64_t *armed_at_ns);
extern bool hw_set_logic(const lab2350_logic_config_t *cfg);
extern bool hw_arm_logic(uint32_t timeout_ms, uint64_t *armed_at_ns);
extern bool hw_set_generator(uint8_t ch, const lab2350_gen_config_t *cfg);
extern bool hw_stream_block(uint16_t stream_id, uint32_t block_index, uint32_t credits);
extern void hw_abort_all(void);
extern uint64_t hw_time_ns(void);
extern void hw_set_led(uint8_t mode, uint8_t brightness, uint16_t rgb565, uint32_t blink_ms);

/* TODO: platform USB send — TinyUSB tud_n(...) */
extern bool usb_send_ep1(const uint8_t *data, size_t len);
extern bool usb_send_ep2(const uint8_t *data, size_t len);

static bool send_response(uint16_t req_cmd, const uint8_t *payload, size_t len, uint8_t flags) {
    uint8_t buf[LAB2350_HEADER_SIZE + 256 + LAB2350_CRC_SIZE];
    if (len > 256) return false;
    size_t n = lab2350_encode_frame(buf, sizeof(buf), s_device_seq++,
                                    req_cmd | LAB2350_RESPONSE_FLAG,
                                    (uint8_t)(LAB2350_F_SINGLE_FRAME | flags),
                                    payload, len);
    return n && usb_send_ep1(buf, n);
}

static bool send_error(uint16_t req_cmd, lab2350_err_t code, uint32_t detail) {
    lab2350_error_payload_t err = { (uint16_t)code, req_cmd, detail };
    return send_response(req_cmd, (const uint8_t *)&err, sizeof(err), LAB2350_F_ERROR);
}

static void handle_info(uint16_t cmd) {
    lab2350_info_t info;
    memset(&info, 0, sizeof(info));
    info.protocol_version = 0x0100u;
    info.firmware_version = 0x0100u;
    info.hardware_rev = 2;
    info.feature_flags = LAB2350_FEATURE_SCOPE | LAB2350_FEATURE_LOGIC |
                         LAB2350_FEATURE_GEN | LAB2350_FEATURE_PSRAM |
                         LAB2350_FEATURE_RLE | LAB2350_FEATURE_DFU;
    info.psram_bytes = 8u * 1024u * 1024u;
    info.scope_max_sps = 1000000u;
    info.logic_max_sps = 50000000u;
    info.gen_max_sps = 10000000u;
    info.adc_bits = 12;
    info.dac_bits = 12;
    strncpy(info.serial, "LAB2350-RP2350", sizeof(info.serial) - 1);
    send_response(cmd, (const uint8_t *)&info, sizeof(info), 0);
}

static void handle_status(uint16_t cmd) {
    lab2350_status_t st;
    memset(&st, 0, sizeof(st));
    st.state = (uint8_t)s_mode;
    st.active_mode = (uint8_t)s_mode;
    st.uptime_ms = s_uptime_ms;
    st.temperature_mdegC = 41000; /* TODO: RP2350 internal temp sensor */
    st.buffer_used_bytes = 0;
    st.samples_delivered = s_samples_delivered;
    st.samples_dropped = s_samples_dropped;
    st.crc_error_count = s_crc_errors;
    send_response(cmd, (const uint8_t *)&st, sizeof(st), 0);
}

/** Main command dispatcher — call from tud_cdc / vendor EP1 OUT receive loop. */
void lab2350_dispatch(const uint8_t *frame, size_t len) {
    lab2350_frame_hdr_t hdr;
    const uint8_t *payload = NULL;
    uint32_t crc = 0;
    lab2350_parse_result_t r = lab2350_decode_frame(frame, len, &hdr, &payload, &crc);
    if (r != LAB2350_PARSE_OK) {
        if (r == LAB2350_PARSE_BAD_CRC) s_crc_errors++;
        return; /* bad frames are silently dropped to avoid error storms */
    }
    if (hdr.version > LAB2350_PROTOCOL_VERSION) {
        send_error(hdr.cmd, LAB2350_ERR_UNSUPPORTED_CMD, hdr.version);
        return;
    }

    switch (hdr.cmd) {
        case LAB2350_CMD_GET_INFO:
            handle_info(hdr.cmd);
            break;
        case LAB2350_CMD_GET_CAPABILITIES: {
            lab2350_capabilities_t cap;
            memset(&cap, 0, sizeof(cap));
            cap.scope_channels = 2; cap.logic_channels = 8; cap.gen_channels = 2;
            cap.scope_max_depth = 262144; cap.logic_max_depth = 8388608;
            cap.arb_max_points = 65536; cap.usb_high_speed = 1;
            cap.dma_channels = 12; cap.pio_sm_count = 4;
            send_response(hdr.cmd, (const uint8_t *)&cap, sizeof(cap), 0);
            break;
        }
        case LAB2350_CMD_SET_MODE: {
            if (hdr.length < 1) { send_error(hdr.cmd, LAB2350_ERR_BAD_LENGTH, hdr.length); break; }
            hw_abort_all();
            s_mode = (lab2350_mode_t)payload[0];
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        }
        case LAB2350_CMD_PING: {
            if (hdr.length < 4) { send_error(hdr.cmd, LAB2350_ERR_BAD_LENGTH, hdr.length); break; }
            uint8_t out[8];
            memcpy(out, payload, 4);
            out[4] = (uint8_t)(s_uptime_ms & 0xFFu);
            out[5] = (uint8_t)((s_uptime_ms >> 8) & 0xFFu);
            out[6] = (uint8_t)((s_uptime_ms >> 16) & 0xFFu);
            out[7] = (uint8_t)((s_uptime_ms >> 24) & 0xFFu);
            send_response(hdr.cmd, out, sizeof(out), 0);
            break;
        }
        case LAB2350_CMD_GET_STATUS:
            handle_status(hdr.cmd);
            break;
        case LAB2350_CMD_SET_TIMEBASE: {
            uint64_t now = hw_time_ns();
            uint8_t out[8];
            for (int i = 0; i < 8; i++) out[i] = (uint8_t)((now >> (8 * i)) & 0xFFu);
            send_response(hdr.cmd, out, sizeof(out), 0);
            break;
        }
        case LAB2350_CMD_RESET:
            hw_abort_all();
            s_mode = LAB2350_MODE_IDLE;
            /* TODO: watchdog reboot or USB re-enumeration */
            break;
        case LAB2350_CMD_SCOPE_CONFIGURE:
            if (hdr.length < sizeof(lab2350_scope_config_t)) { send_error(hdr.cmd, LAB2350_ERR_BAD_LENGTH, hdr.length); break; }
            memcpy(&s_scope, payload, sizeof(s_scope));
            if (!hw_set_scope(&s_scope)) { send_error(hdr.cmd, LAB2350_ERR_BAD_PARAM, s_scope.sample_rate); break; }
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        case LAB2350_CMD_SCOPE_ARM:
        case LAB2350_CMD_SCOPE_FORCE: {
            uint32_t timeout = (hdr.cmd == LAB2350_CMD_SCOPE_ARM && hdr.length >= 4)
                ? (uint32_t)payload[0] | ((uint32_t)payload[1] << 8) |
                  ((uint32_t)payload[2] << 16) | ((uint32_t)payload[3] << 24)
                : 0;
            uint64_t ts = hw_time_ns();
            if (!hw_arm_scope(timeout, &ts)) { send_error(hdr.cmd, LAB2350_ERR_TIMEOUT, timeout); break; }
            uint8_t out[8];
            for (int i = 0; i < 8; i++) out[i] = (uint8_t)((ts >> (8 * i)) & 0xFFu);
            send_response(hdr.cmd, out, sizeof(out), 0);
            break;
        }
        case LAB2350_CMD_SCOPE_GET_BLOCK:
        case LAB2350_CMD_LOGIC_GET_BLOCK: {
            /* Stream frames are emitted on EP2 IN first; response follows on EP1 IN. */
            uint32_t block = (hdr.length >= 4)
                ? (uint32_t)payload[0] | ((uint32_t)payload[1] << 8) |
                  ((uint32_t)payload[2] << 16) | ((uint32_t)payload[3] << 24) : 0;
            uint16_t id = (hdr.cmd == LAB2350_CMD_SCOPE_GET_BLOCK)
                ? LAB2350_STREAM_SCOPE : LAB2350_STREAM_LOGIC;
            if (!hw_stream_block(id, block, 64)) { send_error(hdr.cmd, LAB2350_ERR_OVERRUN, block); break; }
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        }
        case LAB2350_CMD_LOGIC_CONFIGURE:
            if (hdr.length < sizeof(lab2350_logic_config_t)) { send_error(hdr.cmd, LAB2350_ERR_BAD_LENGTH, hdr.length); break; }
            memcpy(&s_logic, payload, sizeof(s_logic));
            if (!hw_set_logic(&s_logic)) { send_error(hdr.cmd, LAB2350_ERR_BAD_PARAM, s_logic.sample_rate); break; }
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        case LAB2350_CMD_GEN_CONFIGURE:
            if (hdr.length < sizeof(lab2350_gen_config_t) || payload[0] > 1) {
                send_error(hdr.cmd, LAB2350_ERR_BAD_PARAM, hdr.length); break;
            }
            memcpy(&s_gen[payload[0]], payload, sizeof(lab2350_gen_config_t));
            if (!hw_set_generator(payload[0], &s_gen[payload[0]])) {
                send_error(hdr.cmd, LAB2350_ERR_BAD_PARAM, payload[0]); break;
            }
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        case LAB2350_CMD_SET_LED:
            if (hdr.length >= 5) hw_set_led(payload[0], payload[1],
                (uint16_t)((uint16_t)payload[2] | ((uint16_t)payload[3] << 8)),
                (uint32_t)payload[4]);
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        case LAB2350_CMD_SCOPE_ABORT:
        case LAB2350_CMD_LOGIC_ABORT:
        case LAB2350_CMD_STREAM_ABORT:
        case LAB2350_CMD_STREAM_ACK:
            hw_abort_all();
            send_response(hdr.cmd, NULL, 0, 0);
            break;
        default:
            send_error(hdr.cmd, LAB2350_ERR_UNSUPPORTED_CMD, 0);
            break;
    }
}
