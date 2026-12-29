#include "acquisition.h"
#include "pico/unique_id.h"
#include "tusb.h"
#include "lab2350_protocol.h"
#include <string.h>
#include <math.h>

extern char serial_id[32];
static uint8_t rx[640],tx[8300];
static unsigned used;
static uint32_t last_byte,lease;
static bool output;
static float hz,slope,intercept;
static uint16_t arb[ARB];
static unsigned last_error,loaded,ram,credits,stream_seq,frames_tx,frames_rx;
static block *stream;
static unsigned read32(const void *p){unsigned v;memcpy(&v,p,4);return v;}
static unsigned read16(const void *p){uint16_t v;memcpy(&v,p,2);return v;}
static lab2350_status_t status;

static block scope,logic;
static uint32_t ms(void){return to_ms_since_boot(get_absolute_time());}
#if C5_BRIDGE
#include "c5_bridge.h"
#include "panel.h"
#endif
static void off(void){stop_output();output=false;hz=0;}
static void reset_session(void){
#if C5_BRIDGE
    usb_seen=false;session_key=0;wire_release();
#endif
    off(); stream=NULL;credits=loaded=used=0;slope=intercept=0; scope=(block){0}; logic=(block){0};
}
void tud_umount_cb(void){reset_session();}
void tud_suspend_cb(bool remote_wakeup_en){reset_session();}

