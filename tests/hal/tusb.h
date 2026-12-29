#include <stddef.h>
unsigned tud_vendor_write_available(void);
unsigned tud_vendor_write(const void*,unsigned);
void tud_vendor_write_flush(void);
void tud_init(int);
void tud_task(void);
bool tud_ready(void);
unsigned tud_vendor_available(void);
unsigned tud_vendor_read(void*,unsigned);
