from pathlib import Path
import struct,hashlib
r=Path('release')
u=(r/'c5-link-input.uf2').read_bytes()
assert len(u)%512==0
for i in range(len(u)//512):
    chunk=u[512*i:512*i+512]
    a,b,flags,addr,n,num,total,family=struct.unpack_from('<8I',chunk)
    assert (a,b)==(0x0a324655,0x9e5d5157) and chunk[-4:]==bytes.fromhex('306fb10a')
    assert n==256 and num==i and flags&0x2000 and total==len(u)//512 and family==0xe48bff59 and addr==0x10000000+256*i
    if i<4:print(hex(addr),hex(family),total)
print('UF2 blocks',len(u)//512)
r=r/'esp32c5'
merged=(r/'c5_link.ino.merged.bin').read_bytes()
for suffix in ('bootloader.','partitions.',''):
    b=(r/f'c5_link.ino.{suffix}bin').read_bytes()
    at=merged.find(b)
    assert at>=0
    print(suffix or 'app',hex(at),len(b))
assert len(merged)==4194304 and at==0x10000 and b[0]==0xe9 and b[12]==23
assert hashlib.sha256(b[:-32]).digest()==b[-32:]
print('PASS embedded C5 app hash, 4 MiB merged image and UF2 headers')
