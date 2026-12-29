"""Local USB regression. Only run against the safe input-only build."""
import sys, time, struct, zlib, pathlib
import usb.core, usb.util, usb.backend.libusb1

def open_device(serial):
    backend=usb.backend.libusb1.get_backend(find_library=lambda _: '/opt/homebrew/lib/libusb-1.0.dylib') if sys.platform=='darwin' else None
    matches=[d for d in usb.core.find(find_all=True,backend=backend,idVendor=0x2e8a,idProduct=0x2350)
             if d.serial_number==serial and d.product=='Lab2350 Native']
    assert len(matches)==1
    dev=matches[0]
    usb.util.claim_interface(dev,0)
    return dev

def packet(seq,cmd,p=b''):
    raw=struct.pack('<IHBBHIH',0x4c423235,seq,1,3,cmd,len(p),0)+p
    return raw+struct.pack('<I',zlib.crc32(raw))

def regression(d,folder):
    seq=0
    rx=bytearray()
    def read():
        while len(rx)<16 or len(rx)<20+int.from_bytes(rx[10:14],'little'):
            rx.extend(d.read(129,64,timeout=2000))
        magic,s,v,f,c,n,r=struct.unpack_from('<IHBBHIH',rx)
        assert (magic,s,v,r)==(0x4c423235,seq,1,0)
        assert zlib.crc32(rx[:16+n])==int.from_bytes(rx[16+n:20+n],'little')
        p=bytes(rx[16:16+n])
        del rx[:20+n]
        return c,f,p
    def req(cmd,p=b'',error=0,stream=0,damage=False,split=False):
        nonlocal seq
        seq+=1
        raw=packet(seq,cmd,p)
        if damage: raw=raw[:-1]+bytes([raw[-1]^1])
        if split:
            d.write(1,raw[:7]); time.sleep(.01); raw=raw[7:]
        d.write(1,raw)
        if stream:
            c,f,data=read()
            assert c==stream and f==19
        c,f,resp=read()
        assert c==cmd|0x8000 and f==(11 if error else 3),(cmd,c,f,resp)
        if error: assert struct.unpack_from('<HH',resp)==(error,cmd)
        return data if stream else resp
    info=req(1,split=True)
    caps=req(7)
    print('serial',d.serial_number,'info',struct.unpack('<HH6IHH32s',info),'caps',struct.unpack('<9I3B9x',caps))
    assert info[32:48].decode()==d.serial_number and struct.unpack_from('<3I',caps)==(1,8,0)
    assert struct.unpack_from('<I',info,4)[0]==0x53504d41
    for _ in range(3):
        t=time.monotonic()
        pong=req(3,b'LB25')
        assert pong[:4]==b'LB25'
        print('ping uptime ms',int.from_bytes(pong[4:],'little'),'rtt ms',round((time.monotonic()-t)*1000,3))
        time.sleep(.05)
    for digital,rates in [(False,[10000,100000,250000]),(True,[100000,1000000,5000000])]:
        base=512 if digital else 256
        req(base+6,bytes(8),error=4)
        req(base+1,b'',error=1)
        req(base+1,bytes(24 if digital else 36),error=8)
        for rate in rates:
            n=2048
            cfg=bytearray(24 if digital else 36)
            struct.pack_into('<IIB',cfg,0,rate,n,255 if digital else 1)
            if not digital: cfg[17]=8
            ack=req(base+1,cfg)
            assert struct.unpack_from('<IH',ack,8)==(rate,n)
            t=time.monotonic()
            req(base+2,struct.pack('<I',500))
            elapsed=time.monotonic()-t
            raw=req(base+6,bytes(8) if digital else struct.pack('<IHH',0,1,1),stream=0x9000+digital)
            values=raw if digital else struct.unpack('<2048H',raw)
            assert len(values)==n and (digital or 0<min(values)<=max(values)<4096)
            label='logic' if digital else 'temp_adc'
            print(label,'configured sps',rate,'samples',len(values),'min/max',min(values),max(values),'arm RTT ms',round(1000*elapsed,3))
            (folder/f'{label}_{rate}.bin').write_bytes(raw)
            req(base+4)
    req(0x301,bytes(28),error=11)
    req(0x302,b'\1',error=11)
    assert req(0x303,b'\1')==b'\0'
    req(3,b'FAIL',damage=True,error=2)
    req(0x777,error=3)
    assert req(3,b'GOOD')[:4]==b'GOOD'
    print('status',struct.unpack('<4B7I',req(4)))
    print('PASS framing, CRC, invalid state/length/rate, abort, output lock, recovery')

if __name__=='__main__':
    dev=open_device(sys.argv[1])
    try: regression(dev,pathlib.Path(sys.argv[2]))
    finally: usb.util.dispose_resources(dev)
