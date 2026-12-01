const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const pino = require('pino');

class WhatsApp extends EventEmitter {
  constructor(dataDir) {
    super(); this.dataDir = dataDir; this.socket = null; this.chats = new Map(); this.messages = new Map();
    this.retryTimer = null; this.attempts = 0; this.connecting = false; this.ready = false;
    this.storeFile = path.join(dataDir, 'chats.json');
    try { const stored = JSON.parse(fs.readFileSync(this.storeFile, 'utf8')); for (const c of stored.chats || []) this.chats.set(c.id, c); for (const [id, messages] of Object.entries(stored.messages || {})) this.messages.set(id, messages); } catch (error) { if (error.code !== 'ENOENT') console.error('Could not load chat history:', error.message); }
  }
  save() { try { fs.writeFileSync(this.storeFile, JSON.stringify({ chats: [...this.chats.values()], messages: Object.fromEntries(this.messages) })); } catch (error) { console.error('Could not save chat history:', error.message); } }
  updateChat(chat) { if (!chat.id || chat.id === 'status@broadcast') return; const current = this.chats.get(chat.id) || { id: chat.id, name: chat.id, unread: 0, timestamp: 0, last: '' }; this.chats.set(chat.id, { ...current, ...Object.fromEntries(Object.entries(chat).filter(([, value]) => value !== undefined && value !== null)) }); }
  addMessage(message) {
    const id = message.key?.remoteJid; const messageId = message.key?.id;
    if (!id || !messageId || id === 'status@broadcast' || !message.message) return;
    let content = message.message; while (content?.ephemeralMessage?.message || content?.viewOnceMessage?.message || content?.viewOnceMessageV2?.message) content = content.ephemeralMessage?.message || content.viewOnceMessage?.message || content.viewOnceMessageV2?.message;
    const type = Object.keys(content || {}).find(k => k !== 'messageContextInfo') || 'unknown';
    const body = content?.conversation || content?.extendedTextMessage?.text || content?.imageMessage?.caption || content?.videoMessage?.caption || content?.documentMessage?.caption || '';
    const entry = { id: messageId, body, fromMe: !!message.key.fromMe, timestamp: Number(message.messageTimestamp || 0), type, hasMedia: /imageMessage|videoMessage|audioMessage|documentMessage|stickerMessage/.test(type) };
    const list = this.messages.get(id) || []; if (list.some(item => item.id === messageId)) return;
    list.push(entry); list.sort((a,b) => a.timestamp - b.timestamp); if (list.length > 1000) list.splice(0, list.length - 1000); this.messages.set(id, list);
    const old = this.chats.get(id); this.updateChat({ id, name: old?.name && old.name !== id ? old.name : (message.pushName || id), ...(entry.timestamp >= (old?.timestamp || 0) ? { last: body || `[${type}]`, timestamp: entry.timestamp } : {}) });
    if (!entry.fromMe) this.emit('message', { fromMe: false, from: id, body });
  }
  async initialize() {
    if (this.connecting || this.socket) return;
    this.connecting = true;
    try {
    const baileys = await import('baileys'); this.baileys = baileys;
    const { state, saveCreds } = await baileys.useMultiFileAuthState(path.join(this.dataDir, 'baileys_auth'));
    const override = process.env.WA_WEB_VERSION;
    let version;
    if (override) {
      if (!/^\d+,\d+,\d+$/.test(override)) throw new Error('WA_WEB_VERSION must contain three comma-separated integers');
      version = override.split(',').map(Number);
    } else {
      const fetchVersion = baileys.fetchLatestWaWebVersion || baileys.fetchLatestBaileysVersion;
      if (fetchVersion) {
        let timer;
        try {
          const result = await Promise.race([fetchVersion(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Version lookup timed out')), 10000); })]);
          if (result.isLatest && Array.isArray(result.version) && result.version.length === 3 && result.version.every(Number.isSafeInteger)) version = result.version;
        } catch (error) { console.warn('WA version lookup failed:', error.message); }
        finally { clearTimeout(timer); }
      }
    }
    console.info('WhatsApp protocol version:', version ? version.join('.') : 'bundled default', 'source:', override ? 'environment' : version ? 'lookup' : 'default');
    const sock = baileys.default({ ...(version ? { version } : {}), auth: state, logger: pino({ level: process.env.WA_LOG_LEVEL || 'warn' }), browser: baileys.Browsers.ubuntu('Chrome'), syncFullHistory: true, markOnlineOnConnect: false }); this.socket = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', update => {
      if (this.socket !== sock) return;
      if (update.qr) { this.attempts = 0; this.emit('qr', update.qr); }
      if (update.connection === 'open') { this.ready = true; this.attempts = 0; this.emit('ready'); }
      if (update.connection === 'close') {
        this.ready = false; this.socket = null;
        const error = update.lastDisconnect?.error;
        const code = error?.output?.statusCode ?? error?.statusCode;
        const reason = baileys.DisconnectReason;
        console.warn('WhatsApp disconnected:', code, error?.message);
        if ([reason.loggedOut, reason.badSession, reason.connectionReplaced, reason.forbidden, reason.multideviceMismatch].filter(v => v !== undefined).includes(code)) {
          this.emit('auth_failure', 'WhatsApp connection stopped (' + code + '). Check linked devices and authentication state before restarting.');
          return;
        }
        if (code === 405) {
          this.emit('auth_failure', 'WhatsApp rejected the connection (405). Check protocol version in logs and update Baileys if necessary.');
          return;
        }
        this.scheduleReconnect(code);
      }
    });
    sock.ev.on('messaging-history.set', ({ chats, contacts, messages }) => { for (const c of chats || []) this.updateChat({ id: c.id, name: c.name, unread: c.unreadCount, timestamp: Number(c.conversationTimestamp || 0) }); for (const c of contacts || []) if (c.id && (c.name || c.notify)) this.updateChat({ id: c.id, name: c.name || c.notify }); for (const m of messages || []) this.addMessage(m); this.save(); this.emit('message_create'); });
    sock.ev.on('contacts.upsert', contacts => { for (const c of contacts) if (c.id && (c.name || c.notify)) this.updateChat({ id: c.id, name: c.name || c.notify }); this.save(); });
    sock.ev.on('chats.upsert', chats => { for (const c of chats) this.updateChat({ id: c.id, name: c.name, unread: c.unreadCount, timestamp: Number(c.conversationTimestamp || 0) }); this.save(); this.emit('message_create'); });
    sock.ev.on('messages.upsert', ({ messages }) => { for (const m of messages) this.addMessage(m); this.save(); this.emit('message_create'); });
    } catch (error) {
      this.socket = null; this.ready = false;
      console.error('WhatsApp initialization failed:', error.message);
      this.scheduleReconnect('initialization');
    } finally { this.connecting = false; }
  }
  scheduleReconnect(code) {
    if (this.retryTimer) return;
    if (++this.attempts > 8) {
      this.emit('auth_failure', 'Reconnect limit reached (' + (code ?? 'unknown') + '). Inspect server logs and restart.');
      return;
    }
    const delay = Math.min(60000, 3000 * 2 ** (this.attempts - 1));
    this.emit('disconnected', 'Reconnecting (' + (code ?? 'unknown') + ') in ' + delay / 1000 + 's; attempt ' + this.attempts);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.initialize().catch(error => this.emit('auth_failure', error.message)); }, delay);
  }
  async getChats() { return [...this.chats.values()].map(c => ({ id: { _serialized: c.id }, name: c.name, unreadCount: c.unread, timestamp: c.timestamp, lastMessage: { body: c.last } })); }
  async getChatById(id) { if (!this.chats.has(id)) throw new Error('Chat not found'); return { fetchMessages: async ({ limit }) => (this.messages.get(id) || []).slice(-limit).map(m => ({ ...m, id: { _serialized: m.id } })) }; }
  async getNumberId(phone) { if (!this.ready || !this.socket) throw new Error('WhatsApp is not connected'); const [result] = await this.socket.onWhatsApp(phone); return result?.exists ? { _serialized: result.jid } : null; }
  async sendMessage(id, text) { if (!this.ready || !this.socket) throw new Error('WhatsApp is not connected'); const message = await this.socket.sendMessage(id, { text }); if (message) { this.addMessage(message); this.save(); this.emit('message_create'); } }
}
module.exports = WhatsApp;
