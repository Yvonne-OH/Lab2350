#pragma once
#include "lab2350_protocol.h"
#include <math.h>
#include <stdbool.h>
#define DEPTH 2048
#define ARB 256
typedef struct {
    unsigned rate,n,source,mask;
    uint16_t l_pattern,l_mask,l_edge_mask;
    bool ready;
    lab2350_scope_config_t s;
    lab2350_logic_config_t l;
} block;
static inline int window_start(const block *b, bool digital, const uint16_t *a, const uint16_t *d){
    unsigned pre=digital?b->l.pre_trigger_samples:b->s.pre_trigger_samples;
    unsigned mode=digital?b->l.trigger_mode:b->s.trigger_mode;
    if(!mode)return 0;
    for(unsigned i=pre?pre:1;i<pre+b->n;i++){
        if(digital){
            const lab2350_logic_config_t *l=&b->l;
            unsigned pat=b->l_mask||b->l_edge_mask||b->l_pattern?b->l_pattern:l->pattern;
            unsigned msk=b->l_mask||b->l_edge_mask||b->l_pattern?b->l_mask:l->mask;
            unsigned emsk=b->l_mask||b->l_edge_mask||b->l_pattern?b->l_edge_mask:l->edge_mask;
            unsigned cur=d[i]&0x0FFFu,prev=d[i-1]&0x0FFFu;
            unsigned diff=(cur^prev)&emsk;
            if(((cur^pat)&msk)==0 && (!emsk ||
                (diff & (l->edge_type==2?0x0FFFu:l->edge_type?~cur:cur))))return i-pre;
        }else{
            const lab2350_scope_config_t *s=&b->s;
            bool before=a[i-1]>=s->trigger_level,after=a[i]>=s->trigger_level;
            if(before!=after && (s->trigger_slope==2 || after==!s->trigger_slope))return i-pre;
        }
    }
    return -1;
}
static inline bool synth(uint8_t *w,lab2350_gen_config_t g,const uint16_t *arb,unsigned loaded,float voltsPerCode,float zeroV){
    if(g.channel||g.flags||g.reserved||g.waveform>8||
       !(g.frequency_hz>=10&&g.frequency_hz<=100000&&g.duty>0&&g.duty<1&&
         fabsf(g.phase_deg)<=360&&g.amplitude_vpp>=0&&isfinite(g.offset_v))||
       (g.waveform==7 && (loaded!=ARB||g.arb_length!=ARB))) return false;
    bool fixed=!g.amplitude_vpp && !g.offset_v && g.waveform<3 && !voltsPerCode;
    if(!fixed && !(fabsf(voltsPerCode)>1e-7f))return false;
    unsigned rng=123;
    for(unsigned i=0;i<256;i++){
        float x=i/256.f+g.phase_deg/360.f;
        x-=floorf(x);
        float y;
        switch(g.waveform){
        case 0:y=sinf(6.283185307f*x);break;
        case 1:case 8:y=x<g.duty?1:-1;break;
        case 2:y=1-4*fabsf(x-.5f);break;
        case 3:y=x*2-1;break;
        case 4:y=1-x*2;break;
        case 5:y=0;break;
        case 6:rng=rng*1664525u+1013904223u;y=(rng>>16)/32767.5f-1;break;
        default:y=arb[(unsigned)(x*256)&255]/2047.5f-1;
        }
        float code=fixed?128+y*96:(g.offset_v+.5f*g.amplitude_vpp*y-zeroV)/voltsPerCode;
        if(!(code>=32&&code<=224))return false;
        w[i]=(uint8_t)(code+.5f);
    }
    return true;
}
