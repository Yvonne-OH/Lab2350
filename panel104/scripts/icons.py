from playwright.sync_api import sync_playwright
import pathlib,sys
with sync_playwright() as pw:
 b=pw.chromium.launch();p=b.new_page();p.goto(pathlib.Path(sys.argv[1]).resolve().as_uri())
 icons=p.evaluate('''async()=>Promise.all([...document.querySelectorAll(".icon-badge svg,.set-row svg,.bus-tile svg")].map(async s=>{
 let i=new Image,c=document.createElement("canvas");c.width=c.height=16;let g=c.getContext("2d");
 s.setAttribute("xmlns","http://www.w3.org/2000/svg");s.setAttribute("width",64);s.setAttribute("height",64);
 i.src="data:image/svg+xml,"+encodeURIComponent(s.outerHTML);await i.decode();g.imageSmoothingQuality="high";g.drawImage(i,0,0,16,16);
 return Array.from(g.getImageData(0,0,16,16).data).filter((v,i)=>i%4==3)}))''')
 print(len(icons));print(p.evaluate('[...document.querySelectorAll(".screen-slot:last-child svg")].map(x=>x.parentNode.className)'))
 open('firmware/c5_link/icons.h','w').write('static const uint8_t symbols[][256]={'+','.join('{'+','.join(map(str,a))+'}' for a in icons)+'};')
