#pragma once
#include <initializer_list>
#include <stdio.h>
#include <stdlib.h>
#include <lvgl.h>
#include <math.h>
#include "model.h"
#include "icons.h"
LV_FONT_DECLARE(panel_font)
LV_FONT_DECLARE(digits)
LV_FONT_DECLARE(status_font)
LV_FONT_DECLARE(mid)
LV_FONT_DECLARE(smallnum)
static Panel ui;
static lv_draw_ctx_t *dc;
static const int W=0xf5f5f7,G=0x30d158,C=0x64d2ff,T=0x66d4cf,A=0xffb340,M=0xa3a3ab,B=0x409cff;
static const int colors[]={C,T,G,0xff9f0a,0xbf5af2,B,0xe5e5ea};
static int accent;
static void rect(int x,int y,int w,int h,int c,int r=0,int border=0,int alpha=255,int end=-1,int opacity=255,bool horiz=false){
    if(w<=0||h<=0)return;
    lv_draw_rect_dsc_t d;lv_draw_rect_dsc_init(&d);d.bg_color=lv_color_hex(c);d.radius=r;d.bg_opa=opacity;
    if(end>=0){d.bg_grad.dir=horiz?LV_GRAD_DIR_HOR:LV_GRAD_DIR_VER;d.bg_grad.stops[0].color=lv_color_hex(c);d.bg_grad.stops[1].color=lv_color_hex(end);}
    if(border){d.border_width=1;d.border_color=lv_color_hex(border);d.border_opa=alpha;}
    lv_area_t a={(short)x,(short)y,(short)(x+w-1),(short)(y+h-1)};lv_draw_rect(dc,&d,&a);
}
static void card(int x,int y,int w,int h,bool focus=false,int tint=0,int r=13){
    int c=focus?accent:tint;
    rect(x,y,w,h,c?lv_color_to32(lv_color_mix(lv_color_hex(c),lv_color_hex(0x101014),36))&0xffffff:0x1d1d21,r,c?c:0xffffff,focus?200:c?85:23,0x141417);
}
static int tw(const char*s,const lv_font_t*f=&panel_font){return lv_txt_get_width(s,strlen(s),f,0,LV_TEXT_FLAG_NONE);}
static int t(int x,int y,const char*s,int c=W,const lv_font_t*f=&panel_font,int opacity=255){
    int w=tw(s,f);
#ifndef ARDUINO
    for(uint32_t i=0;s[i];){lv_font_glyph_dsc_t glyph;auto cp=_lv_txt_encoded_next(s,&i);if(!lv_font_get_glyph_dsc(f,&glyph,cp,0)){fprintf(stderr,"glyph %s %x\n",s,cp);abort();}}
    if(x<12||x+w>228||y<12||y+f->line_height>228){fprintf(stderr,"bounds %s %d %d %d\n",s,x,y,w);abort();}
#endif
    lv_draw_label_dsc_t d;lv_draw_label_dsc_init(&d);d.font=f;d.color=lv_color_hex(c);d.opa=opacity;
    lv_area_t a={(short)x,(short)y,239,239};lv_draw_label(dc,&d,&a,s,NULL);return x+w;
}
static void right(int x,int y,const char*s,int c=M,const lv_font_t*f=&panel_font){t(x-tw(s,f),y,s,c,f);}
static void unit(int x,int y,const char*s){t(x,y,s,W,&panel_font,148);}
static void line(int x,int y,int X,int Y,int c,int w=2){
    lv_draw_line_dsc_t d;lv_draw_line_dsc_init(&d);d.color=lv_color_hex(c);d.width=w;d.round_start=d.round_end=1;
    lv_point_t a={(short)x,(short)y},b={(short)X,(short)Y};lv_draw_line(dc,&d,&a,&b);
}
static void sym(int i,int x,int y,int c){
    lv_img_dsc_t a={};a.header.cf=LV_IMG_CF_ALPHA_8BIT;a.header.w=a.header.h=16;a.data_size=256;a.data=symbols[i];
    lv_draw_img_dsc_t d;lv_draw_img_dsc_init(&d);d.recolor=lv_color_hex(c);d.recolor_opa=255;
    lv_area_t p={(short)x,(short)y,(short)(x+15),(short)(y+15)};lv_draw_img(dc,&d,&p,&a);
}
#include "orange.h"
static int bootMs;
static lv_obj_t *sprite,*lids[2],*sweep,*vmChart,*vmDot;
static lv_chart_series_t *vmSer;
static void bootObjects(){
    static lv_img_dsc_t img={};
    img.header.cf=LV_IMG_CF_INDEXED_8BIT;img.header.w=124;img.header.h=120;
    img.data_size=sizeof orange_data;img.data=orange_data;
    sprite=lv_img_create(lv_scr_act());lv_img_set_src(sprite,&img);
    lv_obj_clear_flag(sprite,LV_OBJ_FLAG_SCROLLABLE);
    for(int i=0;i<2;i++){
        auto o=lids[i]=lv_obj_create(sprite);lv_obj_remove_style_all(o);
        lv_obj_set_pos(o,i?69:37,31);lv_obj_set_width(o,17);
        lv_obj_set_style_radius(o,8,0);lv_obj_set_style_bg_color(o,lv_color_hex(0xd87924),0);
        lv_obj_set_style_bg_opa(o,255,0);lv_obj_set_style_border_side(o,LV_BORDER_SIDE_BOTTOM,0);
        lv_obj_set_style_border_width(o,2,0);lv_obj_set_style_border_color(o,lv_color_hex(0x3a1f0b),0);
    }
    sweep=lv_obj_create(sprite);lv_obj_remove_style_all(sweep);
    lv_obj_set_size(sweep,16,9);lv_obj_set_style_radius(sweep,4,0);
    lv_obj_set_style_bg_color(sweep,lv_color_hex(C),0);
    lv_obj_set_style_bg_grad_color(sweep,lv_color_hex(G),0);
    lv_obj_set_style_bg_grad_dir(sweep,LV_GRAD_DIR_HOR,0);

    // LVGL native lv_chart widget for Voltmeter 32-point smooth trend curve
    vmChart=lv_chart_create(lv_scr_act());
    lv_obj_remove_style_all(vmChart);
    lv_obj_set_pos(vmChart,22,138);
    lv_obj_set_size(vmChart,196,46);
    lv_obj_set_style_bg_opa(vmChart,0,0);
    lv_obj_set_style_border_width(vmChart,0,0);
    lv_obj_set_style_pad_all(vmChart,2,0);
    lv_obj_set_style_line_width(vmChart,2,LV_PART_ITEMS);
    lv_obj_set_style_size(vmChart,0,LV_PART_INDICATOR);
    lv_chart_set_type(vmChart,LV_CHART_TYPE_LINE);
    lv_chart_set_point_count(vmChart,32);
    lv_chart_set_div_line_count(vmChart,0,0);
    lv_chart_set_range(vmChart,LV_CHART_AXIS_PRIMARY_Y,0,3300);
    vmSer=lv_chart_add_series(vmChart,lv_color_hex(T),LV_CHART_AXIS_PRIMARY_Y);
    lv_obj_add_flag(vmChart,LV_OBJ_FLAG_HIDDEN);

    vmDot=lv_obj_create(lv_scr_act());
    lv_obj_remove_style_all(vmDot);
    lv_obj_set_size(vmDot,6,6);
    lv_obj_set_style_radius(vmDot,3,0);
    lv_obj_set_style_bg_color(vmDot,lv_color_hex(W),0);
    lv_obj_set_style_bg_opa(vmDot,255,0);
    lv_obj_add_flag(vmDot,LV_OBJ_FLAG_HIDDEN);
}
static void syncChart(){
    if(!vmChart||!vmSer)return;
    bool show=bootMs>=2400&&ui.page==1&&ui.fresh()&&!ui.hold&&ui.vmCount>0;
    if(!show){
        lv_obj_add_flag(vmChart,LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(vmDot,LV_OBJ_FLAG_HIDDEN);
        return;
    }
    const uint16_t *hist=ui.vmMode?ui.vmHistRms:ui.vmHistDc;
    int cnt=ui.vmCount;
    int lo=3300,hi=0;
    for(int i=0;i<cnt;i++){if(hist[i]<lo)lo=hist[i];if(hist[i]>hi)hi=hist[i];}
    int span=hi-lo;
    int pad=span<120?60:span/6;
    int yMin=lo-pad;if(yMin<0)yMin=0;
    int yMax=hi+pad;if(yMax>3300)yMax=3300;
    if(yMax-yMin<100){yMax=yMin+100;if(yMax>3300){yMax=3300;yMin=3200;}}
    lv_chart_set_range(vmChart,LV_CHART_AXIS_PRIMARY_Y,yMin,yMax);
    for(int i=0;i<32;i++){
        int idx=cnt<32?(i*cnt/32):i;
        if(idx>=cnt)idx=cnt-1;
        vmSer->y_points[i]=hist[idx];
    }
    lv_chart_refresh(vmChart);
    lv_obj_clear_flag(vmChart,LV_OBJ_FLAG_HIDDEN);
    // Position crisp white dot on the latest data point
    int lastV=hist[cnt-1];
    int py=138+2+(42*(yMax-lastV))/(yMax-yMin);
    if(py<140)py=140;if(py>180)py=180;
    lv_obj_set_pos(vmDot,213,py-3);
    lv_obj_clear_flag(vmDot,LV_OBJ_FLAG_HIDDEN);
}
static void bootFrame(int ms){
    bootMs=ms;
    if(ms>=2400){lv_obj_add_flag(sprite,LV_OBJ_FLAG_HIDDEN);syncChart();return;}
    lv_obj_clear_flag(sprite,LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(vmChart,LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(vmDot,LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_pos(sprite,58,30+int(2*sin(ms*0.002618)));
    int h=16-abs((ms/80)%15-8)*8;
    for(auto o:lids){
        if(h<=0)lv_obj_add_flag(o,LV_OBJ_FLAG_HIDDEN);
        else {lv_obj_set_height(o,h);lv_obj_clear_flag(o,LV_OBJ_FLAG_HIDDEN);}
    }
    int phase=ms%1800;
    lv_obj_set_pos(sweep,16+76*phase/1800,105);
    lv_obj_set_style_bg_opa(sweep,100-abs(phase-900)/9,0);
}
static void cat(){
    const char *tag=">_ BOOT.C5";
    for(int i=0;tag[i];i++){char ch[]={tag[i],0};t(14+i*8,14,ch,C);}
    if(ui.sim)t(105,14,"SIM",A);
    right(226,14,bootMs<1600?"SPI SYNC":ui.live()?"READY":"WAIT RP",G);
    t(120-tw("Lab2350",&smallnum)/2,153,"Lab2350",W,&smallnum);
    const char*s=bootMs>=1600&&ui.live()?"orange@c5:~$ rp2350 online":"orange@c5:~$ init spi...";
    t(120-tw(s)/2,182,s,M);rect(54,211,132,4,0x202025,2);
    for(int i=0;i<132*bootMs/2400;i++)rect(54+i,211,1,4,lv_color_to32(lv_color_mix(lv_color_hex(G),lv_color_hex(C),i*255/132))&0xffffff);
}
static void body(){
    auto &u=ui;char b[64];int p=u.page,f=u.focus;bool en=u.lang!=0;
    auto L=[en](const char*zh,const char*e){return en?e:zh;};
    auto rates=u.rate[p==2];
    const char *nums[]={"10","100","250","100","1","5"};
    const char *edgesZh[]={"自由运行","上升沿 ↗","下降沿 ↘"};
    const char *edgesEn[]={"Free Run","Rising ↗","Falling ↘"};
    bool ok=u.fresh()&&!u.hold;
    const char*reason=!u.live()?L("断线 · 数据过期","Offline · Stale")
        :!u.r.extended?L("需要 RP 1.04","Need RP 1.04")
        :u.hold?L("已停止","Paused")
        :u.r.state==HOST_BUSY?L("上位机占用","USB Busy")
        :u.r.state==NO_TRIGGER?L("未触发或超时","No Trigger")
        :u.r.state==BAD_REQUEST?L("参数错误","Bad Param")
        :L("数据过期","Stale Data");
    if(p==0){
        int lo=4095,hi=0;double sum=0;
        for(int x:u.r.data){if(x<lo)lo=x;if(x>hi)hi=x;sum+=x;}
        double mean=sum/POINTS,sq=0;
        for(int x:u.r.data){double d=x-mean;sq+=d*d;}
        double vpp=(hi-lo)*3.3/4095.0,vmax=hi*3.3/4095.0,vmin=lo*3.3/4095.0;
        double vavg=mean*3.3/4095.0,vrms=sqrt(sq/POINTS)*3.3/4095.0;
        rect(12,41,216,88,0x102028,12,C,72,0x13151a);
        t(21,45,L("峰峰值 · Vpp","Peak-to-Peak"),M);right(219,45,L("CH1 温敏 · DC","CH1 · DC"),C);
        if(ok){
            snprintf(b,sizeof b,"%.3f",vpp);
            unit(t(21,62,b,W,&status_font)+4,75,"V");
            snprintf(b,sizeof b,"RMS %.2fV",vrms);
            int pw=tw(b)+12,px=219-pw;
            rect(px,71,pw,18,C,6,C,62,-1,31);
            t(px+6,72,b,C);
        }else{
            t(21,70,reason,A,&mid);
        }
        rect(21,98,198,6,0x273238,3);
        if(ok){
            int x0=21+lo*198/4095,x1=21+hi*198/4095;
            rect(x0,98,(x1-x0)<4?4:(x1-x0),6,0x2d8fb8,3,0,255,C,255,true);
        }
        rect(21+u.level*196/4095,96,2,10,W,1);
        if(ok){
            snprintf(b,sizeof b,"%s %.2f",L("底","MIN"),vmin);t(21,109,b,0xe5e5ea);
            snprintf(b,sizeof b,"%s %.2fV",L("均","AVG"),vavg);t(120-tw(b)/2,109,b,0xe5e5ea);
            snprintf(b,sizeof b,"%s %.2f",L("顶","MAX"),vmax);right(219,109,b,0xe5e5ea);
        }else{
            t(21,109,L("底 --","MIN --"),M);
            const char *mc=L("均 --","AVG --");t(120-tw(mc)/2,109,mc,M);
            right(219,109,L("顶 --","MAX --"),M);
        }
        card(12,135,104,74,f==1,0,12);card(124,135,104,74,f==2||f==3,0,12);
        t(21,142,L("采样率 · 深度","Rate · Depth"),M);
        t(133,142,L("触发 · 边沿","Trig · Edge"),M);
        unit(t(21,161,nums[rates],W,&smallnum)+3,164,"kS/s");
        snprintf(b,sizeof b,"%.2f",u.level*3.3/4095.0);unit(t(133,161,b,W,&smallnum)+3,164,"V");
        t(21,186,f==4?(u.hold?L("继续采集","Resume"):L("停止采集","Pause")):L("192 点","192 pts"),f==4?A:C);
        t(133,186,(en?edgesEn:edgesZh)[u.edge],f==2?A:C);
    }else if(p==1){
        int lo=4095,hi=0;double sum=0;
        for(int x:u.r.data){if(x<lo)lo=x;if(x>hi)hi=x;sum+=x;}
        double mean=sum/POINTS,sq=0;
        for(int x:u.r.data){double d=x-mean;sq+=d*d;}
        double vdc=mean*3.3/4095.0,vrms=sqrt(sq/POINTS)*3.3/4095.0,vpk=hi*3.3/4095.0;
        double mainV=u.vmMode?vrms:vdc;
        // Upper Mint-Teal Hero Card (68 px)
        rect(12,41,216,68,0x0f2020,12,T,78,0x131518);
        t(21,45,u.vmMode?L("AC 有效值 · 可切 DC","AC RMS · Tap DC"):L("DC 直流 · 可切 RMS","DC · Tap RMS"),T);
        right(219,45,"CH1 0~3.3V",M);
        if(ok){
            snprintf(b,sizeof b,"+%.3f",mainV);
            unit(t(20,66,b,W,&status_font)+3,79,"V");
            snprintf(b,sizeof b,"%s %.2fV",u.vmMode?"DC":"RMS",u.vmMode?vdc:vrms);
            right(219,65,b,0xe5e5ea);
            snprintf(b,sizeof b,"%s %.2fV",L("峰","PK"),vpk);
            right(219,83,b,M);
        }else{
            t(21,72,reason,A,&mid);
        }
        // Lower Voltage Trend Curve Card (92 px)
        rect(12,115,216,92,0x1a1b20,12,W,23,0x131417);
        t(21,119,L("电压趋势曲线","Voltage Trend"),T);
        const uint16_t *hist=u.vmMode?u.vmHistRms:u.vmHistDc;
        int cnt=u.vmCount;
        if(ok&&cnt>0){
            int hlo=3300,hhi=0;long hsum=0;
            for(int i=0;i<cnt;i++){if(hist[i]<hlo)hlo=hist[i];if(hist[i]>hhi)hhi=hist[i];hsum+=hist[i];}
            double hmin=hlo/1000.0,hmax=hhi/1000.0,havg=(hsum/(double)cnt)/1000.0,hdelta=(hhi-hlo)/1000.0;
            snprintf(b,sizeof b,"%.2f ~ %.2f V",hmin,hmax);right(219,119,b,M);
            // Dashed horizontal mean reference line inside chart region (x=22..217, y=140..182)
            int span=hhi-hlo,pad=span<120?60:span/6;
            int yMin=hlo-pad;if(yMin<0)yMin=0;
            int yMax=hhi+pad;if(yMax>3300)yMax=3300;
            if(yMax-yMin<100){yMax=yMin+100;if(yMax>3300){yMax=3300;yMin=3200;}}
            int avgMv=(int)(hsum/cnt);
            int yMean=140+(42*(yMax-avgMv))/(yMax-yMin);
            if(yMean<141)yMean=141;if(yMean>181)yMean=181;
            for(int dx=24;dx<214;dx+=7)rect(dx,yMean,3,1,0x454952,0);
            snprintf(b,sizeof b,"%s %.2fV",L("均","AVG"),havg);t(21,187,b,M);
            snprintf(b,sizeof b,"Δ %.2fV",hdelta);t(116-tw(b)/2,187,b,M);
            snprintf(b,sizeof b,L("最近 %d 点","Last %d"),cnt);right(219,187,b,M);
        }else{
            right(219,119,"-- ~ -- V",M);
            for(int dx=24;dx<214;dx+=7)rect(dx,161,3,1,0x34373e,0);
            t(21,187,L("均 --","AVG --"),M);
            right(219,187,L("最近 0 点","Last 0"),M);
        }
    }else if(p==2){
        int mask=0,n=0;for(auto x:u.r.data)mask|=(x^u.r.data[0])&0x0FFF;for(int i=0;i<12;i++)n+=(mask>>i)&1;
        snprintf(b,sizeof b,"%d/12",n);
        if(ok)unit(t(14,42,b,W,&smallnum)+5,45,L("跳变","active"));else t(14,45,reason,A);
        right(185,40,nums[3+rates],W,&mid);unit(189,39,rates?"MS/s":"kS/s");
        right(226,55,f==3?(u.hold?L("继续采集","Resume"):L("停止采集","Pause")):u.bank?L("任意沿触发","Any Edge"):L("自由运行","Free Run"),G);
        for(int i=0;i<12;i++){
            int x=12+(i%4)*55,y=74+(i/4)*45;bool on=ok&&((mask>>i)&1);
            card(x,y,51,40,false,on?G:0,9);
            snprintf(b,sizeof b,"D%d",i);t(x+6,y+3,b,on?W:M);
            rect(x+40,y+8,5,5,on?G:0x46464b,3);
            t(x+6,y+20,!ok?"--":!on?L("静默","IDLE"):((u.r.data[191]>>i)&1)?"H ↕":"L ↕",on?G:M);
        }
    }else if(p==3){
        card(12,43,216,76,f==2,accent);t(23,46,L("输出频率 · DAC","Output · DAC"),M);
        right(217,48,u.sim?L("50 Ω 负载","50 Ω Load"):L("负载未验","Unverified"),A);
        snprintf(b,sizeof b,"%.2f",u.hz/1000.);unit(t(22,65,b,W,&status_font)+4,75,"kHz");unit(146,78,"0.1 ~ 20 kHz");
        int needle=23+int(191*log(u.hz/100.)/log(200.));
        for(int i=0;i<=16;i++){int h=i%4?5:8;rect(23+12*i,112-h,2,h,23+12*i<=needle?0xab6c15:0x515155,1);}
        rect(needle,100,3,12,accent,1);
        card(12,124,105,40,f==1,0,11);card(123,124,105,40,f==3,0,11);
        const char*wavesZh[]={"正弦波","方波","三角波"};
        const char*wavesEn[]={"Sine","Square","Tri"};
        t(22,126,L("波形","Wave"),M);t(22,143,(en?wavesEn:wavesZh)[u.shape]);
        t(133,126,L("幅值","Amp"),M);
        int last=144;for(int j=0;j<25;j++){int y=144-int(6*(u.shape==0?sin(j*0.2618):u.shape==1?(j<12?-1:1):fabs(j-12)/6.-1));if(j)line(79+j,last,80+j,y,accent);last=y;}
        snprintf(b,sizeof b,"%.2f",u.mv/1000.);unit(t(133,143,b)+4,143,"Vpp");
        int c=u.output?G:A;card(12,169,216,36,f==4,c,11);
        rect(25,179,9,9,0,4,c,255,-1,0);rect(23,185,13,10,c,3);
        t(43,178,u.output?L("输出已开启","Output ON"):L("输出已锁定","Output Lock"),c);
        right(216,178,!u.sim?L("硬件 HOLD","HW HOLD"):u.output?L("长按停止","Hold Stop"):L("长按解锁","Hold On"));
    }else if(p==4){
        auto &r=u.rf;auto &pk=r.top[0];bool valid=r.state==2&&pk.kind!=RF_NONE&&u.now-r.when<=60000;
        int heroTint=valid?(pk.kind==RF_BLE?B:pk.kind==RF_UNK?A:accent):accent;
        card(12,42,216,60,false,heroTint,12);
        if(valid){
            const char *kt=pk.kind==RF_BLE?"BLE":pk.kind==RF_WIFI?"Wi-Fi":L("未知","UNK");
            snprintf(b,sizeof b,"%s · %s",L("最强信标","Peak"),kt);
            t(22,46,b,M);
            snprintf(b,sizeof b,"%d",pk.db);unit(t(22,63,b,W,&status_font)+4,74,"dBm");
            snprintf(b,sizeof b,"%.3f GHz",pk.mhz/1000.0);right(218,50,b,W);
            const char *band=pk.kind==RF_BLE?"BLE":pk.kind==RF_UNK?(pk.mhz>=2405&&pk.mhz<=2480&&pk.ch>=11&&pk.ch<=26?"15.4":L("未知","UNK")):(pk.ch<15?"2.4G":"5G");
            snprintf(b,sizeof b,"CH %d · %s",pk.ch,band);right(218,72,b,pk.kind==RF_BLE?0x66b2ff:pk.kind==RF_UNK?A:0xd698ff);
        }else{
            t(22,47,L("最强信标 RSSI","Peak RSSI"),M);
            t(22,70,r.state==1?L("扫描中","Scanning"):r.state==3?L("扫描失败","Scan Fail"):!r.state?L("按下扫描","Press Scan"):pk.kind==RF_NONE?L("无信标","No Signal"):L("结果过期","Stale"),W,&mid);
        }
        for(int i=0;i<3;i++){
            RfItem it=r.top[i];int y=108+i*35;card(12,y,216,30,false,0,9);
            if(!valid||it.kind==RF_NONE){t(22,y+7,"--",M);continue;}
            int tc=it.kind==RF_BLE?0x66b2ff:it.kind==RF_WIFI?0xd698ff:A;
            int bg=it.kind==RF_BLE?0x0a84ff:it.kind==RF_WIFI?0xbf5af2:0xff9f0a;
            const char *tag=it.kind==RF_BLE?"BLE":it.kind==RF_WIFI?"Wi-Fi":L("未知","UNK");
            rect(18,y+6,38,18,bg,5,bg,110,-1,50);
            t(18+(38-tw(tag))/2,y+7,tag,tc);
            char nm[14];strncpy(nm,it.name,sizeof nm-1);nm[sizeof nm-1]=0;
            if(!nm[0])strcpy(nm,it.kind==RF_UNK?L("隐藏/15.4","Hidden/15.4"):"--");
            while(tw(nm)>78)nm[strlen(nm)-1]=0;
            t(61,y+7,nm,W);
            snprintf(b,sizeof b,"%.3fG",it.mhz/1000.0);right(194,y+7,b,M);
            snprintf(b,sizeof b,"%d",it.db);right(221,y+7,b,W);
        }
    }else if(p==5){
        const char *namesZh[]={"界面语言","屏幕方向","背光亮度","安全互锁"};
        const char *namesEn[]={"Language","Rotation","Brightness","Safety Lock"};
        for(int i=0;i<4;i++){
            int y=43+i*42;card(12,y,216,37,f==i+1||(!f&&!i),0,10);
            t(22,y+10,(en?namesEn:namesZh)[i],W);
            if(i==0){
                right(218,y+10,en?"English":"简体中文",B);
            }else if(i==1){
                if(u.offset)snprintf(b,sizeof b,"%s +80",u.rotation?"180°":"0°");
                else snprintf(b,sizeof b,"%s",u.rotation?L("180° 翻转","180° Flip"):L("0° 正向","0° Normal"));
                right(218,y+10,b,B);
            }else if(i==2){
                rect(126,y+16,44,5,0x383840,3);rect(126,y+16,u.sim?44*u.brightness/100:44,5,B,3);
                snprintf(b,sizeof b,"%d%%",u.brightness);right(218,y+10,u.sim?b:L("固定","Fixed"),B);
            }else{
                right(218,y+10,L("已开启","HOLD ON"),G);
            }
        }
    }else{
        const bool link=u.live()&&u.r.extended;
        rect(12,43,216,48,link?0x142419:0x141417,13,link?G:W,link?115:23,link?0x121714:0x141417);
        t(22,48,"Lab2350-C5",link?W:M,&mid);
        t(22,70,link?"ESP32-C5 · RP2350B v1.04":L("ESP32-C5 · RP 未就绪","ESP32-C5 · RP Offline"),M);
        rect(145,50,75,18,link?0x104323:0x242426,9);
        if(link)rect(147,53,12,12,G,6,0,0,-1,50);
        rect(150,56,6,6,link?G:0x242426,3,link?G:M);
        right(215,50,!link?L("等待 RP","Wait RP"):u.sim?"SPI 24M":"SPI 500k",link?0x94ffae:M);
        for(int i=0;i<2;i++){
            int x=12+110*i;card(x,97,106,52,false,0,11);
            t(x+7,101,i?L("SRAM 内存","SRAM Heap"):L("Flash 固件","Flash App"),M);
            if(!i)snprintf(b,sizeof b,"%u%% %.2f",unsigned(u.flash*100ull/APP_PART_BYTES),u.flash/1000000.);
            else snprintf(b,sizeof b,"%u / %u",unsigned(u.ram/1024),unsigned(u.heap));
            unit(t(x+7,124,b)+3,124,i?"KB":"MB");
        }
        const char *titleZh[]={"USB","Wi-Fi","蓝牙"};
        const char *titleEn[]={"USB","Wi-Fi","BLE"};
        const bool usb=link&&u.r.usb&&u.r.state==IDLE&&u.r.revision==u.request.revision&&u.now-u.r.stamp<1200;
        const bool wifi=u.sim?(link&&u.demoScan):u.rf.state==1;
        const bool bleOn=u.bleReady;
        const bool bleScan=bleOn&&(u.sim?(link&&u.demoScan):u.rf.state==1);
        for(int i=0;i<3;i++){
            int x=12+74*i,c=i==0?C:i==1?0xbf5af2:B;
            bool active=i==0?usb:i==1?wifi:bleScan;
            bool lit=i==2?bleOn:active;
            int bgTop=i==0?(active?0x142a35:0x141417):i==1?(active?0x291935:0x141417):(bleScan?0x12263f:bleOn?0x151e2b:0x141417);
            rect(x,155,68,50,bgTop,11,lit?c:W,active?130:lit?75:23,lit?0x17171c:0x141417);
            sym(9+i,x+5,163,lit?c:0x74747d);t(x+23,162,(en?titleEn:titleZh)[i],lit?W:0x85858d);
            if(active)rect(x+56,161,5,5,c,3);
            const char *label=i==0?(usb?"WebUSB":L("待机","Idle"))
                :i==1?(wifi?L("扫描中","Scan"):L("待机","Idle"))
                :(!bleOn?L("未启用","Off"):bleScan?L("扫描中","Scan"):L("就绪","Ready"));
            t(x+(68-tw(label))/2,183,label,lit?c:0x82828b);
        }
    }
}
static void paint(lv_event_t*e){
    dc=lv_event_get_draw_ctx(e);rect(0,0,240,240,0);
    if(bootMs<2400){cat();return;}
    int p=ui.page;bool en=ui.lang!=0;accent=colors[p];
    const char*namesZh[]={"示波器","电压表","逻辑分析","信号发生","频谱扫描","设备设置","关于本机"};
    const char*namesEn[]={"Scope","Voltmeter","Logic","Gen","RF Scan","Settings","About"};
    static const int iconMap[]={0,12,1,2,3,4,8};
    rect(12,12,22,22,accent,7,0,0,-1,41);sym(iconMap[p],15,15,accent);t(40,15,(en?namesEn:namesZh)[p],W,&mid);
    int c=ui.sim?A:ui.live()||(p==4&&ui.rf.state==2)?G:0xff6868;
    if(!ui.sim&&(p==3||(p==4&&ui.rf.state!=2)))c=A;
    rect(176,14,52,18,c,9,0,0,-1,34);rect(183,21,5,5,c,3);
    const char *pillZh=ui.sim?"模拟":p==3?"预设":p==4&&ui.rf.state!=2?"本机":ui.live()||(p==4&&ui.rf.state==2)?"实测":"离线";
    const char *pillEn=ui.sim?"SIM":p==3?"CFG":p==4&&ui.rf.state!=2?"LOC":ui.live()||(p==4&&ui.rf.state==2)?"LIVE":"OFF";
    t(193,14,en?pillEn:pillZh,c);
    body();
    int x=89;for(int i=0;i<PANEL_PAGES;i++){int w=p==i?14:4;rect(x,219,w,4,p==i?accent:0x383838,2);x+=w+4;}
    if(ui.focus||ui.keyFault){
        const char *labelsZh[][4]={{"采样率","触发沿","阈值","启停"},{"模式"},{"采样率","触发","启停"},{"波形","频率","幅值","互锁"},{"扫描"},{"语言","方向","背光","互锁"},{"关于"}};
        const char *labelsEn[][4]={{"Rate","Edge","Level","Hold"},{"Mode"},{"Rate","Trig","Hold"},{"Wave","Freq","Amp","Lock"},{"Scan"},{"Lang","Rot","Light","Lock"},{"About"}};
        right(171,14,ui.keyFault?(en?"Key Err":"按键异常"):(en?labelsEn:labelsZh)[p][ui.focus-1],ui.edit?A:accent);
    }
}
static lv_color_t pixels[240*8];
static void screen(void (*flush)(lv_disp_drv_t*,const lv_area_t*,lv_color_t*)){
    static lv_disp_draw_buf_t buf;static lv_disp_drv_t drv;
    lv_init();lv_disp_draw_buf_init(&buf,pixels,NULL,240*8);
    lv_disp_drv_init(&drv);drv.draw_buf=&buf;drv.hor_res=drv.ver_res=240;drv.flush_cb=flush;
    lv_disp_drv_register(&drv);lv_obj_add_event_cb(lv_scr_act(),paint,LV_EVENT_DRAW_MAIN,NULL);
    bootObjects();bootFrame(0);
    lv_timer_create([](lv_timer_t*timer){
        bootFrame(lv_tick_get());
        lv_obj_invalidate(lv_scr_act());
        if(bootMs>=2400)lv_timer_del(timer);
    },80,NULL);
}
