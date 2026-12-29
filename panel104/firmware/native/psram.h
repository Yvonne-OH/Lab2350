#pragma once
#if PSRAM_SPI
#include "hardware/structs/qmi.h"
#include "hardware/structs/xip_ctrl.h"
// SPI 03/02, no mode switch. Never map cached aliases or execute from CS1.
#define RAM ((volatile uint32_t *)(XIP_NOCACHE_NOALLOC_BASE+0x1000000))
static unsigned probe_ram(void){
    gpio_set_function(19,GPIO_FUNC_XIP_CS1);
    qmi_hw->m[1].timing=(1u<<30)|(1u<<28)|(5u<<17)|(4u<<12)|(2u<<8)|6;
    qmi_hw->m[1].rfmt=1u<<12;
    qmi_hw->m[1].wfmt=1u<<12;
    qmi_hw->m[1].rcmd=3;
    qmi_hw->m[1].wcmd=2;
    hw_set_bits(&xip_ctrl_hw->ctrl,XIP_CTRL_WRITABLE_M1_BITS);
    for(unsigned pass=0;pass<2;pass++){
        for(unsigned i=0;i<2097152;i+=1024) RAM[i]=0x5aa5ac39u^i^(0u-pass);
        for(unsigned i=0;i<2097152;i+=1024) if(RAM[i]!=(0x5aa5ac39u^i^(0u-pass))){
            hw_clear_bits(&xip_ctrl_hw->ctrl,XIP_CTRL_WRITABLE_M1_BITS);
            gpio_deinit(19);return 0;
        }
    }
    return 8388608;
}
#else
static unsigned probe_ram(void){return 0;}
#endif
