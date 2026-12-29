#include "ui.h"
#include <cstdio>
static unsigned char rgb[240*240*3];
static void flush(lv_disp_drv_t*d,const lv_area_t*a,lv_color_t*p){
    for(int y=a->y1;y<=a->y2;y++)for(int x=a->x1;x<=a->x2;x++){
        unsigned v=p++->full;auto q=rgb+3*(240*y+x);
        q[0]=(v>>11)*255/31;q[1]=((v>>5)&63)*255/63;q[2]=(v&31)*255/31;
    }
    lv_disp_flush_ready(d);
}
int main(){
    screen(flush);
    ui.sim=true;ui.edge=1;ui.level=2048;ui.bleReady=true;ui.update();
    ui.r.extended=ui.r.online=true;
    ui.heap=136;ui.flash=1673233;ui.ram=111156;
    ui.rf.top[0]=RfItem{"Lab-Beacon",2402,37,-48,RF_BLE};
    ui.rf.top[1]=RfItem{"Lab-Bench",2467,12,-52,RF_WIFI};
    ui.rf.top[2]=RfItem{"15.4 CH18",2440,18,-67,RF_UNK};
    ui.rf.hasBle=true;ui.rf.has154=true;ui.rf.state=2;
    for(int i=0;i<13;i++)ui.rf.dbm[i]=i%3?-85+i*3:-128;
    // Seed 32-point smooth voltage trend history (realistic bench supply / sensor drift)
    static const uint16_t dcSeed[32]={
        1180,1210,1260,1240,1310,1350,1320,1410,
        1490,1580,1640,1590,1710,1780,1830,1760,
        1890,1960,1920,2040,2110,2070,2180,2240,
        2190,2280,2310,2260,2340,2390,2350,2369
    };
    static const uint16_t rmsSeed[32]={
        205,218,225,215,234,248,240,262,
        270,285,276,294,306,298,312,320,
        308,325,332,318,335,342,328,346,
        338,326,340,331,324,339,330,333
    };
    for(int i=0;i<32;i++)ui.pushVoltSample(dcSeed[i],rmsSeed[i]);
    for(int i=1;i<=30;i++){
        lv_tick_inc(80);lv_timer_handler();
        if(bootMs!=80*i)abort();
    }
    int e,fault=0;
    while(scanf("%d",&e)==1){
        if(e>=100)bootFrame((e-100)*80);
        else {
            bootFrame(2400);
            if(e==20||e==21)ui.lang=e-20;
            else if(e>=10)fault=e-10;
            else ui.event(e);
        }
        ui.r.online=fault!=1;ui.r.usb=fault!=7;ui.demoScan=fault!=7&&fault!=6;ui.keyFault=fault==5;
        ui.bleReady=fault!=6;
        ui.r.revision=ui.request.revision;
        ui.r.state=fault==3?HOST_BUSY:fault==4?NO_TRIGGER:ui.wantedMode();
        ui.now=2000;ui.r.seen=2000;ui.r.stamp=fault==2?0:2000;ui.safety();
        if(ui.scan){ui.scan=false;ui.rf.state=1;}
        else if(ui.rf.state==1){
            ui.rf.state=2;ui.rf.id++;ui.rf.dbm[5]=-42;
            ui.rf.top[0]=RfItem{"Lab-Bench",2437,6,-42,RF_WIFI};
            ui.rf.top[1]=RfItem{"Lab-Beacon",2402,37,-48,RF_BLE};
            ui.rf.top[2]=RfItem{"15.4 CH18",2440,18,-67,RF_UNK};
        }
        if(fault==6)ui.rf.state=3;else if(ui.rf.state==3)ui.rf.state=2;
        for(int i=0;i<192;i++){
            double phase=(i-48)*.09817477;
            if(ui.edge==2)phase=-phase;
            if(ui.page==2){
                // 8 active channels out of 12 (D0-D5, D8, D10), D6/D7/D9/D11 idle
                uint16_t v=0;
                if((i/3)&1)v|=(1u<<0);
                if((i/5)&1)v|=(1u<<1);
                if((i/7)&1)v|=(1u<<2);
                if((i/11)&1)v|=(1u<<3);
                if((i/13)&1)v|=(1u<<4);
                if((i/17)&1)v|=(1u<<5);
                if((i/9)&1)v|=(1u<<8);
                if((i/15)&1)v|=(1u<<10);
                ui.r.data[i]=v;
            }else if(ui.page==1){
                // DC ~2.369V (code ~2940) with ~0.47Vpk ripple (peak ~2.84V)
                ui.r.data[i]=uint16_t(2940+585*sin(phase));
            }else{
                ui.r.data[i]=uint16_t(2048+1470*sin(phase));
            }
        }
        syncChart();
        lv_obj_invalidate(lv_scr_act());lv_refr_now(NULL);
        if(ui.rotation)for(int i=0;i<28800;i++)for(int k=0;k<3;k++){
            auto &a=rgb[i*3+k],&b=rgb[(57599-i)*3+k];auto t=a;a=b;b=t;
        }
        fwrite(rgb,1,sizeof rgb,stdout);fflush(stdout);
    }
}
