// Zero-backend P2P Multiplayer via PeerJS (WebRTC)
// Designed as a clean module so it can be swapped to Supabase Realtime later if needed.

const PEER_PREFIX = 'snookerdssi-v1-';

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `SNK-${suffix}`;
}

export class NetworkManager {
  constructor() {
    this.peer = null;
    this.conn = null;
    this.role = null; // 'host' | 'guest'
    this.roomCode = null;
    this.connected = false;
    this.listeners = new Map();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
  }

  emit(event, data) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) fn(data);
  }

  disconnect() {
    if (this.conn) {
      try { this.conn.close(); } catch {}
      this.conn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.connected = false;
    this.role = null;
    this.roomCode = null;
  }

  createRoom(customCode = null) {
    this.disconnect();
    const PeerClass = window.Peer;
    if (!PeerClass) {
      return Promise.reject(new Error('PeerJS ยังโหลดไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต'));
    }

    const code = (customCode || generateRoomCode()).toUpperCase();
    this.roomCode = code;
    this.role = 'host';

    return new Promise((resolve, reject) => {
      const peerId = `${PEER_PREFIX}${code}`;
      const peer = new PeerClass(peerId, { debug: 1 });
      this.peer = peer;

      const timeout = setTimeout(() => {
        reject(new Error('เชื่อมต่อเซิร์ฟเวอร์ห้องไม่ทันเวลา กรุณาลองใหม่'));
      }, 12000);

      peer.on('open', () => {
        clearTimeout(timeout);
        this.emit('status', { state: 'waiting', roomCode: code });
        resolve(code);
      });

      peer.on('connection', (conn) => {
        if (this.conn && this.conn.open) {
          conn.close();
          return;
        }
        this._attachConnection(conn);
      });

      peer.on('error', (err) => {
        clearTimeout(timeout);
        this.emit('error', err);
        if (!this.connected) reject(err);
      });
    });
  }

  joinRoom(rawCode) {
    this.disconnect();
    const PeerClass = window.Peer;
    if (!PeerClass) {
      return Promise.reject(new Error('PeerJS ยังโหลดไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต'));
    }

    let code = rawCode.trim().toUpperCase().replace('#', '');
    if (!code.startsWith('SNK-') && code.length === 4) {
      code = `SNK-${code}`;
    }

    this.roomCode = code;
    this.role = 'guest';

    return new Promise((resolve, reject) => {
      const peer = new PeerClass(undefined, { debug: 1 });
      this.peer = peer;

      const timeout = setTimeout(() => {
        reject(new Error(`ไม่พบห้อง ${code} หรือเชื่อมต่อไม่ได้`));
      }, 14000);

      peer.on('open', () => {
        const hostId = `${PEER_PREFIX}${code}`;
        const conn = peer.connect(hostId, { reliable: true });
        this._attachConnection(conn, () => {
          clearTimeout(timeout);
          resolve(code);
        });
        conn.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });

      peer.on('error', (err) => {
        clearTimeout(timeout);
        this.emit('error', err);
        reject(err);
      });
    });
  }

  _attachConnection(conn, onOpenCb = null) {
    this.conn = conn;

    conn.on('open', () => {
      this.connected = true;
      this.emit('connected', { role: this.role, roomCode: this.roomCode });
      this.emit('status', { state: 'connected', roomCode: this.roomCode });
      if (onOpenCb) onOpenCb();
    });

    conn.on('data', (msg) => {
      if (msg && msg.type) {
        this.emit('message', msg);
        this.emit(msg.type, msg.payload);
      }
    });

    conn.on('close', () => {
      this.connected = false;
      this.emit('disconnected', { roomCode: this.roomCode });
      this.emit('status', { state: 'disconnected', roomCode: this.roomCode });
    });
  }

  send(type, payload = {}) {
    if (!this.conn || !this.conn.open) return false;
    this.conn.send({ type, payload, ts: Date.now() });
    return true;
  }
}
