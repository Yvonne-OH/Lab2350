#include <Arduino.h>
#include <WiFi.h>
#include <driver/spi_slave.h>
#include <nimble/nimble_port.h>
#include <nimble/nimble_port_freertos.h>
#include <host/ble_hs.h>
#include <esp_ieee802154.h>
#include "display.h"
#ifndef CONFIG_IDF_TARGET_ESP32C5
#error Requires Waveshare ESP32-C5-Zero
#endif
// V4.4.1 top board U1.4,5,8,9,10. RDY is pulled up, low only when armed.
static constexpr int RDY=0;
static link_packet rx,tx;
static link_peer peer;
static int8_t levels[13];
static uint8_t scanState;
static uint32_t scanId;
static void IRAM_ATTR ready(spi_slave_transaction_t*){gpio_set_level(GPIO_NUM_0,0);}
static void IRAM_ATTR done(spi_slave_transaction_t*){gpio_set_level(GPIO_NUM_0,1);}
extern "C" char _bss_end[],_data_start[];

// Multi-protocol RF scan state: Phase 1 Wi-Fi (2.4G/5G + hidden), Phase 2 BLE 5.0 (NimBLE), Phase 3 IEEE 802.15.4 ED.
static volatile bool bleSynced=false;
static volatile bool edDone=false;
static volatile int8_t edPower=-128;
static uint8_t scanPhase=0; // 0=idle, 1=wifi, 2=ble
static uint32_t bleStartMs=0;
static RfItem wifiBest[2],bleBest[2],unkBest;
static portMUX_TYPE rfMux=portMUX_INITIALIZER_UNLOCKED;

extern "C" void esp_ieee802154_energy_detect_done(int8_t power){
    edPower=power;
    edDone=true;
}

static void bleSyncCb(void){bleSynced=true;}
static void bleHostTask(void*){
    nimble_port_run();
    nimble_port_freertos_deinit();
}
static int bleDiscCb(struct ble_gap_event *ev,void*){
    if(ev->type!=BLE_GAP_EVENT_DISC)return 0;
    int8_t rssi=ev->disc.rssi;
    if(rssi>=0||rssi<=-127)return 0;
    RfItem item={};
    item.kind=RF_BLE;item.ch=37;item.mhz=2402;item.db=rssi;
    const uint8_t *d=ev->disc.data;
    int len=ev->disc.length_data;
    for(int pos=0;pos+2<=len;){
        int flen=d[pos];
        if(!flen||pos+1+flen>len)break;
        uint8_t type=d[pos+1];
        if(type==0x09||type==0x08){
            int n=flen-1;if(n>12)n=12;
            for(int j=0;j<n;j++){
                char c=(char)d[pos+2+j];
                item.name[j]=(c>=32&&c<127)?c:'?';
            }
            item.name[n]=0;
            if(type==0x09)break;
        }
        pos+=1+flen;
    }
    if(!item.name[0]){
        snprintf(item.name,sizeof item.name,"BLE-%02X%02X",ev->disc.addr.val[1],ev->disc.addr.val[0]);
    }
    portENTER_CRITICAL(&rfMux);
    if(bleBest[0].kind==RF_NONE||rssi>bleBest[0].db){
        if(strcmp(bleBest[0].name,item.name)!=0)bleBest[1]=bleBest[0];
        bleBest[0]=item;
    }else if((bleBest[1].kind==RF_NONE||rssi>bleBest[1].db)&&strcmp(bleBest[0].name,item.name)!=0){
        bleBest[1]=item;
    }
    portEXIT_CRITICAL(&rfMux);
    return 0;
}

static void run154EnergyScan(){
    ui.rf.has154=false;
    if(esp_ieee802154_enable()!=ESP_OK)return;
    ui.rf.has154=true;
    int8_t bestDb=-128;uint8_t bestCh=0;
    for(uint8_t ch=11;ch<=26;ch++){
        if(esp_ieee802154_set_channel(ch)!=ESP_OK)continue;
        edDone=false;edPower=-128;
        if(esp_ieee802154_energy_detect(64)!=ESP_OK)continue;
        uint32_t t0=millis();
        while(!edDone&&millis()-t0<8)delayMicroseconds(200);
        if(edDone&&edPower<=0&&edPower>-92&&edPower>bestDb){
            bestDb=edPower;bestCh=ch;
        }
    }
    esp_ieee802154_disable();
    if(bestCh&&(unkBest.kind==RF_NONE||bestDb>unkBest.db)){
        RfItem item={};
        item.kind=RF_UNK;item.ch=bestCh;item.mhz=2405+5*(bestCh-11);item.db=bestDb;
        snprintf(item.name,sizeof item.name,"15.4 CH%u",bestCh);
        unkBest=item;
    }
}

