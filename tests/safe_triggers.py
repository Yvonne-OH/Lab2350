"""Additional real-device test, only for the pinned 1.02 input-only board."""
import struct,zlib
from native_usb import open_device,packet,usb
d=open_device('0AE6E07B7E8E8256')
seq=0
buf=bytearray()
def get(cmd):
    while len(buf)<20 or len(buf)<20+struct.unpack_from('<I',buf,10)[0]:
        buf.extend(d.read(129,64,timeout=1500))
    magic,s,v,flags,c,n,r=struct.unpack_from('<IHBBHIH',buf)
    assert (magic,s,v,c,r)==(0x4c423235,seq,1,cmd,0)
    assert zlib.crc32(buf[:16+n])==struct.unpack_from('<I',buf,16+n)[0]
    payload=bytes(buf[16:16+n]);del buf[:n+20]
    return flags,payload
def ask(cmd,data=b'',stream=0,err=0):
    global seq
    seq+=1
    d.write(1,packet(seq,cmd,data))
    if stream:_,raw=get(stream)
    f,p=get(cmd|0x8000)
    assert f==(11 if err else 3) and (not err or p[0]==err),(cmd,f,p)
    return raw if stream else p
try:
    assert struct.unpack_from('<HHII',ask(1))==(257,258,0x53504d41,515)
    assert struct.unpack_from('<III',ask(7))==(1,8,0)
    ask(0x701,err=3)
    print('1.02 confirmed, C5 communication not enabled')
    cfg=bytearray(36)
    struct.pack_into('<IIB',cfg,0,100000,512,1)
    cfg[17]=8
    ask(257,cfg)
    ask(261,struct.pack('<BBBBfII',1,0,0,0,4096.0,0,128))
    ask(258,struct.pack('<I',500),err=7)
    ask(262,struct.pack('<IHH',0,1,1),err=4)
    ask(259)
    vals=struct.unpack('<512H',ask(262,struct.pack('<IHH',0,1,1),0x9000))
    print('trigger timeout and FORCE recovery',min(vals),max(vals))
    ask(260)
    ask(513,struct.pack('<IIB15x',1000000,512,255))
    ask(515);bits=ask(518,bytes(8),0x9001)
    mask=bits[128]
    ask(517,struct.pack('<5B3xI',1,mask,255,0,0,128))
    ask(514,struct.pack('<I',500))
    got=ask(518,bytes(8),0x9001)
    assert len(got)==512 and got[128]==mask
    print('PIO real pattern at requested index 128',hex(mask),'unique values',len(set(got)))
    ask(516)
    assert ask(4)[2]==0
    print('PASS timeout, recovery, logic mask, output off. Static input does not prove edge timing.')
finally:usb.util.dispose_resources(d)
