#pragma once
#include "pico/stdlib.h"
#include "engine.h"
extern uint16_t samples[DEPTH*2];
extern uint16_t bits[DEPTH*2];
extern uint8_t wave[256];
unsigned engines_init(void);
bool capture(bool digital,block *b);
void stop_output(void);
bool start_output(float hz);
