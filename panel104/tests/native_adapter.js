
        const queue=[]; let pending;
        const alt={interfaceClass:255,interfaceSubclass:1,alternateSetting:0,
          endpoints:['in','out'].map(direction=>({type:'bulk',endpointNumber:1,packetSize:64,direction}))};
        const device={vendorId:0x2e8a, productId:0x2350, serialNumber:'SERIAL',
          configuration:{interfaces:[{interfaceNumber:0,alternate:alt,alternates:[alt]}]},
          async open(){}, async claimInterface(){}, async close(){},
          async transferIn(){if(!queue.length)await new Promise(r=>pending=r);return queue.shift();},
          async transferOut(ep,data){
            const bytes=Uint8Array.from(await exchange(Array.from(data)));
            for(let j=0;j<bytes.length;j+=64)queue.push({data:new DataView(bytes.buffer,j,Math.min(64,bytes.length-j)),status:'ok'});
            pending?.();return {status:'ok'};
          }};
        Object.defineProperty(navigator,'usb',{value:{requestDevice:async()=>device,addEventListener(){},removeEventListener(){}}});
        