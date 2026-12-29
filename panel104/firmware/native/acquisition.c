#include "acquisition.h"
#include "hardware/adc.h"
#include "hardware/clocks.h"
#include "hardware/dma.h"
#include "hardware/pio.h"
#include "bus.pio.h"
#include "psram.h"
#include <string.h>
#if AFE && SPOTPEAR_PSRAM_FITTED
#error GP19 conflict
#endif

uint16_t samples[2*DEPTH];
uint16_t bits[2*DEPTH];
uint8_t wave[256] __attribute__((aligned(256)));
static int rx;
static uint16_t raw[2][2*DEPTH];
static unsigned adc_pc;
static uint logic_pc;
static const uint sm=0;
#if DAC_BOARD
static int tx;
static uint dac_pc;

static bool active;
#endif

#if PSRAM_SPI
static volatile uint32_t *history;
static unsigned cursor;
#endif
unsigned engines_init(void) {
#if AFE
    adc_pc=pio_add_program(pio0,&ad9280_program);
#endif
    adc_init();
    adc_set_temp_sensor_enabled(true);
    rx=dma_claim_unused_channel(true);
    pio_sm_claim(pio0,sm);
    logic_pc=pio_add_program(pio0,&logic_program);
#if DAC_BOARD
    tx=dma_claim_unused_channel(true);
    pio_sm_claim(pio1,0);
    dac_pc=pio_add_program(pio1,&ad9708_program);
#endif
    unsigned bytes=probe_ram();
#if PSRAM_SPI
    if(bytes)history=(volatile uint32_t *)RAM;
#endif
    return bytes;
}

// One finite acquisition. Only inputs are configured. GP19 is never touched.
static bool internal_capture(bool digital,unsigned source,unsigned rate,unsigned count) {
    dma_channel_config d=dma_channel_get_default_config(rx);
    channel_config_set_read_increment(&d,false);
    channel_config_set_write_increment(&d,true);
    if(digital) {
        // V4.4.1 Mid_Core U1: LA_CH0-11 contiguous on GP20-31 (no bit-gather needed).
        for(uint p=20;p<32;p++) {
            gpio_init(p);
            gpio_disable_pulls(p);
        }
        pio_sm_config cfg=logic_program_get_default_config(logic_pc);
        sm_config_set_in_pins(&cfg,20);
        sm_config_set_in_shift(&cfg,false,true,12);
        sm_config_set_fifo_join(&cfg,PIO_FIFO_JOIN_RX);
        sm_config_set_clkdiv(&cfg,(float)clock_get_hz(clk_sys)/rate);
        pio_sm_init(pio0,sm,logic_pc,&cfg);
        pio0->fdebug=1u << (PIO_FDEBUG_RXSTALL_LSB+sm);
        channel_config_set_transfer_data_size(&d,DMA_SIZE_16);
        channel_config_set_dreq(&d,pio_get_dreq(pio0,sm,false));
        dma_channel_configure(rx,&d,bits,&pio0->rxf[sm],count,true);
        pio_sm_set_enabled(pio0,sm,true);
    } else {
        if(source<2) adc_gpio_init(40+source);
        adc_select_input(source);
        adc_read(); // discard settling sample
        adc_fifo_setup(true,true,1,false,false);
        adc_fifo_drain();
        adc_hw->fcs |= ADC_FCS_OVER_BITS;
        adc_set_clkdiv((float)clock_get_hz(clk_adc)/rate-1);
        channel_config_set_transfer_data_size(&d,DMA_SIZE_16);
        channel_config_set_dreq(&d,DREQ_ADC);
        dma_channel_configure(rx,&d,raw[0],&adc_hw->fifo,count,true);
        adc_run(true);
    }
    absolute_time_t deadline=make_timeout_time_ms(300);
    while(dma_channel_is_busy(rx) && !time_reached(deadline)) tight_loop_contents();
    bool ok=!dma_channel_is_busy(rx);
    if(digital) {
        pio_sm_set_enabled(pio0,sm,false);
        // A full FIFO after the final DMA beat is normal.
    } else {
        adc_run(false);
        if(adc_hw->fcs & ADC_FCS_OVER_BITS) ok=false;
    }
    if(!ok) dma_channel_abort(rx);
    return ok;
}

void stop_output(void) {
#if DAC_BOARD
    if(!active) return;
    pio_sm_set_enabled(pio1,0,false);
    dma_channel_abort(tx);
    for(uint p=8;p<=15;p++) gpio_deinit(p);
    gpio_deinit(18);
    active=false;
#endif
}

