/**
 * Web Serial transport for ESP32 spectrum front-end (Lab2350 Protocol v1.1 over CDC).
 * The ESP32-C3/C6 USB Serial/JTAG enumerates as a CDC-ACM modem — invisible to
 * WebUSB vendor-class filters, so real-hardware spectrum uses Web Serial instead.
 */
export class SerialTransport {
  constructor(options = {}) {
    this.kind = 'usb'; // treated as real hardware by the UI
    this.label = 'ESP32 (Web Serial)';
    this.baudRate = options.baudRate || 921600;
    this.device = null;
    this.reader = null;
    this.onReceive = null;
    this.onDisconnect = null;
    this._closing = false;
  }

  get isConnected() { return !!this.device; }

  static supported() {
    return typeof navigator !== 'undefined' && !!navigator.serial;
  }

  async connect() {
    if (!SerialTransport.supported()) {
      throw new Error('当前浏览器不支持 Web Serial，请使用 Chrome / Edge 桌面版');
    }
    if (!window.isSecureContext) {
      throw new Error('Web Serial 需要安全上下文：请通过 https:// 或 http://localhost 访问');
    }
    this.device = await navigator.serial.requestPort();
    await this.device.open({ baudRate: this.baudRate });
    this._closing = false;
    this._readLoop().catch(err => {
      if (!this._closing) this.onDisconnect?.(err.message || '串口读取失败');
    });
    this.device.addEventListener?.('disconnect', () => {
      if (!this._closing) {
        this._closing = true;
        this.onDisconnect?.('串口设备已拔出');
      }
    });
    return { vid: 0x303a, pid: 0x1001, product: this.label };
  }

  async _readLoop() {
    while (this.device && !this._closing) {
      this.reader = this.device.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value?.byteLength) this.onReceive?.(value);
        }
      } finally {
        this.reader.releaseLock();
        this.reader = null;
      }
      await new Promise(r => setTimeout(r, 20));
    }
  }

  async send(bytes) {
    if (!this.device?.writable) throw new Error('串口设备未连接');
    const writer = this.device.writable.getWriter();
    try {
      await writer.write(bytes);
    } finally {
      writer.releaseLock();
    }
  }

  async disconnect() {
    this._closing = true;
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    try { await this.device?.close(); } catch { /* ignore */ }
    this.device = null;
  }
}
