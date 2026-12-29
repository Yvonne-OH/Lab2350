#pragma once
#include <stdint.h>
extern unsigned now;
#define to_ms_since_boot(t) (now)
#define time_us_64() ((uint64_t)now*1000)