static void publishRfTop(){
    RfItem cand[5];int nc=0;
    // Prioritize representing each detected protocol (BLE, Wi-Fi, Unknown/15.4), then fill with runner-ups.
    portENTER_CRITICAL(&rfMux);
    RfItem b0=bleBest[0],b1=bleBest[1];
    portEXIT_CRITICAL(&rfMux);
    if(b0.kind)cand[nc++]=b0;
    if(wifiBest[0].kind)cand[nc++]=wifiBest[0];
    if(unkBest.kind)cand[nc++]=unkBest;
    if(nc<3&&wifiBest[1].kind)cand[nc++]=wifiBest[1];
    if(nc<3&&b1.kind)cand[nc++]=b1;
    // Sort selected items descending by RSSI so top[0] is the true peak beacon.
    for(int i=0;i<nc;i++)for(int j=i+1;j<nc;j++)if(cand[j].db>cand[i].db){RfItem tmp=cand[i];cand[i]=cand[j];cand[j]=tmp;}
    for(int i=0;i<3;i++)ui.rf.top[i]=i<nc?cand[i]:RfItem{};
}

static void scan(bool start){
    if(scanPhase==1){
        int n=WiFi.scanComplete();
        if(n==WIFI_SCAN_RUNNING)return;
        if(n<0){
            WiFi.scanDelete();
            scanPhase=0;scanState=3;
            return;
        }
        wifiBest[0]=wifiBest[1]=unkBest=RfItem{};
        for(int i=0;i<n;i++){
            int ch=WiFi.channel(i),db=WiFi.RSSI(i);
            if(ch>=1&&ch<=177&&db<0&&db>-128){
                uint16_t mhz=ch==14?2484:ch<14?2407+5*ch:5000+5*ch;
                String name=WiFi.SSID(i);
                RfItem a={};a.db=(int8_t)db;a.ch=(uint8_t)ch;a.mhz=mhz;
                if(!name.length()){
                    a.kind=RF_UNK;strcpy(a.name,"Hidden SSID");
                    if(unkBest.kind==RF_NONE||db>unkBest.db)unkBest=a;
                }else{
                    a.kind=RF_WIFI;
                    for(int j=0;j<12&&j<(int)name.length();j++)a.name[j]=(name[j]>32&&name[j]<127)?name[j]:'?';
                    if(wifiBest[0].kind==RF_NONE||db>wifiBest[0].db){wifiBest[1]=wifiBest[0];wifiBest[0]=a;}
                    else if(wifiBest[1].kind==RF_NONE||db>wifiBest[1].db)wifiBest[1]=a;
                }
            }
            if(ch>=1&&ch<=13&&db>levels[ch-1]&&db<=0)levels[ch-1]=(int8_t)db;
        }
        WiFi.scanDelete();
        // Phase 2: NimBLE passive scan (600 ms) if initialized.
        if(bleSynced){
            portENTER_CRITICAL(&rfMux);
            bleBest[0]=bleBest[1]=RfItem{};
            portEXIT_CRITICAL(&rfMux);
            struct ble_gap_disc_params dp={};
            dp.passive=1;dp.filter_duplicates=1;dp.itvl=0x50;dp.window=0x30;
            if(ble_gap_disc(BLE_OWN_ADDR_PUBLIC,600,&dp,bleDiscCb,NULL)==0){
                bleStartMs=millis();scanPhase=2;return;
            }
        }
        // Fallback directly to Phase 3 (802.15.4 ED) and finish.
        run154EnergyScan();
        publishRfTop();
        scanPhase=0;scanState=2;scanId++;
    }else if(scanPhase==2){
        if(millis()-bleStartMs<650)return;
        ble_gap_disc_cancel();
        run154EnergyScan();
        publishRfTop();
        scanPhase=0;scanState=2;scanId++;
    }
    if(start&&!scanPhase){
        memset(levels,0x80,sizeof levels);
        if(WiFi.scanNetworks(true,true,true,120,0)==WIFI_SCAN_RUNNING){
            scanPhase=1;scanState=1;
        }else{
            scanPhase=0;scanState=3;
        }
    }
}

