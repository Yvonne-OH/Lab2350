#include "tusb.h"
#include "pico/unique_id.h"
#include "lab2350_protocol.h"
char serial_id[32];
static const tusb_desc_device_t device = {
    .bLength=18,.bDescriptorType=TUSB_DESC_DEVICE,.bcdUSB=0x0200,
    .bMaxPacketSize0=64,.idVendor=LAB2350_USB_VID,.idProduct=LAB2350_USB_PID,
    .bcdDevice=0x0102,.iManufacturer=1,.iProduct=2,.iSerialNumber=3,.bNumConfigurations=1
};
static const uint8_t cfg[] = {
    TUD_CONFIG_DESCRIPTOR(1,1,0,32,0,100),
    9,TUSB_DESC_INTERFACE,0,0,2,0xff,1,0,0,
    7,TUSB_DESC_ENDPOINT,1,TUSB_XFER_BULK,64,0,0,
    7,TUSB_DESC_ENDPOINT,0x81,TUSB_XFER_BULK,64,0,0
};
const uint8_t *tud_descriptor_device_cb(void){return (const uint8_t *)&device;}
const uint8_t *tud_descriptor_configuration_cb(uint8_t index){return index?NULL:cfg;}
const uint16_t *tud_descriptor_string_cb(uint8_t index,uint16_t lang){
    static uint16_t out[33];
    const char *names[]={"","Lab2350","Lab2350 Native",serial_id};
    if(index>3)return NULL;
    unsigned n=0;
    if(!index) out[++n]=0x409;
    else while(n<31 && names[index][n]) {out[n+1]=names[index][n]; n++;}
    out[0]=0x300 | (2*n+2);
    return out;
}
