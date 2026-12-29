#define main device_main
#include "../firmware/native/main.c"
#undef main
#include <assert.h>
char serial_id[32]="MOCK";
unsigned now;
uint16_t samples[DEPTH*2];
uint16_t bits[DEPTH*2];
uint8_t wave[256];
static uint8_t out[32768];
static unsigned count;
void pico_get_unique_board_id_string(char *id,int n){(void)id;(void)n;}
void tud_init(int port){(void)port;}
void tud_task(void){}
bool tud_ready(void){return true;}
unsigned tud_vendor_available(void){return 0;}
unsigned tud_vendor_read(void*p,unsigned n){(void)p;(void)n;return 0;}
unsigned tud_vendor_write_available(void){return sizeof out-count;}
unsigned tud_vendor_write(const void*p,unsigned n){memcpy(out+count,p,n);count+=n;return n;}
void tud_vendor_write_flush(void){}
unsigned engines_init(void){return 0;}
bool capture(bool digital,block *b){
    uint16_t analog[2*DEPTH];
    for(unsigned i=0;i<2*b->n;i++){
        if(digital)bits[i]=i&0x0FFFu;
        analog[i]=AFE?i%256:i%4096;
    }
    int k=window_start(b,digital,analog,bits);
    if(k<0)return false;
    if(digital)memmove(bits,bits+k,b->n*sizeof(uint16_t));
    else for(unsigned i=0,j=0;i<b->n;i++){
        if(b->mask&1)samples[j++]=analog[i+k];
        if(b->mask&2)samples[j++]=255-analog[i+k];
    }
    return true;
}
void stop_output(void){}
bool start_output(float hz_value){return hz_value>0;}
unsigned exchange(const uint8_t *p,unsigned n,uint8_t *data){
    count=0;
    while(n){
        unsigned take=n>63?63:n;
        assert(used+take<=sizeof rx);
        memcpy(rx+used,p,take);used+=take;n-=take;p+=take;
        parse();
    }
    memcpy(data,out,count);
    return count;
}
unsigned tick(unsigned elapsed,uint8_t *data){
    count=0;now+=elapsed;service();
    memcpy(data,out,count);return count;
}
#if LINK_TEST
void ping_host(void){
    uint8_t req[32],reply_bytes[64];uint32_t echo=1;
    size_t n=lab2350_encode_frame(req,sizeof req,8,LAB2350_CMD_PING,3,(const uint8_t*)&echo,sizeof echo);
    assert(exchange(req,n,reply_bytes)>0);
}
static demand asked;
static segment captured;
static int got;
int next_packet(segment *s,demand d,int elapsed){
    asked=d;got=0;now+=elapsed;panel_service();*s=captured;return got;
}
static link_peer peer;
static link_packet pending;
static unsigned fault,scans;
void inject(unsigned kind){fault=kind;}
static void wire_release(void){}
static int wire_transfer(const link_packet *q,link_packet *a){
    if(fault==1)return 0;
    *a=pending;
    if(fault==2)a->crc^=1;
    if(fault==3){a->seq++;seal(a);}
    if(fault==4){a->nonce++;seal(a);}
    int op=peer_request(&peer,q,&pending,now);
    if(op==LINK_PANEL){
        memcpy(pending.reserved,&asked,sizeof asked);
        memcpy(&captured,(const uint8_t*)q+20,sizeof captured);got=1;
    }
    if(op==LINK_SCAN)scans++;
    memset(pending.dbm,0x80,13);
    if(scans){pending.dbm[5]=-53;pending.scan_state=2;pending.scan_id=scans;}
    seal(&pending);
    return 1;
}
#endif