static QueueHandle_t demands,readings,scans,radioQueue;
static void linkTask(void*){
    static Collector c;
    demand d={};
    for(;;){
        spi_slave_transaction_t tr={};tr.length=512;tr.rx_buffer=&rx;tr.tx_buffer=&tx;
        ESP_ERROR_CHECK(spi_slave_transmit(SPI2_HOST,&tr,portMAX_DELAY));
        if(tr.trans_len!=512)memset(&rx,0,sizeof rx);
        uint32_t now=millis();
        int op=peer_request(&peer,&rx,&tx,now);
        xQueuePeek(demands,&d,0);
        if(!op)c.fail();
        else if(op!=LINK_NOP){
            if(op==LINK_HELLO){c.value=Reading{};c.want=0;}
            c.value.online=true;c.value.seen=now;c.value.errors=peer.errors;
            if(op==LINK_PANEL){
                segment s;memcpy(&s,(uint8_t*)&rx+20,sizeof s);
                c.accept(s,d,now);memcpy(tx.reserved,&d,sizeof d);
            }
            if(op==LINK_SCAN){uint8_t one=1;xQueueOverwrite(scans,&one);}
        }
        xQueueOverwrite(readings,&c.value);
        Radio radio={};xQueuePeek(radioQueue,&radio,0);
        memcpy(tx.dbm,radio.dbm,13);tx.scan_state=op==LINK_SCAN?1:radio.state;tx.scan_id=radio.id;seal(&tx);
    }
}
void setup(){
    gpio_set_level(GPIO_NUM_0,1);pinMode(RDY,OUTPUT_OPEN_DRAIN);digitalWrite(RDY,HIGH);

    delay(10);pinMode(26,OUTPUT);digitalWrite(26,LOW);
    displayInit();
    ui.flash=ESP.getSketchSize();ui.ram=uintptr_t(_bss_end)-uintptr_t(_data_start);
    demands=xQueueCreate(1,sizeof(demand));readings=xQueueCreate(1,sizeof(Reading));
    scans=xQueueCreate(1,1);radioQueue=xQueueCreate(1,sizeof(Radio));
    ESP_ERROR_CHECK(demands&&readings&&scans&&radioQueue?ESP_OK:ESP_ERR_NO_MEM);
    xQueueOverwrite(demands,&ui.request);
    WiFi.persistent(false);WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(false);WiFi.disconnect(false,false);
    if(nimble_port_init()==ESP_OK){
        ble_hs_cfg.sync_cb=bleSyncCb;
        nimble_port_freertos_init(bleHostTask);
    }
    memset(levels,0x80,sizeof levels);
    spi_bus_config_t bus={};bus.mosi_io_num=5;bus.miso_io_num=6;bus.sclk_io_num=4;
    bus.quadwp_io_num=bus.quadhd_io_num=-1;bus.max_transfer_sz=64;
    spi_slave_interface_config_t cfg={};cfg.spics_io_num=1;cfg.mode=0;cfg.queue_size=1;
    cfg.post_setup_cb=ready;cfg.post_trans_cb=done;
    ESP_ERROR_CHECK(spi_slave_initialize(SPI2_HOST,&bus,&cfg,SPI_DMA_DISABLED));
    ESP_ERROR_CHECK(xTaskCreate(linkTask,"RP",4096,NULL,5,NULL)==pdPASS?ESP_OK:ESP_ERR_NO_MEM);
}
void loop(){
    static uint32_t last=millis(),frame;
    pollKeys();
    bool redraw=eventCount||millis()-frame>=220;
    int old=ui.rotation;
    if(bootMs>=2400)for(int i=0;i<eventCount;i++)ui.event(events[i]);
    eventCount=0;
    if(old!=ui.rotation)cmd(0x36,ui.rotation?0xc0:0);
    xQueueOverwrite(demands,&ui.request);
    xQueuePeek(readings,&ui.r,0);
    uint8_t one;
    ui.bleReady=bleSynced;ui.rf.hasBle=bleSynced;
    scan(xQueueReceive(scans,&one,0)==pdTRUE||ui.scan);ui.scan=false;
    if(ui.rf.id!=scanId)ui.rf.when=millis();
    ui.rf.id=scanId;ui.rf.state=scanState;memcpy(ui.rf.dbm,levels,13);
    xQueueOverwrite(radioQueue,&ui.rf);
    ui.now=millis();ui.safety();ui.recordVolt();ui.heap=ESP.getFreeHeap()/1024;
    lv_tick_inc(ui.now-last);last=ui.now;
    lv_timer_handler();
    if(redraw&&bootMs>=2400){frame=ui.now;syncChart();lv_obj_invalidate(lv_scr_act());lv_refr_now(NULL);}
    delay(1);
}
