#include <initializer_list>
#include "model.h"
#include <cassert>
#include <cstdio>
extern "C" int next_packet(segment*,demand,int);
static Collector c;
static segment s;
static bool step(demand d,int elapsed=1){
    if(!next_packet(&s,d,elapsed))return false;
    return c.accept(s,d,100);
}
extern "C" void ping_host();
extern "C" void tud_umount_cb();
int main(){
    Keys k;assert(!k.read(15,1));
    for(int i:{14,12,13})assert(!k.read(i,2));
    assert(k.read(15,3)==1);
    assert(!k.read(11,4)&&!k.read(15,6)&&!k.read(11,7)&&!k.read(11,30));
    assert(!k.read(15,40)&&k.read(15,64)==2);
    assert(!k.read(11,80)&&!k.read(11,104)&&k.read(11,1010)==4&&!k.read(11,1020));
    assert(!k.read(7,1040)&&k.read(7,1064)==3);
    Panel p;demand d=p.request;
    assert(!step(d,900));
    for(int i=0;i<12;i++)assert(step(d,10)==(i==11));
    assert(c.value.state==1&&c.value.data[191]==191);
    d.mode=2;d.edge=1;d.revision++;assert(!step(d,200));
    for(int i=0;i<12;i++)assert(step(d,10)==(i==11));
    assert(c.value.state==2);
    for(int bit=0;bit<8;bit++)assert(c.value.data[1<<bit]==(1<<bit));
    assert((c.value.data[191]&0x0FFF)==191);
    // Verify 12-bit upper channels (D8-D11) reassembly and 0x0FFF masking in Collector.
    {
        Collector c12;demand d12=d;d12.revision++;
        for(uint8_t part=0;part<12;part++){
            segment seg={d12.revision,LA_VIEW,part,12,77,{}};
            for(int k=0;k<16;k++){
                uint16_t idx=part*16+k;
                uint16_t val=(idx<12)?uint16_t(1u<<idx):uint16_t(0xF000u|(idx&0x0FFFu));
                seg.bytes[k*2]=val&0xFF;seg.bytes[k*2+1]=val>>8;
            }
            assert(c12.accept(seg,d12,200)==(part==11));
        }
        for(int bit=0;bit<12;bit++)assert(c12.value.data[bit]==(1u<<bit));
        assert(c12.value.data[12]==12);
    }
    // Verify legacy 6-slice 8-bit LA_VIEW backward compatibility.
    {
        Collector c8;demand d8=d;d8.revision++;
        for(uint8_t part=0;part<6;part++){
            segment seg={d8.revision,LA_VIEW,part,6,88,{}};
            for(int k=0;k<32;k++)seg.bytes[k]=uint8_t(part*32+k);
            assert(c8.accept(seg,d8,210)==(part==5));
        }
        assert(c8.value.data[191]==191);
    }
    assert(!c.accept(s,d,100)&&c.value.errors);
    d.mode=1;d.revision++;d.edge=1;d.level=3900;
    step(d,200);assert(step(d,10)&&c.value.state==NO_TRIGGER);
    d.mode=255;d.revision++;step(d,200);assert(step(d,10)&&c.value.state==BAD_REQUEST);
    d.mode=0;d.revision++;step(d,200);assert(step(d,10)&&!c.value.usb);
    ping_host();assert(step(d,200)&&c.value.usb);
    assert(step(d,1800)&&!c.value.usb);
    ping_host();assert(step(d,200)&&c.value.usb);
    tud_umount_cb();step(d,200);assert(step(d,20)&&!c.value.usb);
    puts("PASS IDLE USB bit after valid PING, 2s expiry, recovery, unmount");
    p.r.online=p.r.extended=true;p.r.state=1;p.r.revision=1;assert(p.fresh());
    p.now=1300;assert(!p.fresh()&&p.live());p.now=1900;assert(!p.live());
    // Voltmeter page (page 1) reuses ADC_VIEW, toggles DC/RMS on press, records 32-pt ring buffer
    p.now=0;p.event(1);assert(p.page==1&&p.request.mode==ADC_VIEW&&p.vmMode==0);
    p.event(2);assert(p.vmMode==1);p.event(2);assert(p.vmMode==0);
    p.r.online=p.r.extended=true;p.r.state=ADC_VIEW;p.r.revision=p.request.revision;p.r.stamp=0;p.r.seen=0;
    for(int i=0;i<POINTS;i++)p.r.data[i]=2048;
    for(uint32_t fr=1;fr<=36;fr++){p.r.frame=fr;p.recordVolt();}
    assert(p.vmCount==32&&p.vmHistDc[31]>=1645&&p.vmHistDc[31]<=1655);
    p.page=3;p.focus=4;p.event(2);assert(p.locked&&!p.output);
    p.sim=true;p.now=0;p.event(4);assert(p.output);p.now=1900;p.safety();assert(!p.output);p.event(3);assert(!p.output);
    p.page=5;p.focus=1;p.event(2);assert(p.lang==1);p.event(2);assert(p.lang==0);
    p.focus=2;p.event(2);assert(p.rotation);p.event(4);assert(p.offset==80);
    p.event(3);p.event(1);assert(p.page==6);p.event(1);assert(p.page==0);
    p.page=3;p.focus=2;p.edit=true;p.hz=20000;p.event(1);assert(p.hz==100);p.event(-1);assert(p.hz==20000);
    p.sim=false;p.event(4);assert(!p.output);
    puts("PASS RP service + C5 reassembly 192 ADC / 192 12ch GPIO (D0-D11), Voltmeter 32-pt ring + DC/RMS toggle, legacy 6-slice compat, 7-page nav, output lock");
}
