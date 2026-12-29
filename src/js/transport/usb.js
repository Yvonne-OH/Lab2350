/**
 * WebUSB transport for RP2350 (Lab2350 vendor-specific interface).
 * Requires Chromium-based browser and a secure context (https:// or localhost).
 */
import { USB_FILTER, USB_CLASS, USB_SUBCLASS } from '../protocol/constants.js';

export class WebUsbTransport {
  constructor() {
    this.kind = 'usb';
    this.matchSeq=true;
    this.device = null;
    this.epOut = 1;
    this.epIn = 1;
    this.epStream = 2;
    this.packetSize = 512;
    this.onReceive = null;
    this.onDisconnect = null;
    this._reading = false;
    this._handleDisconnect = ev => {
      if (ev.device === this.device) {
        this.device = null;
        this._reading = false;
        this.onDisconnect?.('设备已拔出');
      }
    };
  }

  get isConnected() { return !!this.device; }

  static supported() {
    return typeof navigator !== 'undefined' && !!navigator.usb;
  }

  static async pairedDevices() {
    if (!WebUsbTransport.supported()) return [];
    return navigator.usb.getDevices();
  }

  async connect(device = null) {
    if (!WebUsbTransport.supported()) {
      throw new Error('当前浏览器不支持 WebUSB，请使用 Chrome / Edge（或切换到虚拟仪器模式）');
    }
    if (!window.isSecureContext) {
      throw new Error('WebUSB 需要安全上下文：请通过 https:// 或 http://localhost 访问');
    }
    this.device = device || await navigator.usb.requestDevice({ filters: [USB_FILTER] });
    if (this.device.vendorId !== USB_FILTER.vendorId || this.device.productId !== USB_FILTER.productId) {
      throw new Error(`设备 VID/PID 不匹配：0x${this.device.vendorId.toString(16)}:0x${this.device.productId.toString(16)}`);
    }
    await this.device.open();
    const cfg = this.device.configuration || (await this.device.selectConfiguration(1), this.device.configuration);
    const iface = cfg.interfaces.find(i => i.alternates?.some(a =>
      a.interfaceClass === USB_CLASS && a.interfaceSubclass === USB_SUBCLASS));
    if(!iface)throw Error('找不到 Lab2350 USB 接口');
    const alt = iface.alternates.find(a => a.interfaceClass === USB_CLASS && a.interfaceSubclass===USB_SUBCLASS);
    await this.device.claimInterface(iface.interfaceNumber);
    if (iface.alternate?.alternateSetting !== alt.alternateSetting) {
      await this.device.selectAlternateInterface(iface.interfaceNumber, alt.alternateSetting);
    }
    const out = alt.endpoints.find(e => e.direction === 'out' && e.type === 'bulk');
    const ins = alt.endpoints.filter(e => e.direction === 'in' && e.type === 'bulk');
    if (!out || ins.length < 1) throw new Error('USB 接口缺少必需的 Bulk 端点');
    this.epOut = out.endpointNumber;
    this.epIn = (ins.find(e => e.endpointNumber === 1) || ins[0]).endpointNumber;
    this.epStream = (ins.find(e => e.endpointNumber === 2) || ins[0]).endpointNumber;
    this.packetSize = out.packetSize || 512;
    navigator.usb.addEventListener('disconnect', this._handleDisconnect);
    this._reading = true;
    this._readLoop(this.epIn);
    if (this.epStream !== this.epIn) this._readLoop(this.epStream);
    return { vid: this.device.vendorId, pid: this.device.productId, product: this.device.productName };
  }

  async _readLoop(ep) {
    while (this._reading && this.device) {
      try {
        const res = await this.device.transferIn(ep, this.packetSize);
        if (res.data && res.data.byteLength) this.onReceive?.(new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength));
        if (res.status === 'stall') await this.device.clearHalt('in', ep);
      } catch (err) {
        if (!this._reading) break;
        this._reading = false;
        this.onDisconnect?.(err.message || 'USB 读取失败');
        break;
      }
    }
  }

  async send(bytes) {
    if (!this.device) throw new Error('USB 设备未连接');
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const res = await this.device.transferOut(this.epOut, data);
    if (res.status !== 'ok'||(res.bytesWritten!=null&&res.bytesWritten!==data.length)) throw new Error(`USB 写入失败: ${res.status}`);
  }

  async disconnect() {
    this._reading = false;
    if (typeof navigator !== 'undefined' && navigator.usb) {
      navigator.usb.removeEventListener('disconnect', this._handleDisconnect);
    }
    const dev = this.device;
    this.device = null;
    if (dev) {
      try { await dev.close(); } catch { /* ignore */ }
    }
  }
}
