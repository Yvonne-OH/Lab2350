#pragma once
#include "ui.h"
#include "soc/gpio_struct.h"
// Sole owner of IO9. PCF8574A SDA remains released throughout TFT writes.
static constexpr gpio_num_t CK=GPIO_NUM_9,SD=GPIO_NUM_7;
static Keys keys;
static int events[24],eventCount;
static uint32_t polled;
static void scl(bool b){gpio_set_level(CK,b);delayMicroseconds(9);}
static void sda(bool b){gpio_set_level(SD,b);delayMicroseconds(6);}
static int controls(){
    digitalWrite(8,HIGH);gpio_set_direction(CK,GPIO_MODE_INPUT_OUTPUT_OD);
    sda(1);scl(1);
    if(!gpio_get_level(SD)){
        for(int i=0;i<9;i++){scl(0);scl(1);}
    }
    if(!gpio_get_level(SD)||!gpio_get_level(CK))return -1;
    sda(0);scl(0);
    for(int m=128;m;m>>=1){sda(0x71&m);scl(1);scl(0);}
    sda(1);scl(1);bool ack=!gpio_get_level(SD);scl(0);
    int v=0;
    for(int i=0;i<8;i++){scl(1);v=2*v+gpio_get_level(SD);scl(0);}
    scl(1);scl(0);sda(0);scl(1);sda(1);
    return ack?v:-1;
}
static void pollKeys(){
    if(millis()-polled<2)return;
    polled=millis();
    int x=controls();ui.keyFault=x<0;
    int e=keys.read(x,polled);
    if(e&&eventCount<24)events[eventCount++]=e;
}
static inline void shiftByte(uint8_t v){
    for(int m=128;m;m>>=1){
        GPIO.out_w1tc.val=1<<9;
        if(v&m)GPIO.out_w1ts.val=1<<10;else GPIO.out_w1tc.val=1<<10;
        GPIO.out_w1ts.val=1<<9;
    }
}
static void cmd(uint8_t c,int data=-1){
    gpio_set_direction(CK,GPIO_MODE_INPUT_OUTPUT);digitalWrite(8,LOW);digitalWrite(2,LOW);
    shiftByte(c);digitalWrite(2,HIGH);
    if(data>=0)shiftByte(data);
    digitalWrite(8,HIGH);
}
static void rangeCmd(int c,int lo,int hi){
    cmd(c);digitalWrite(8,LOW);shiftByte(lo>>8);shiftByte(lo);shiftByte(hi>>8);shiftByte(hi);digitalWrite(8,HIGH);
}
static void pushPixels(lv_disp_drv_t*d,const lv_area_t*a,lv_color_t*p){
    pollKeys();
    if(gpio_get_level(SD)&&gpio_get_level(CK)){
        rangeCmd(0x2a,a->x1,a->x2);
        rangeCmd(0x2b,a->y1+ui.offset,a->y2+ui.offset);
        cmd(0x2c);digitalWrite(8,LOW);
        int n=lv_area_get_size(a);
        while(n--){uint16_t v=p++->full;shiftByte(v>>8);shiftByte(v);}
        digitalWrite(8,HIGH);
    }
    lv_disp_flush_ready(d);
}
static void displayInit(){
    pinMode(8,OUTPUT);digitalWrite(8,HIGH);
    pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(10,OUTPUT);
    pinMode(7,OUTPUT_OPEN_DRAIN);digitalWrite(7,HIGH);
    pinMode(9,OUTPUT_OPEN_DRAIN);digitalWrite(9,HIGH);
    gpio_input_enable(SD);gpio_input_enable(CK);
    digitalWrite(3,LOW);delay(20);digitalWrite(3,HIGH);delay(150);
    cmd(0x01);delay(150);cmd(0x11);delay(130);cmd(0x3a,0x55);
    cmd(0x36,0);cmd(0x21);cmd(0x13);cmd(0x29);delay(25);
    screen(pushPixels);
}
