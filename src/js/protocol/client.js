/**
 * Lab2350 USB Protocol v1.0 — Host client: request/response correlation,
 * stream routing, credit accounting, retry & diagnostics.
 */
import { encodeFrame, FrameParser, parseError, hexDump, crc32 } from './codec.js';
import { FLAGS, RESPONSE_FLAG, STREAM_FLAG, CMD, CMD_NAME, ERR_NAME } from './constants.js';
import {logicConfigureRequest,logicStreamStartRequest,streamAckRequest,infoResponse, capabilitiesResponse } from './commands.js';

export class Lab2350Error extends Error {
  constructor(code, message, frame = null) {
    super(message || `设备返回错误 ${ERR_NAME[code] || code} (0x${code.toString(16)})`);
    this.name = 'Lab2350Error';
    this.code = code;
    this.frame = frame;
  }
}

export class Lab2350Client {
  constructor(transport) {
    this.transport = transport;
    this.hostSeq = 1;
    this.pending = []; // FIFO per command
    this.streamHandler = null;
    this.log = [];
    this.maxLog = 600;
    this.listeners = new Map();
    this.stats = {
      framesTx: 0, framesRx: 0, crcErrors: 0, retries: 0,
      drops: 0, avgRttUs: 0, peakRttUs: 0, resyncs: 0,
    };
    this._rttSum = 0;
    this._rttCount = 0;
    this.parser = new FrameParser(
      f => this._onFrame(f),
      e => this._onParserError(e)
    );
    this.connected = false;
    this.info = null;
    this.capabilities = null;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event)?.delete(fn);
  }

  emit(event, data) {
    for (const fn of this.listeners.get(event) || []) {
      try { fn(data); } catch (err) { console.error('[Lab2350Client] listener error', err); }
    }
  }

  async connect() {
    await this.transport.connect();
    this.transport.onReceive = bytes => this.parser.push(bytes);
    this.transport.onDisconnect = reason => {
      this.connected = false;
      this._record('LINK', `连接断开: ${reason}`);
      this.disconnect();
    };
    this.connected = true;
    this._record('LINK', '连接已建立', { kind: this.transport.kind });
    const infoFrame = await this.request(CMD.GET_INFO, null, { timeout: 1500 });
    this.info = infoResponse(infoFrame.payload);
    try {
      const capFrame = await this.request(CMD.GET_CAPABILITIES, null, { timeout: 1000 });
      this.capabilities = capabilitiesResponse(capFrame.payload);
    } catch {
      this.capabilities = null; // older firmware
    }
    this.emit('connected', { info: this.info, capabilities: this.capabilities });
    return this.info;
  }

  async disconnect() {
    this.connected = false;
    for (const p of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Lab2350Error(ERR_DISCONNECTED, '连接已断开'));
    }
    this.pending = [];
    this.transport.onDisconnect=null;this.transport.onReceive=null;
    await this.transport.disconnect();
    this.parser.reset();
    this.emit('disconnected', {});
  }

  /**
   * Send a command and await its response frame.
   * @param {number} cmd
   * @param {Uint8Array|null} payload
   * @param {object} opts {timeout, flags, retry, onStreamFrame, silent}
   */
  async request(cmd, payload = null, opts = {}) {
    if (!this.connected && !opts.allowBeforeLink) throw new Lab2350Error(ERR_DISCONNECTED, '设备未连接');
    const timeout = opts.timeout ?? 1200;
    const retries = opts.retry ?? ([1,3,4,7].includes(cmd)?1:0);
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const seq = this.hostSeq++ & 0xffff;
      const flags = (opts.flags ?? FLAGS.SINGLE_FRAME);
      const frame = encodeFrame(seq, cmd, payload, flags);
      const t0 = performance.now();
      try {
        const response = await new Promise((resolve, reject) => {
          const entry = {
            cmd, seq, resolve, reject, t0, timer: null,
            onStreamFrame: opts.onStreamFrame || null,
            streamFrames: 0,
          };
          entry.timer = setTimeout(() => {
            this.pending = this.pending.filter(p => p !== entry);
            this.stats.drops++;
            reject(new Lab2350Error(0x0007, `${CMD_NAME[cmd] || 'CMD'} 响应超时 (${timeout} ms)`));
          }, timeout);
          this.pending.push(entry);
          this.transport.send(frame).catch(err => {
            clearTimeout(entry.timer);
            this.pending = this.pending.filter(p => p !== entry);
            reject(err);
          });
        });
        const rttUs = Math.round((performance.now() - t0) * 1000);
        this._rttSum += rttUs;
        this._rttCount++;
        this.stats.avgRttUs = Math.round(this._rttSum / this._rttCount);
        this.stats.peakRttUs = Math.max(this.stats.peakRttUs, rttUs);
        this._record('TX', `${CMD_NAME[cmd] || 'CMD'} 0x${cmd.toString(16).padStart(4, '0')}`, {
          seq, cmd, flags, payload, rttUs,
        });
        if (response.flags & FLAGS.ERROR) {
          const err = parseError(response);
          throw new Lab2350Error(err.code, `${CMD_NAME[cmd] || 'CMD'} 失败: ${ERR_NAME[err.code] || err.code}`, response);
        }
        return response;
      } catch (err) {
        lastErr = err;
        if (err instanceof Lab2350Error && err.code !== 0x0007) throw err; // non-retryable
        if (attempt < retries) { this.stats.retries++; continue; }
        throw err;
      }
    }
    throw lastErr;
  }

  /** Send a single frame without awaiting a response (flow control / abort). */
  async sendRaw(cmd, payload = null, flags = FLAGS.SINGLE_FRAME) {
    const seq = this.hostSeq++ & 0xffff;
    const frame = encodeFrame(seq, cmd, payload, flags);
    this._record('TX', `${CMD_NAME[cmd] || 'CMD'} 0x${cmd.toString(16).padStart(4, '0')}`, { seq, cmd, flags, payload });
    await this.transport.send(frame);
    return frame;
  }

  /** Register a handler for EP2 stream frames; returns an unregister function. */
  setStreamHandler(fn) {
    this.streamHandler = fn;
    return () => { if (this.streamHandler === fn) this.streamHandler = null; };
  }

  async checkLogicFlow(){
    if(this.streamHandler)throw Error('已有流请求');
    const cfg={sampleRate:1000000,recordLength:512,frameSamples:512,credits:1};
    let count=0, fault;
    const remove=this.setStreamHandler(f=>{
      if(f.cmd!==0x9001||f.seq!==count+1||f.payload.length!==512)fault=Error('流序号或长度错误');
      count++;
    });
    const wait=async target=>{
      const until=performance.now()+1000;
      while(count<target&&this.connected&&performance.now()<until)
        await new Promise(resolve=>setTimeout(resolve,10));
      if(fault||count!==target)throw fault||Error('信用点或流数量错误');
    };
    try{
      await this.request(CMD.LOGIC_CONFIGURE,logicConfigureRequest(cfg));
      await this.request(CMD.LOGIC_STREAM_START,logicStreamStartRequest(cfg));
      await wait(1);
      await new Promise(resolve=>setTimeout(resolve,80));
      await wait(1);
      await this.request(CMD.STREAM_ACK,streamAckRequest(1,1),{flags:7});
      await wait(2);
      await this.request(CMD.LOGIC_STREAM_STOP);
      return count;
    }catch(e){
      if(this.connected)await this.sendRaw(CMD.STREAM_ABORT).catch(()=>{});
      throw e;
    }finally{remove();}
  }

  _onFrame(frame) {
    this.stats.framesRx++;
    if ((frame.cmd & 0xf000) === STREAM_FLAG) {
      this._record('STREAM', `流 0x${frame.cmd.toString(16).padStart(4, '0')}`, {
        seq: frame.seq, cmd: frame.cmd, flags: frame.flags, payload: frame.payload,
      });
      // Deliver to active pending stream request first, then global handler
      const streamPending = this.pending.find(p => p.onStreamFrame && ({0x9000:CMD.SCOPE_GET_BLOCK,0x9001:CMD.LOGIC_GET_BLOCK,0x9003:CMD.SPECTRUM_GET_FRAME}[frame.cmd]===p.cmd) && (!this.transport.matchSeq || p.seq === frame.seq));
      if (streamPending) {
        streamPending.streamFrames++;
        try { streamPending.onStreamFrame(frame); } catch (e) {
          this.pending=this.pending.filter(p=>p!==streamPending);
          clearTimeout(streamPending.timer);streamPending.reject(e);
        }
      }
      this.streamHandler?.(frame);
      return;
    }
    if (frame.cmd & RESPONSE_FLAG) {
      const reqCmd = frame.cmd & 0x7fff;
      const idx = this.pending.findIndex(p => p.cmd === reqCmd && (!this.transport.matchSeq || p.seq === frame.seq));
      if (idx >= 0) {
        const [entry] = this.pending.splice(idx, 1);
        clearTimeout(entry.timer);
        const rttUs = Math.round((performance.now() - entry.t0) * 1000);
        this._record('RX', `${CMD_NAME[reqCmd] || 'ACK'} 0x${frame.cmd.toString(16).padStart(4, '0')}${frame.flags & FLAGS.ERROR ? ' ERR' : ''}`, {
          seq: frame.seq, cmd: frame.cmd, flags: frame.flags, payload: frame.payload, rttUs,
        });
        entry.resolve(frame);
      } else {
        this._record('RX', `未匹配响应 0x${frame.cmd.toString(16)}`, { seq: frame.seq, cmd: frame.cmd, flags: frame.flags, payload: frame.payload });
      }
      return;
    }
    this._record('RX', `未请求帧 0x${frame.cmd.toString(16)}`, { seq: frame.seq, cmd: frame.cmd, flags: frame.flags, payload: frame.payload });
  }

  _onParserError(e) {
    if (e.type === 'BAD_CRC') this.stats.crcErrors++;
    else this.stats.resyncs++;
    this._record('WARN', `帧解析 ${e.type}`, e);
    this.emit('parserError', e);
  }

  _record(dir, label, meta = {}) {
    if (dir === 'TX') this.stats.framesTx++;
    const entry = {
      t: Date.now(),
      dir,
      label,
      seq: meta.seq ?? null,
      cmd: meta.cmd ?? null,
      flags: meta.flags ?? 0,
      len: meta.payload?.byteLength ?? 0,
      hex: meta.payload ? hexDump(meta.payload, 32) : '',
      rttUs: meta.rttUs ?? null,
      crcOk: meta.flags != null ? true : null,
    };
    this.log.push(entry);
    if (this.log.length > this.maxLog) this.log.shift();
    this.emit('log', entry);
  }

  clearLog() { this.log = []; this.emit('log', null); }
}

const ERR_DISCONNECTED = 0xff00;
export { crc32 };
