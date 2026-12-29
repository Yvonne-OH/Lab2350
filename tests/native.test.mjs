import test from 'node:test';
import assert from 'node:assert/strict';
import { Lab2350Client } from '../src/js/protocol/client.js';
import { encodeFrame, decodeFrame } from '../src/js/protocol/codec.js';
import { logicStreamStartRequest, decodeSpectrumFrame } from '../src/js/protocol/commands.js';
import { nativeDecode } from '../src/js/native.js';
test('native dual calibration supports negative slope and rejects partial records',()=>{
  const f={payload:Uint8Array.of(128,0,120,0,132,0,136,0)};
  const dec=nativeDecode(f,3,[{zero:128,scale:.25},{zero:128,scale:-.5}]);
  assert.deepEqual([...dec.channels[0]],[0,1]);
  assert.deepEqual([...dec.channels[1]],[4,-4]);
  assert.throws(()=>nativeDecode({payload:f.payload.slice(1)},3,[]));
});
test('credit vector is 12 bytes and little endian',()=>{
  assert.deepEqual([...logicStreamStartRequest({sampleRate:1000000,credits:1})],
    [64,66,15,0,255,0,0,2,1,0,0,0]);
});
test('missing RF energy is not a floor measurement',()=>{
  const p=new Uint8Array(32);
  p[24]=2;p[29]=128;p[30]=120;p[31]=236;
  const {bins}=decodeSpectrumFrame({payload:p});
  assert.ok(Number.isNaN(bins[0]));assert.equal(bins[1],-50);
  assert.throws(()=>decodeSpectrumFrame({payload:p.slice(1)}));
});
test('USB ignores late response, fails pending requests on disconnect and never retries enable',async()=>{
  const sent=[];
  const c=new Lab2350Client({matchSeq:true,async send(b){sent.push(decodeFrame(b));},async disconnect(){}});
  c.connected=true;
  const result=c.request(3);
  c.parser.push(encodeFrame(0,0x8003));
  assert.equal(c.pending.length,1);
  c.parser.push(encodeFrame(sent[0].seq,0x8003));await result;
  await assert.rejects(c.request(0x302,Uint8Array.of(1),{timeout:10}),/超时/);
  assert.equal(sent.length,2);
  const pending=assert.rejects(c.request(4),/断开/);
  await c.disconnect();await pending;assert.equal(c.pending.length,0);
});
