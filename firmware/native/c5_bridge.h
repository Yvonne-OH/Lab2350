#pragma once
#include "../c5_link/link_wire.h"
#ifdef LINK_TEST
static int wire_transfer(const link_packet*,link_packet*);
static void wire_release(void);
#else
#include "hardware/spi.h"
static bool bus_active;
static void wire_release(void){
    if(!bus_active)return;
    gpio_put(45,1);spi_deinit(spi1);
    gpio_deinit(44);gpio_deinit(46);gpio_deinit(47);gpio_deinit(45);
    bus_active=false;
}
static int wire_transfer(const link_packet *send,link_packet *recv){
    gpio_init(41);gpio_disable_pulls(41);
    absolute_time_t deadline=make_timeout_time_ms(24);
    while(gpio_get(41))if(time_reached(deadline))return 0;
    if(!bus_active){
    gpio_init(45);gpio_put(45,1);gpio_set_dir(45,true);
    spi_init(spi1,500000);
    spi_set_format(spi1,8,SPI_CPOL_0,SPI_CPHA_0,SPI_MSB_FIRST);
    gpio_set_function(44,GPIO_FUNC_SPI);
    gpio_set_function(46,GPIO_FUNC_SPI);
    gpio_set_function(47,GPIO_FUNC_SPI);
    bus_active=true;
    }
    busy_wait_us_32(5);gpio_put(45,0);busy_wait_us_32(5);
    int n=spi_write_read_blocking(spi1,(const uint8_t*)send,(uint8_t*)recv,64);
    busy_wait_us_32(5);gpio_put(45,1);busy_wait_us_32(100);
    return n==64;
}
#endif
static uint32_t session_key,last_seen,link_errors;
static uint16_t link_seq;
static int exchange_body(const segment *body,uint8_t op,uint32_t samples_sent,link_packet *response){
    link_packet request={0},dummy={0},stale;
    request.seq=++link_seq;request.nonce=session_key;request.uptime=ms();
    request.delivered=samples_sent;request.op=op;if(body)memcpy((uint8_t*)&request+20,body,40);seal(&request);
    dummy.seq=++link_seq;dummy.nonce=session_key;dummy.op=LINK_NOP;seal(&dummy);
    if(!wire_transfer(&request,&stale)||!wire_transfer(&dummy,response)||!matched_link(&request,response)){
        session_key=0;link_errors++;wire_release();return 0;
    }
    last_seen=ms();return 1;
}
static int transact(uint8_t op,uint32_t n,link_packet *a){return exchange_body(NULL,op,n,a);}
static void bridge_poll(int scan_request,uint32_t delivered,uint8_t report[48]){
    link_packet a;
    int alive=0;
    memset(report,0,48);
    if(!session_key||ms()-last_seen>2000){
        session_key=((uint32_t)time_us_64()^0x45354335u^link_seq)|1;
        if(!transact(LINK_HELLO,delivered,&a))goto finish;
    }
    alive=transact(scan_request?LINK_SCAN:LINK_STATUS,delivered,&a);
    if(alive){
        report[0]=1;report[1]=a.scan_state;
        memcpy(report+4,&a.uptime,16);
        memcpy(report+20,a.dbm,13);
    }
finish:
    memcpy(report+36,&link_errors,4);
}