static void send_frame(lab2350_frame_hdr_t h,unsigned cmd,unsigned flags,const void *p,unsigned n){
    size_t len=lab2350_encode_frame(tx,sizeof tx,h.seq,cmd,3|flags,p,n);
    if(!len || tud_vendor_write_available()<len || tud_vendor_write(tx,len)!=len){
        status.usb_error_count++;stream=NULL;off();return;
    }
    frames_tx++;tud_vendor_write_flush();
}
static void reply(lab2350_frame_hdr_t h,const void *p,unsigned n){
    send_frame(h,h.cmd|0x8000,0,p,n);
}
static void error(lab2350_frame_hdr_t h,unsigned code){
    lab2350_error_payload_t e={code,h.cmd,0};
    last_error=code;off();stream=NULL;
    send_frame(h,h.cmd|0x8000,8,&e,sizeof e);
}
#define REQUIRE(x,code) do{if(!(x))return error(h,code);}while(0)
#define SIZE(n) REQUIRE(h.length==(n),1)
static void execute(lab2350_frame_hdr_t h,const uint8_t *p){
    frames_rx++;REQUIRE(h.version==1 && (h.flags==3 || (h.cmd==0x401 && h.flags==7)) && !h.reserved,8);
#if C5_BRIDGE
    usb_seen=true;usb_at=ms();
#endif
    bool digital=(h.cmd>>8)==2;
    block *b=digital?&logic:&scope;
    switch(h.cmd){
    case LAB2350_CMD_GET_INFO:{
        SIZE(0);
        lab2350_info_t i={0x101,0x102,0x53504d41,3|(ram?8:0)|(DAC_BOARD?4:0)|(AFE?256:0)|(SPOTPEAR_PSRAM_FITTED?512:0),ram,
            AFE?16000000:250000,5000000,DAC_BOARD?25600000:0,AFE?8:12,DAC_BOARD?8:0,{0}};
#if C5_BRIDGE
        i.feature_flags|=1024;i.firmware_version=0x104;
#endif
        memcpy(i.serial,serial_id,32);
        return reply(h,&i,sizeof i);}
#if C5_BRIDGE
    case 0x701:
    case 0x702:{
        SIZE(0);uint8_t data[48];
        bridge_poll(h.cmd==0x702,status.samples_delivered,data);
        return reply(h,data,sizeof data);}
#endif
    case LAB2350_CMD_GET_CAPABILITIES:{
        SIZE(0);
        lab2350_capabilities_t c={1+AFE,12,DAC_BOARD,DEPTH,DEPTH,DAC_BOARD?ARB:0,AFE?8:7,7,0,0,1+DAC_BOARD,1+DAC_BOARD,{0}};
        return reply(h,&c,sizeof c);}
    case LAB2350_CMD_PING:{
        SIZE(4);uint32_t pong[2]={0,ms()};memcpy(pong,p,4);
        lease=ms();return reply(h,pong,8);}
    case LAB2350_CMD_GET_STATUS:
        SIZE(0);status.state=stream?3:(scope.ready||logic.ready?2:0);status.active_mode=stream==&logic?2:stream?1:0;status.uptime_ms=ms();status.channel_active_mask=output;
        status.temperature_mdegC=0xffffffff;
        return reply(h,&status,sizeof status);
    case LAB2350_CMD_SCOPE_CONFIGURE:
    case LAB2350_CMD_LOGIC_CONFIGURE:{
        REQUIRE(!stream,4);
        *b=(block){0};
        SIZE(digital?24:36);
        unsigned rate=read32(p),n=read32(p+4);
        REQUIRE(n>=16 && n<=DEPTH && read32(p+12)<n,8);
        block next={.rate=rate,.n=n,.mask=p[8],.source=8};
        if(digital){
            bool wide=p[9]==2;
            REQUIRE(p[8]==255 && (rate==100000 || rate==1000000 || rate==5000000),8);
            REQUIRE((p[9]==0 || p[9]==2) && p[10]<=2 && p[19]<=2,8);
            if(wide){
                REQUIRE(p[11]==0x0F && p[20]<=0x0F && p[21]<=0x0F && p[22]<=0x0F && !p[23],8);
            }else{
                REQUIRE(!p[11] && !read32(p+20),8);
            }
            next.mask=(unsigned)p[8]|((unsigned)p[11]<<8);
            next.l_pattern=(uint16_t)p[16]|((uint16_t)p[20]<<8);
            next.l_mask=(uint16_t)p[17]|((uint16_t)p[21]<<8);
            next.l_edge_mask=(uint16_t)p[18]|((uint16_t)p[22]<<8);
            REQUIRE(!p[10]||next.l_mask||next.l_edge_mask,8);
            memcpy(&next.l,p,24);
        }else{
            memcpy(&next.s,p,36);
            REQUIRE(!p[9]&&p[16]<=2&&p[18]<=2&&isfinite(next.s.trigger_level)&&
                !p[19]&&next.s.holdoff_ns<=10000000&&!read32(p+28)&&!read32(p+32),8);
            if(AFE){
                REQUIRE(rate==16000000&&p[8]&&p[8]<=3&&p[17]<2&&(!p[16]||(p[8]&(1<<p[17])))&&
                  p[10]<=1&&!(p[11]&~5),8);
            }else{
                REQUIRE(p[8]==1 && !p[10]&&!p[11]&&(rate==10000||rate==100000||rate==250000),8);
                next.source=p[17];REQUIRE(next.source==0||next.source==1||next.source==8,8);
#if C5_BRIDGE
                REQUIRE(next.source!=1,8);
#endif
                next.s.trigger_source=0;
            }
        }
        *b=next;
        uint64_t ns=time_us_64()*1000;
        uint8_t ack[14];memcpy(ack,&ns,8);memcpy(ack+8,p,6);
        return reply(h,ack,14);}
    case LAB2350_CMD_SCOPE_SET_TRIGGER:
    case LAB2350_CMD_LOGIC_SET_TRIGGER:{
        SIZE(digital?12:16);REQUIRE(!stream&&b->n,4);
        if(digital){
            bool wide=b->l.encoding==2;
            REQUIRE(p[0]<=2&&p[4]<=2&&read32(p+8)<b->n,8);
            if(wide)REQUIRE(p[5]<=0x0F&&p[6]<=0x0F&&p[7]<=0x0F,8);
            else REQUIRE(!p[5]&&!p[6]&&!p[7],8);
            uint16_t pat=(uint16_t)p[1]|((uint16_t)p[5]<<8);
            uint16_t msk=(uint16_t)p[2]|((uint16_t)p[6]<<8);
            uint16_t emsk=(uint16_t)p[3]|((uint16_t)p[7]<<8);
            REQUIRE(!p[0]||msk||emsk,8);
            b->l.trigger_mode=p[0];b->l.pattern=p[1];b->l.mask=p[2];
            b->l.edge_mask=p[3];b->l.edge_type=p[4];b->l.pre_trigger_samples=read32(p+8);
            b->l_pattern=pat;b->l_mask=msk;b->l_edge_mask=emsk;
        }else{
            float level;memcpy(&level,p+4,4);
            REQUIRE(p[0]<=2&&p[1]<=AFE&&(b->mask&(1u<<p[1]))&&p[2]<=2&&!p[3]&&isfinite(level)&&
                    read32(p+8)<=10000000&&read32(p+12)<b->n,8);
            b->s.trigger_mode=p[0];b->s.trigger_source=p[1];b->s.trigger_slope=p[2];
            b->s.trigger_level=level;b->s.holdoff_ns=read32(p+8);b->s.pre_trigger_samples=read32(p+12);
        }
        b->ready=false;return reply(h,NULL,0);}
    case LAB2350_CMD_SCOPE_FORCE:
    case LAB2350_CMD_LOGIC_FORCE:
    case LAB2350_CMD_SCOPE_ARM:
    case LAB2350_CMD_LOGIC_ARM:{
        bool force=(h.cmd&255)==3;SIZE(force?0:4); REQUIRE(b->n&&!stream,4);
        uint64_t ns=time_us_64()*1000;
        block req=*b;
        if(force)req.l.trigger_mode=req.s.trigger_mode=0;
        b->ready=capture(digital,&req);
        if(!force&&read32(p)&&time_us_64()-ns/1000>1000ull*read32(p))b->ready=false;
        if(!b->ready)status.samples_dropped+=b->n;
        REQUIRE(b->ready,7);return reply(h,&ns,8);}
    case LAB2350_CMD_SCOPE_GET_BLOCK:
    case LAB2350_CMD_LOGIC_GET_BLOCK:{
        SIZE(8);REQUIRE(b->ready,4);
        REQUIRE(!(p[0]|p[1]|p[2]|p[3]|p[5]) && p[4]==(digital?b->l.encoding:b->mask),8);
        if(digital){
            if(b->l.encoding==2){
                send_frame(h,0x9001,16,(void*)bits,b->n*2);
            }else{
                static uint8_t bits8[DEPTH];
                for(unsigned i=0;i<b->n;i++)bits8[i]=(uint8_t)bits[i];
                send_frame(h,0x9001,16,bits8,b->n);
            }
        }else{
            send_frame(h,0x9000,16,(void*)samples,b->n*(b->mask==3?4:2));
        }
        b->ready=false;status.samples_delivered+=b->n;
        uint32_t result[2]={b->n,0};return reply(h,result,8);}
    case LAB2350_CMD_SCOPE_ABORT:
    case LAB2350_CMD_LOGIC_ABORT:
        SIZE(0);if(stream==b)stream=NULL;*b=(block){0};return reply(h,NULL,0);
    case LAB2350_CMD_SCOPE_STREAM_START:
    case LAB2350_CMD_LOGIC_STREAM_START:{
        SIZE(12); REQUIRE(!stream && b->n && b->rate==read32(p) &&
            (digital?(p[4]==(b->mask&0xFFu)&&p[5]==b->l.encoding):(read16(p+4)==b->mask)) &&
            read16(p+6)==b->n && read32(p+8)<=32,8);
        stream=b;b->ready=false;credits=read32(p+8);stream_seq=0;lease=ms();
        uint64_t ns=time_us_64()*1000;uint8_t r[12];memcpy(r,&ns,8);memcpy(r+8,p,4);
        return reply(h,r,12);}
    case LAB2350_CMD_STREAM_ACK:
        SIZE(10);REQUIRE(stream&&read32(p+2)<=32-credits&&read32(p+6)==0xffffffff&&read16(p)==(uint16_t)stream_seq,8);
        credits+=read32(p+2);
        if(h.flags&4)reply(h,NULL,0);
        return;
    case LAB2350_CMD_STREAM_ABORT:
        SIZE(0);stream=NULL;return reply(h,NULL,0);
    case LAB2350_CMD_SCOPE_STREAM_STOP:
    case LAB2350_CMD_LOGIC_STREAM_STOP:{
        SIZE(0);stream=NULL;unsigned r[]={status.samples_delivered,status.samples_dropped};return reply(h,r,8);}
    case LAB2350_CMD_GET_DIAGNOSTICS:{
        SIZE(0);unsigned r[10]={frames_tx,frames_rx,status.crc_error_count,0,0,status.samples_dropped};return reply(h,r,40);}
    case LAB2350_CMD_GEN_GET_STATE:{
        SIZE(0);REQUIRE(DAC_BOARD,11);
        unsigned r[8]={1|(output<<8)|(loaded<<16),0,0xffffffff,0,
            lab2350_crc32((uint8_t*)arb,loaded*2),last_error,0,0};
        memcpy(&r[1],&hz,4);return reply(h,r,32);}
    case 0x030b:{
        off();REQUIRE(DAC_BOARD,11);SIZE(1);
        REQUIRE(*p==32||*p==224,8);
        memset(wave,*p,256);hz=1000;return reply(h,p,1);}
    case 0x030a:{
        off();REQUIRE(DAC_BOARD,11);SIZE(8);
        float v[2];memcpy(v,p,8);
        REQUIRE(isfinite(v[0])&&isfinite(v[1])&&fabsf(v[0])<=20&&fabsf(v[1])<=20&&fabsf(v[1]-v[0])>.01f,8);
        slope=(v[1]-v[0])/192;intercept=v[0]-32*slope;return reply(h,NULL,0);}
    case LAB2350_CMD_GEN_SET_ARB:{
        off();REQUIRE(DAC_BOARD,11);REQUIRE(h.length>=10,1);
        unsigned offp=read16(p+4),n=read16(p+6);
        REQUIRE(!read16(p)&&read16(p+2)==ARB&&n&&offp+n<=ARB&&h.length==8+2*n&&(!offp||loaded==offp),8);
        loaded=0;
        for(unsigned i=0;i<n;i++){unsigned v=read16(p+8+i*2);REQUIRE(v<4096,8);arb[offp+i]=v;}
        loaded=offp+n;return reply(h,NULL,0);}
    case LAB2350_CMD_GEN_CONFIGURE:{
        off();REQUIRE(DAC_BOARD,11);SIZE(28);
        lab2350_gen_config_t g;memcpy(&g,p,sizeof g);
        REQUIRE(synth(wave,g,arb,loaded,slope,intercept),8);
        hz=g.frequency_hz;return reply(h,NULL,0);}
    case LAB2350_CMD_GEN_ENABLE:
        SIZE(1);REQUIRE(DAC_BOARD,11);REQUIRE(hz && *p==1 && !output,4);
        REQUIRE(start_output(hz),8);output=true;lease=ms();return reply(h,p,1);
    case LAB2350_CMD_GEN_DISABLE:
        off();SIZE(1);return reply(h,&output,1);
    default:return error(h,3);
    }
}
static void parse(void){
    while(used>=16){
        lab2350_frame_hdr_t h;memcpy(&h,rx,16);
        if(h.magic!=LAB2350_FRAME_MAGIC || h.length>sizeof(rx)-20){
            off();used--;memmove(rx,rx+1,used);continue;
        }
        unsigned len=h.length+20;
        if(used<len)return;
        const uint8_t *p;
        if(lab2350_decode_frame(rx,len,&h,&p,NULL)==LAB2350_PARSE_OK)execute(h,p);
        else {status.crc_error_count++;error(h,2);}
        used-=len;memmove(rx,rx+len,used);
    }
}
static void service(void){
#if C5_BRIDGE
        if(session_key&&ms()-last_seen>3500){wire_release();session_key=0;}
#endif
        if((stream||output) && (!tud_ready() || ms()-lease>1500)){off();stream=NULL;}
        if(used && ms()-last_byte>250){used=0;stream=NULL;off();}
        if(tud_ready() && tud_vendor_available()){
            used+=tud_vendor_read(rx+used,sizeof rx-used);
            last_byte=ms();parse();
        }else if(stream&&credits&&!used&&tud_vendor_write_available()>=9000){
            bool digital=stream==&logic;
            if(!capture(digital,stream)){status.samples_dropped+=stream->n;stream=NULL;off();return;}
            unsigned n=stream->n;
            lab2350_frame_hdr_t h={.seq=++stream_seq};
            if(digital){
                if(stream->l.encoding==2){
                    send_frame(h,0x9001,16,(void*)bits,n*2);
                }else{
                    static uint8_t bits8[DEPTH];
                    for(unsigned i=0;i<n;i++)bits8[i]=(uint8_t)bits[i];
                    send_frame(h,0x9001,16,bits8,n);
                }
            }else{
                send_frame(h,0x9000,16,(void*)samples,n*(stream->mask==3?4:2));
            }
            credits--;status.samples_delivered+=n;
        }
}
int main(void){
    pico_get_unique_board_id_string(serial_id,32);
    ram=engines_init();tud_init(0);
    for(;;){
        tud_task();
        service();
#if C5_BRIDGE
        if(!used)panel_service();
#endif
    }
}
