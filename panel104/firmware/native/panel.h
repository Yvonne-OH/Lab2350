#pragma once
#if DAC_BOARD || AFE || PSRAM_SPI
#error Panel requires input-only firmware
#endif
// A private snapshot survives USB single-shot commands between fragments.
static bool usb_seen;
static uint32_t usb_at;
static void panel_service(void){
    static uint32_t next,session;
    static demand d;
    static segment s;
    static uint8_t image[POINTS*2];
    if((int32_t)(ms()-next)<0)return;
    if(!session_key||ms()-last_seen>2000){
        uint8_t report[48];
        bridge_poll(0,status.samples_delivered,report);
        if(!report[0]){next=ms()+750;return;}
    }
    if(session!=session_key){session=session_key;d=(demand){0};s=(segment){0};}
    if(!s.part){
        s.frame++;s.revision=d.revision;s.total=1;
        s.state=d.tag&&!checks(d)?BAD_REQUEST:!d.mode?IDLE:stream?HOST_BUSY:d.mode;
        if(s.state==ADC_VIEW||s.state==LA_VIEW){
            const unsigned rates[2][3]={{10000,100000,250000},{100000,1000000,5000000}};
            bool digital=d.mode==LA_VIEW;
            block b={.source=8,.mask=digital?0x0FFFu:1,.rate=rates[digital][d.rate],.n=POINTS};
            if(digital&&d.edge){b.l.trigger_mode=1;b.l.edge_mask=0xFF;b.l_edge_mask=0x0FFF;b.l.edge_type=2;b.l.pre_trigger_samples=48;}
            b.s.trigger_mode=!digital&&d.edge;
            b.s.trigger_slope=d.edge?d.edge-1:0;
            b.s.trigger_level=d.level;b.s.pre_trigger_samples=48;
            if(!capture(digital,&b))s.state=NO_TRIGGER;
            else if(digital){
                for(unsigned i=0;i<POINTS;i++)bits[i]&=0x0FFFu;
                memcpy(image,bits,sizeof image);
                s.total=12;
            }else{memcpy(image,samples,sizeof image);s.total=12;}
        }
    }
    if(s.total>1)memcpy(s.bytes,image+32*s.part,32);
    else memset(s.bytes,0,32);
    // Idle payload only. Old peers send zeros and never light the USB tile.
    if(s.state==IDLE)s.bytes[0]=usb_seen&&tud_ready()&&ms()-usb_at<2000;
    link_packet a;
    if(!exchange_body(&s,LINK_PANEL,status.samples_delivered,&a)){
        next=ms()+750;session=0;return;
    }
    demand requested;
    memcpy(&requested,a.reserved,sizeof requested);
    if(memcmp(&d,&requested,sizeof d)){d=requested;s.part=0;next=ms()+5;}
    else if(++s.part>=s.total){s.part=0;next=ms()+(stream?500:150);}
}
