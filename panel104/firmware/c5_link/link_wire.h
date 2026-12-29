#pragma once
#include <stdint.h>
#include <string.h>
enum { LINK_HELLO=1, LINK_STATUS=2, LINK_SCAN=3, LINK_NOP=4, LINK_PANEL=5, LINK_ERROR=127 };
typedef struct {
    uint32_t magic;
    uint16_t seq;
    uint8_t version,op;
    uint32_t nonce,uptime,delivered,errors,scan_id;
    int8_t dbm[13];
    uint8_t scan_state;
    uint8_t reserved[18];
    uint32_t crc;
} link_packet;
typedef char link_size_check[sizeof(link_packet)==64?1:-1];
static inline uint32_t link_crc(const link_packet *p){
    uint32_t c=~0u;
    const uint8_t *v=(const uint8_t*)p;
    for(int i=0;i<60;i++){
        c^=v[i];
        for(int j=0;j<8;j++)c=(c>>1)^(0xedb88320u & (0u-(c&1)));
    }
    return ~c;
}
static inline void seal(link_packet *p){
    p->magic=0x3543424c;p->version=1;p->crc=link_crc(p);
}
static inline int valid_link(const link_packet *p){
    return p->magic==0x3543424c&&p->version==1&&p->crc==link_crc(p);
}
static inline int matched_link(const link_packet *q,const link_packet *a){
    return valid_link(a)&&a->seq==q->seq&&a->nonce==q->nonce&&a->op==(q->op|128);
}
typedef struct {
    uint32_t session,last,delivered,errors;
    uint16_t previous;
} link_peer;
static inline int peer_request(link_peer *s,const link_packet *q,link_packet *a,uint32_t now){
    memset(a,0,sizeof(*a));a->uptime=now;a->seq=q->seq;a->nonce=q->nonce;
    if(now-s->last>2500)s->session=0;
    if(!valid_link(q)||!q->nonce||q->op<1||q->op>5||
        (q->op!=LINK_HELLO&&(!s->session||q->nonce!=s->session||q->seq!=(uint16_t)(s->previous+1)))){
        s->errors++;s->session=0;a->op=LINK_ERROR;return 0;
    }
    s->session=q->nonce;s->previous=q->seq;s->last=now;
    if(q->op!=LINK_NOP)s->delivered=q->delivered;
    a->op=q->op|128;a->delivered=s->delivered;a->errors=s->errors;
    return q->op;
}
// Panel transactions only. Never alias the legacy STATUS/SCAN body.
enum { IDLE=0, ADC_VIEW=1, LA_VIEW=2, HOST_BUSY=3, NO_TRIGGER=4, BAD_REQUEST=5, POINTS=192 };
typedef struct {
    uint8_t revision,mode,rate,edge;
    uint16_t level;
    uint8_t tag,pad;
} demand;
typedef struct {
    uint8_t revision,state,part,total;
    uint32_t frame;
    uint8_t bytes[32];
} segment;
typedef char panel_check[sizeof(segment)==40 && sizeof(demand)==8 ? 1:-1];
static inline int checks(demand d){
    return d.tag==104 && d.mode<=2 && d.rate<=2 && d.edge<=2 && d.level<=4095 && !d.pad;
}
