/**
 * Lab2350 USB Protocol v1.0 — firmware-side reference codec (portable C11).
 * Matches src/js/protocol/codec.js bit-for-bit.
 */
#include "lab2350_protocol.h"
#include <string.h>

static uint32_t s_crc_table[256];
static bool s_crc_ready = false;

static void lab2350_crc_init(void) {
    for (uint32_t i = 0; i < 256; i++) {
        uint32_t c = i;
        for (int k = 0; k < 8; k++) {
            c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        }
        s_crc_table[i] = c;
    }
    s_crc_ready = true;
}

uint32_t lab2350_crc32(const uint8_t *data, size_t len) {
    if (!s_crc_ready) lab2350_crc_init();
    uint32_t c = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; i++) {
        c = s_crc_table[(c ^ data[i]) & 0xFFu] ^ (c >> 8);
    }
    return c ^ 0xFFFFFFFFu;
}

static inline void put_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu); p[1] = (uint8_t)(v >> 8);
}
static inline void put_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}
static inline uint16_t get_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static inline uint32_t get_le32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

size_t lab2350_encode_frame(uint8_t *out, size_t out_cap, uint16_t seq,
                            uint16_t cmd, uint8_t flags,
                            const uint8_t *payload, size_t payload_len) {
    if (!out || payload_len > LAB2350_MAX_PAYLOAD) return 0;
    const size_t total = LAB2350_HEADER_SIZE + payload_len + LAB2350_CRC_SIZE;
    if (out_cap < total) return 0;
    if (payload_len && !payload) return 0;

    put_le32(out + 0, LAB2350_FRAME_MAGIC);
    put_le16(out + 4, seq);
    out[6] = LAB2350_PROTOCOL_VERSION;
    out[7] = flags;
    put_le16(out + 8, cmd);
    put_le32(out + 10, (uint32_t)payload_len);
    put_le16(out + 14, 0);
    if (payload_len) memcpy(out + LAB2350_HEADER_SIZE, payload, payload_len);
    put_le32(out + LAB2350_HEADER_SIZE + payload_len,
             lab2350_crc32(out, LAB2350_HEADER_SIZE + payload_len));
    return total;
}

lab2350_parse_result_t lab2350_decode_frame(const uint8_t *buf, size_t len,
                                            lab2350_frame_hdr_t *hdr,
                                            const uint8_t **payload,
                                            uint32_t *crc) {
    if (!buf || len < LAB2350_HEADER_SIZE + LAB2350_CRC_SIZE) return LAB2350_PARSE_INCOMPLETE;
    if (get_le32(buf) != LAB2350_FRAME_MAGIC) return LAB2350_PARSE_BAD_MAGIC;
    uint32_t plen = get_le32(buf + 10);
    if (plen > LAB2350_MAX_PAYLOAD) return LAB2350_PARSE_TOO_LARGE;
    size_t total = LAB2350_HEADER_SIZE + (size_t)plen + LAB2350_CRC_SIZE;
    if (len < total) return LAB2350_PARSE_INCOMPLETE;
    uint32_t expected = lab2350_crc32(buf, LAB2350_HEADER_SIZE + plen);
    uint32_t actual = get_le32(buf + LAB2350_HEADER_SIZE + plen);
    if (expected != actual) return LAB2350_PARSE_BAD_CRC;
    if (hdr) {
        hdr->magic = get_le32(buf);
        hdr->seq = get_le16(buf + 4);
        hdr->version = buf[6];
        hdr->flags = buf[7];
        hdr->cmd = get_le16(buf + 8);
        hdr->length = plen;
        hdr->reserved = get_le16(buf + 14);
    }
    if (payload) *payload = buf + LAB2350_HEADER_SIZE;
    if (crc) *crc = actual;
    return LAB2350_PARSE_OK;
}
