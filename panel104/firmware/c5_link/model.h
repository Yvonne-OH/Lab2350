#pragma once
#include <math.h>
#include "link_wire.h"
static constexpr uint32_t APP_PART_BYTES = 3145728u; // 3 MiB huge_app partition in 4 MiB flash
static constexpr int PANEL_PAGES = 7;
struct Reading {
    uint16_t data[POINTS];
    uint32_t seen,stamp,errors,frame;
    uint8_t state,revision;
    bool online,extended,usb;
};
struct Collector {
    Reading value{};
    uint8_t scratch[384],want=0;
    uint32_t id=0;
    void fail(){want=0;value.online=false;value.state=0;value.errors++;}
    bool accept(segment s,demand d,uint32_t now){
        value.extended=true;
        if(s.revision!=d.revision){want=0;return false;}
        bool totalOk=s.state==ADC_VIEW?(s.total==12):s.state==LA_VIEW?(s.total==12||s.total==6):(s.total==1);
        if(!s.part){want=0;id=s.frame;}
        if(s.state>BAD_REQUEST||!totalOk||s.part>=s.total||s.part!=want||
           id!=s.frame||(s.total>1&&s.state!=d.mode)){fail();return false;}
        memcpy(scratch+32*want,s.bytes,32);
        if(++want<s.total)return false;
        want=0;
        if(s.total==12){
            memcpy(value.data,scratch,sizeof value.data);
            if(s.state==LA_VIEW)for(int i=0;i<POINTS;i++)value.data[i]&=0x0FFFu;
        }else if(s.total==6){
            // Backward compatibility with legacy 8-channel RP peers.
            for(int i=0;i<POINTS;i++)value.data[i]=scratch[i];
        }
        value.usb=s.state==IDLE&&s.bytes[0]==1;
        value.stamp=now;value.frame=id;value.revision=s.revision;value.state=s.state;
        return true;
    }
};
struct Keys {
    int prev=-1,sum=0,candidate=0,stable=0;
    uint32_t since=0,pressed=0;bool sent=false;
    int read(int v,uint32_t now){
        if(v<0){prev=-1;sum=0;stable=candidate=0;return 0;}
        int ab=v&3,b=(~v>>2)&3;
        if(prev>=0){
            static const int8_t step[]={0,1,-1,0,-1,0,0,1,1,0,0,-1,0,-1,1,0};
            if((prev^ab)==3)sum=0;else sum+=step[4*prev+ab];
        }
        prev=ab;
        if(b!=candidate){candidate=b;since=now;}
        if(stable!=candidate&&now-since>=22){
            int old=stable;stable=candidate;
            if(stable&2)return 3;
            if(stable==1){pressed=now;sent=false;}
            if(!stable&&old==1&&!sent)return 2;
        }
        if(stable==1&&!sent&&now-pressed>=900){sent=true;return 4;}
        if(sum>=4||sum<=-4){int e=sum>0?1:-1;sum=0;return e;}
        return 0;
    }
};
enum RfKind : uint8_t { RF_NONE=0, RF_WIFI=1, RF_BLE=2, RF_UNK=3 };
struct RfItem {
    char name[14];
    uint16_t mhz;
    uint8_t ch;
    int8_t db;
    uint8_t kind;
};
struct Radio {
    RfItem top[3];
    int8_t dbm[13];
    uint8_t state;
    bool hasBle, has154;
    uint32_t id,when;
};
struct Panel {
    // Pages: 0=Scope, 1=Voltmeter, 2=Logic, 3=Gen, 4=RF Scan, 5=Settings, 6=About
    int page=0,focus=0,rate[2]={1,1},edge=0,level=864,bank=1;
    int shape=0,hz=1000,mv=1650,rotation=0,offset=0,lang=0,vmMode=0;
    bool edit=false,hold=false,sim=false,demoScan=false,output=false,locked=false,scan=false,keyFault=false,bleReady=false;
    int brightness=80;uint32_t now=0,heap=0,flash=0,ram=0;
    uint16_t vmHistDc[32]{}, vmHistRms[32]{};
    uint8_t vmCount=0;
    uint32_t vmLastFrame=0;
    demand request{1,1,1,0,864,104,0};
    Reading r{};
    Radio rf{};
    int count()const{static const int n[]={4,1,3,4,1,4,1};return n[page];}
    uint8_t wantedMode()const{return page<=1?ADC_VIEW:page==2?LA_VIEW:IDLE;}
    bool live()const{return r.online&&now-r.seen<(r.extended?1800u:3500u);}
    bool fresh()const{return live()&&r.extended&&r.revision==request.revision&&r.state==wantedMode()&&now-r.stamp<1200;}
    void pushVoltSample(uint16_t dcMv,uint16_t rmsMv){
        if(vmCount<32){
            vmHistDc[vmCount]=dcMv;vmHistRms[vmCount]=rmsMv;vmCount++;
        }else{
            memmove(vmHistDc,vmHistDc+1,31*sizeof(uint16_t));
            memmove(vmHistRms,vmHistRms+1,31*sizeof(uint16_t));
            vmHistDc[31]=dcMv;vmHistRms[31]=rmsMv;
        }
    }
    void recordVolt(){
        if(page>1||!fresh()||hold)return;
        if(r.frame==vmLastFrame&&vmCount>0)return;
        vmLastFrame=r.frame;
        double sum=0;for(int x:r.data)sum+=x;
        double mean=sum/POINTS,sq=0;
        for(int x:r.data){double d=x-mean;sq+=d*d;}
        uint16_t dcMv=uint16_t(mean*3300.0/4095.0+0.5);
        uint16_t rmsMv=uint16_t(sqrt(sq/POINTS)*3300.0/4095.0+0.5);
        pushVoltSample(dcMv,rmsMv);
    }
    void update(){
        uint8_t m=hold?IDLE:wantedMode();
        bool isLa=(page==2);
        request={uint8_t(request.revision+1),m,
                 uint8_t(rate[isLa]),uint8_t(isLa?bank:edge),uint16_t(level),104,0};
    }
    void safety(){if(!live()||!sim)output=false;}
    void event(int e){
        if(!e)return;
        locked=false;
        if(e==3){output=false;edit=false;focus=0;return;}
        if(e==4){
            if(page==1){hold=!hold;update();return;}
            if(page==3){if(sim&&live())output=!output;else locked=true;}
            else if(page==5&&focus==2)offset=80-offset;
            else {output=false;edit=false;focus=0;}
            return;
        }
        if(e==2){
            if(page==6)return;
            if(page==1){vmMode^=1;return;}
            if(page==4){scan=rf.state!=1;return;}
            if(page==5&&focus){
                if(focus==1)lang^=1;
                if(focus==2)rotation^=1;
                if(focus==3&&sim)brightness=brightness%100+20;
                return;
            }
            if(!focus){focus=1;return;}
            if((page==0||page==2)&&focus==count()){hold=!hold;update();return;}
            if(page==3&&focus==4){output=false;locked=true;return;}
            edit=!edit;output=false;return;
        }
        if(!focus){page=(page+PANEL_PAGES+e)%PANEL_PAGES;hold=output=false;update();return;}
        if(!edit){focus=1+(focus-1+count()+e)%count();return;}
        if(page==0||page==2){
            bool isLa=(page==2);
            if(focus==1)rate[isLa]=(rate[isLa]+3+e)%3;
            else if(isLa)bank^=1;
            else if(focus==2)edge=(edge+3+e)%3;
            else level=(level+4096+e*8)%4096;
            update();
        }else if(page==3){
            if(focus==1)shape=(shape+3+e)%3;
            if(focus==2)hz=100+(hz-100+20000+100*e)%20000;
            if(focus==3)mv=50+(mv-50+2000+50*e)%2000;
        }
    }
};