bool start_output(float hz) {
#if DAC_BOARD
    if(!(hz>=10 && hz<=100000))return false;
    stop_output();
    pio_sm_config c=ad9708_program_get_default_config(dac_pc);
    sm_config_set_out_pins(&c,8,8);
    sm_config_set_sideset_pins(&c,18);
    sm_config_set_out_shift(&c,true,true,8);
    sm_config_set_clkdiv(&c,(float)clock_get_hz(clk_sys)/(512*hz));
    pio_sm_init(pio1,0,dac_pc,&c);
    pio_sm_set_consecutive_pindirs(pio1,0,8,8,true);
    pio_sm_set_consecutive_pindirs(pio1,0,18,1,true);
    for(uint p=8;p<=15;p++) pio_gpio_init(pio1,p);
    pio_gpio_init(pio1,18);
    dma_channel_config d=dma_channel_get_default_config(tx);
    channel_config_set_transfer_data_size(&d,DMA_SIZE_8);
    channel_config_set_ring(&d,false,8);
    channel_config_set_dreq(&d,pio_get_dreq(pio1,0,true));
    dma_channel_configure(tx,&d,&pio1->txf[0],wave,dma_encode_endless_transfer_count(),true);
    active=true;
    pio_sm_set_enabled(pio1,0,true);
    return true;
#else
    return false;
#endif
}

#if AFE
static void drive(uint pin,bool value){
    gpio_init(pin);gpio_put(pin,value);gpio_set_dir(pin,true);
}
static void blank(void){
    gpio_put(17,1);gpio_put(19,0);busy_wait_us_32(50);
}
static bool external_capture(block *b,unsigned n){
    drive(17,1);drive(19,0);blank();
    drive(36,b->s.range&1);drive(37,b->s.range&4);drive(39,b->s.coupling&1);
    for(unsigned p=0;p<8;p++){gpio_init(p);gpio_disable_pulls(p);}
    pio_sm_config c=ad9280_program_get_default_config(adc_pc);
    sm_config_set_in_pins(&c,0);
    sm_config_set_sideset_pins(&c,16);
    sm_config_set_in_shift(&c,false,true,8);
    sm_config_set_fifo_join(&c,PIO_FIFO_JOIN_RX);
    sm_config_set_clkdiv(&c,(float)clock_get_hz(clk_sys)/32000000);
    dma_channel_config d=dma_channel_get_default_config(rx);
    channel_config_set_read_increment(&d,false);
    channel_config_set_write_increment(&d,true);
    channel_config_set_transfer_data_size(&d,DMA_SIZE_8);
    channel_config_set_dreq(&d,pio_get_dreq(pio0,sm,false));
    static uint8_t buf[2*DEPTH+16];
    bool ok=true;
    for(unsigned ch=0;ch<2 && ok;ch++){
        if(!(b->mask&(1u<<ch)))continue;
        blank();
        gpio_put(ch?19:17,ch);
        busy_wait_us_32(50);
        pio_sm_init(pio0,sm,adc_pc,&c);
        pio_sm_set_consecutive_pindirs(pio0,sm,16,1,true);
        pio_gpio_init(pio0,16);
        dma_channel_configure(rx,&d,buf,&pio0->rxf[sm],n+16,true);
        pio_sm_set_enabled(pio0,sm,true);
        absolute_time_t deadline=make_timeout_time_ms(5);
        while(dma_channel_is_busy(rx)&&!time_reached(deadline))tight_loop_contents();
        pio_sm_set_enabled(pio0,sm,false);
        if(dma_channel_is_busy(rx)){dma_channel_abort(rx);ok=false;}
        blank();
        for(unsigned j=0;j<n;j++)raw[ch][j]=buf[16+j];
    }
    gpio_deinit(16);gpio_deinit(36);gpio_deinit(37);gpio_deinit(39);
    gpio_deinit(19);gpio_deinit(17);
    return ok;
}
#endif
bool capture(bool digital,block *b){
    unsigned n=b->n*((digital?b->l.trigger_mode:b->s.trigger_mode)?2:1);
    if(!digital && b->s.holdoff_ns) busy_wait_us_32((b->s.holdoff_ns+999)/1000);
#if AFE
    if(!digital){if(!external_capture(b,n))return false;}
    else
#endif
    if(!internal_capture(digital,b->source,b->rate,n))return false;
    int start=window_start(b,digital,raw[b->s.trigger_source&1],bits);
    if(start<0)return false;
    if(digital){
        memmove(bits,bits+start,b->n*sizeof(uint16_t));
        for(unsigned i=0;i<b->n;i++)bits[i]&=0x0FFFu;
    }
    else {
        unsigned k=0;
        for(unsigned i=0;i<b->n;i++)
            for(unsigned ch=0;ch<2;ch++)if(b->mask&(1<<ch))samples[k++]=raw[ch][start+i];
    }
#if PSRAM_SPI
    // Store only real completed records. Check every word before publishing.
    if(history){
        unsigned words=(b->n*2+3)/4;
        uint8_t *data=digital?(uint8_t *)bits:(uint8_t *)samples;
        if(cursor+words+4>2097152)cursor=0;
        history[cursor++]=0x4c423235;
        history[cursor++]=b->rate;
        history[cursor++]=b->n;
        history[cursor++]=digital?255:b->source;
        for(unsigned i=0;i<words;i++){
            uint32_t v=0;
            unsigned left=b->n*2-4*i;
            memcpy(&v,data+4*i,left<4?left:4);
            history[cursor]=v;
            if(history[cursor++]!=v)return false;
        }
    }
#endif
    return true;
}
