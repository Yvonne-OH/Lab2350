import {PayloadWriter} from './protocol/codec.js';
import {CMD} from './protocol/constants.js';
import {genConfigureRequest,pingRequest,pingResponse} from './protocol/commands.js';
const el=id=>document.getElementById(id);
export const native=c=>c?.info?.hardwareRev===0x53504d41;
export const modern=c=>native(c)&&c.info.firmwareVersion>=0x102;
export const frontend=c=>modern(c)&&!!(c.info.featureFlags&256);
export async function heartbeat(c){
  const nonce=crypto.getRandomValues(new Uint32Array(1))[0];
  const f=await c.request(CMD.PING,pingRequest(nonce),{timeout:950,retry:0});
  if(f.payload.length!==8||pingResponse(f.payload).nonce!==nonce)throw Error('PING 校验失败');
}
function numeric(id){
  const s=el(id).value.trim();
  if(!s||!Number.isFinite(+s))throw Error('请填写实测校准值');
  return +s;
}
export function nativeScope(c,s){
  const afe=frontend(c), mask=s.channelMask;
  if(!mask||mask>=(1<<c.capabilities.scopeChannels))throw Error('请选择可用通道');
  const src=afe?s.triggerSource:0;
  const gain=afe?[+el('gain1').value,+el('gain2').value]:[0,0];
  const coeff=[0,1].map(ch=>{
    const scale=afe?numeric('mv'+ch+gain[ch])/1000:numeric('vref')/4095;
    const zero=afe?numeric('zero'+ch+gain[ch]):0;
    if(!scale||(!afe&&(scale<=0||scale>5/4095)))throw Error('校准系数无效');
    return {scale:scale*(s.probe10x[ch]?10:1),zero};
  });
  const cfg={sampleRate:s.sampleRate,recordLength:s.recordLength,channelMask:mask,
    triggerSource:afe?src:+el('adc-input').value};
  if(modern(c)){
    Object.assign(cfg,{triggerMode:s.triggerMode,triggerSlope:s.triggerSlope,holdoffNs:s.holdoffNs,
      triggerLevel:s.triggerLevel/coeff[src].scale+coeff[src].zero,
      preTriggerSamples:Math.floor(s.recordLength*.3)});
    if(coeff[src].scale<0&&cfg.triggerSlope<2)cfg.triggerSlope^=1;
    if(afe){cfg.rangeIdx=gain;cfg.coupling=[s.coupling[0],0];}
  }
  return {cfg,coeff};
}
export function nativeDecode(f,mask,coeff){
  const v=new DataView(f.payload.buffer,f.payload.byteOffset,f.payload.byteLength);
  const n=v.byteLength/(mask===3?4:2),channels={};
  if(!Number.isInteger(n))throw Error('采集帧长度错误');
  for(let ch=0;ch<2;ch++)if(mask&(1<<ch))channels[ch]=new Float32Array(n);
  let pos=0;
  for(let i=0;i<n;i++)for(let ch=0;ch<2;ch++)if(channels[ch]){
    channels[ch][i]=(v.getUint16(pos,true)-coeff[ch].zero)*coeff[ch].scale;pos+=2;
  }
  return {channels};
}
export async function disable(c){
  if(!native(c)||!c.connected||!c.capabilities?.genChannels)return;
  const f=await c.request(CMD.GEN_DISABLE,Uint8Array.of(1),{timeout:650,retry:0});
  if(f.payload[0]!==0)throw Error('未确认关闭输出');
}
export async function program(c,g,valid){
  if(!c.capabilities.genChannels)throw Error('固件已锁定 DAC');
  await disable(c);
  if(!valid()||!g.enabled)return;
  if(modern(c)&&+el('dac-mode').value){
    await c.request(0x30b,Uint8Array.of(+el('dac-mode').value));
  }else if(modern(c)){
    const cal=new PayloadWriter(8).f32(numeric('dac32')).f32(numeric('dac224')).view;
    await c.request(0x30a,cal);
  }else{
    if(g.waveform>2)throw Error('旧固件仅支持正弦、方波、三角');
    g={...g,phaseDeg:0,duty:.5,offsetV:0,amplitudeVpp:0};
  }
  if(!valid())return;
  if(!modern(c)||!+el('dac-mode').value)await c.request(CMD.GEN_CONFIGURE,genConfigureRequest(g));
  if(!valid())return;
  const f=await c.request(CMD.GEN_ENABLE,Uint8Array.of(1));
  if(f.payload[0]!==1)throw Error('未确认输出');
  if(!valid())await disable(c);
}
