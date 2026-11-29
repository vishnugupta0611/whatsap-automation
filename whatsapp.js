const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const pino = require('pino');

class WhatsApp extends EventEmitter {
  constructor(dataDir) {
    super(); this.dataDir = dataDir; this.socket = null; this.chats = new Map(); this.messages = new Map();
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
    const baileys = await import('baileys'); this.baileys = baileys;
    const { state, saveCreds } = await baileys.useMultiFileAuthState(path.join(this.dataDir, 'baileys_auth'));
    const sock = baileys.default({ auth: state, logger: pino({ level: 'silent' }), browser: baileys.Browsers.ubuntu('Chrome'), syncFullHistory: true, markOnlineOnConnect: false }); this.socket = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', update => {
      if (update.qr) this.emit('qr', update.qr);
      if (update.connection === 'open') this.emit('ready');
      if (update.connection === 'close') { const code = update.lastDisconnect?.error?.output?.statusCode; if (code === baileys.DisconnectReason.loggedOut) this.emit('auth_failure', 'WhatsApp logged out. A new QR login is required.'); else { this.emit('disconnected', 'Reconnecting'); setTimeout(() => this.initialize().catch(error => this.emit('auth_failure', error.message)), 3000); } }
    });
    sock.ev.on('messaging-history.set', ({ chats, contacts, messages }) => { for (const c of chats || []) this.updateChat({ id: c.id, name: c.name, unread: c.unreadCount, timestamp: Number(c.conversationTimestamp || 0) }); for (const c of contacts || []) if (c.id && (c.name || c.notify)) this.updateChat({ id: c.id, name: c.name || c.notify }); for (const m of messages || []) this.addMessage(m); this.save(); this.emit('message_create'); });
    sock.ev.on('contacts.upsert', contacts => { for (const c of contacts) if (c.id && (c.name || c.notify)) this.updateChat({ id: c.id, name: c.name || c.notify }); this.save(); });
    sock.ev.on('chats.upsert', chats => { for (const c of chats) this.updateChat({ id: c.id, name: c.name, unread: c.unreadCount, timestamp: Number(c.conversationTimestamp || 0) }); this.save(); this.emit('message_create'); });
    sock.ev.on('messages.upsert', ({ messages }) => { for (const m of messages) this.addMessage(m); this.save(); this.emit('message_create'); });
  }
  async getChats() { return [...this.chats.values()].map(c => ({ id: { _serialized: c.id }, name: c.name, unreadCount: c.unread, timestamp: c.timestamp, lastMessage: { body: c.last } })); }
  async getChatById(id) { if (!this.chats.has(id)) throw new Error('Chat not found'); return { fetchMessages: async ({ limit }) => (this.messages.get(id) || []).slice(-limit).map(m => ({ ...m, id: { _serialized: m.id } })) }; }
  async getNumberId(phone) { const [result] = await this.socket.onWhatsApp(phone); return result?.exists ? { _serialized: result.jid } : null; }
  async sendMessage(id, text) { if (!this.socket) throw new Error('WhatsApp is not connected'); const message = await this.socket.sendMessage(id, { text }); if (message) { this.addMessage(message); this.save(); this.emit('message_create'); } }
}
module.exports = WhatsApp;
