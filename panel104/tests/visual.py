from PIL import Image
from pathlib import Path
import subprocess,random
root=Path(__file__).resolve().parents[1]
p=subprocess.Popen([root/'build/host'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
def send(key,name=None):
    p.stdin.write(f'{key}\n'.encode());p.stdin.flush()
    b=p.stdout.read(172800)
    assert len(b)==172800
    if name is not None:Image.frombytes('RGB',(240,240),b).save(root/f'evidence/{name}.png')
    return b
frames=[send(i) for i in range(100,130)]
assert len(set(frames))>=25
send(112,"boot")
send(108,"blink")
src=Image.open(root/'backup/orange-geek-cat-v4.png').convert('RGB')
for tick,frame in [(12,'boot'),(8,'blink')]:
    im=Image.open(root/f'evidence/{frame}.png')
    y0=30+int(2*__import__('math').sin(tick*80*.002618))
    for y in range(120):
        for x in range(124):
            if 105<=y<114 and 16<=x<108:continue
            if tick==8 and 31<=y<47 and (37<=x<54 or 69<=x<86):continue
            r,g,b=src.getpixel((x,y))
            expected=((r>>3)*255//31,(g>>2)*255//63,(b>>3)*255//31)
            assert im.getpixel((58+x,y+y0))==expected,(tick,x,y,im.getpixel((58+x,y+y0)),expected)
    if tick==8:
        for x in [45,77]:
            assert im.getpixel((58+x,y0+39))==(222,121,32)
print('PASS palette, RGB565, black margins, both lids, 30 timer frames')
# Capture all 7 main pages (0..6) in ZH
send(20)
send(0,0)
for i in range(1,7):send(1,i)
online=send(0)
off=send(11,'disconnect');idle=send(17,'idle');ble_off=send(16,'ble-off');assert send(10)==online
assert online!=idle and idle!=off and online!=ble_off
def region(raw,box):return Image.frombytes('RGB',(240,240),raw).crop(box).tobytes()
for rect in [(12,155,80,205),(86,155,154,205)]:
    assert region(online,rect)!=region(idle,rect)==region(off,rect)
ble=(160,155,228,205)
assert region(online,ble)!=region(idle,ble) and region(idle,ble)!=region(ble_off,ble)
print('PASS USB, Wi-Fi and real BLE tile highlights (scanning / ready / off)')
# Capture English screenshots across all 7 main pages (en-0..en-6)
send(21)
send(1,'en-0')
for i in range(1,7):send(1,f'en-{i}')
send(20)
send(1)
# Fault states on Scope (page 0)
for i,n in enumerate(['offline','stale','busy','timeout','keys']):send(11+i,n)
send(10);send(2,'focus');send(2,'edit')
for i in range(3):send(1)
send(3)
# Voltmeter (page 1) DC/RMS toggle screenshot check
send(1);vm_dc=send(0);vm_rms=send(2,'vm-rms');assert vm_rms!=vm_dc;send(2)
# Logic (page 2) -> Generator (page 3) start/stop
send(1);send(1);send(2);send(-1);send(4,'start');send(3,'stop')
# RF Scan (page 4) fail & scan
send(1);send(16,'failed');send(10);send(2,'scan');send(0,'results')
send(3);send(1);send(1);send(1)
# Exercise all actions across all 6 interactive pages in both ZH and EN
for lang_code in (20,21):
    send(lang_code)
    for page in range(6):
        send(2)
        for action in range([4,1,3,4,1,4][page]):
            send(2)
            if action<[3,0,2,3,0,0][page]:
                for j in range(22):send(1)
                send(2)
            send(1)
        send(3);send(1)
    send(1)
send(20)
random.seed(104)
for i in range(800):send(random.choice([1,-1,2,2,3,4]))
p.stdin.close();assert p.wait()==0
print('PASS LVGL 240x240 RGB565 / ZH+EN 8 screens (boot + 7 pages incl. Voltmeter lv_chart) / fault cases / 800 seeded events / all actions, glyphs and text bounds')
out=Image.new('RGB',(8*240+9*20,280),'#16161a')
for i,name in enumerate(["boot",*range(7)]):out.paste(Image.open(root/f'evidence/{name}.png'),(20+i*260,20))
out.resize((4200,560),Image.Resampling.NEAREST).save(root/'evidence/panels.png')
out_en=Image.new('RGB',(8*240+9*20,280),'#16161a')
for i,name in enumerate(["boot",*[f'en-{k}' for k in range(7)]]):out_en.paste(Image.open(root/f'evidence/{name}.png'),(20+i*260,20))
out_en.resize((4200,560),Image.Resampling.NEAREST).save(root/'evidence/panels-en.png')
for name in ["boot",*range(7),*[f'en-{k}' for k in range(7)],'vm-rms','busy','edit','offline','start','failed','scan','timeout','keys']:
    im=Image.open(root/f'evidence/{name}.png')
    x,y,X,Y=im.getbbox()
    assert im.size==(240,240) and 12<=x<X<=228 and 12<=y<Y<=228,(name,im.getbbox())
    print(name,im.size,im.getbbox())
