require('dotenv').config();
const express = require('express');
const QRCode = require('qrcode');
const WhatsApp = require('./whatsapp');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const port = Number(process.env.PORT || 3000);
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
fs.mkdirSync(dataDir, { recursive: true });
const dbFile = path.join(dataDir, 'leads.json');
let leads = fs.existsSync(dbFile) ? JSON.parse(fs.readFileSync(dbFile, 'utf8')) : [];
let whatsapp = { state: 'starting', qr: null, error: null };
let sending = false;
const subscribers = new Set();
function publishUpdate() { for (const response of subscribers) response.write('data: update\n\n'); }
const save = () => fs.writeFileSync(dbFile, JSON.stringify(leads, null, 2));
const digits = value => String(value || '').replace(/\D/g, '');
const normalizePhone = value => {
  const n = digits(value);
  if (n.length === 10) return `91${n}`;
  if (n.length >= 11 && n.length <= 15) return n;
  return '';
};
const clean = value => String(value || '').trim().slice(0, 300);
const defaultMessage = 'Hi, we provide software solutions for doctors and clinics. If you are comfortable, could we schedule a short meeting to understand your challenges and see whether we can help? If you prefer no further messages, please reply STOP.';
const client = new WhatsApp(dataDir);
client.on('qr', async qr => { whatsapp = { state: 'scan_qr', qr: await QRCode.toDataURL(qr), error: null }; });
client.on('authenticated', () => { whatsapp = { state: 'authenticating', qr: null, error: null }; });
client.on('ready', () => { whatsapp = { state: 'ready', qr: null, error: null }; });
client.on('disconnected', reason => { whatsapp = { state: 'disconnected', qr: null, error: String(reason) }; });
client.on('auth_failure', reason => { whatsapp = { state: 'error', qr: null, error: String(reason) }; });
client.on('message_create', publishUpdate);
client.on('message', message => {
  if (message.fromMe || !/^stop\b/i.test(message.body.trim())) return;
  const phone = digits(message.from.split('@')[0]);
  const lead = leads.find(item => item.phone === phone);
  if (lead) { lead.status = 'opted_out'; lead.updatedAt = new Date().toISOString(); save(); }
});
client.initialize().catch(error => { whatsapp = { state: 'error', qr: null, error: error.message }; });

app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', (req, res, next) => {
  const password = process.env.APP_PASSWORD;
  if (!password || req.get('x-app-password') !== password) return res.status(401).json({ error: 'Set APP_PASSWORD and enter it in the dashboard.' });
  next();
});
app.get('/api/status', (req, res) => res.json({ whatsapp, count: leads.length, sending }));
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write(': connected\n\n'); subscribers.add(res);
  const timer = setInterval(() => res.write(': heartbeat\n\n'), 25000);
  req.on('close', () => { clearInterval(timer); subscribers.delete(res); });
});
app.get('/api/leads', (req, res) => res.json(leads));
app.post('/api/ai/draft', async (req, res) => {
  const key = process.env.VELONA_API_KEY;
  if (!key || key.startsWith('dk_')) return res.status(400).json({ error: 'Set a Velona inference API key in VELONA_API_KEY. Developer tools keys cannot run AI models.' });
  const instruction = String(req.body.instruction || '').trim().slice(0, 3000);
  if (!instruction) return res.status(400).json({ error: 'Describe the message you want to draft.' });
  try {
    const response = await fetch('https://velona.in/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.VELONA_MODEL || 'openai/gpt-4o-mini', messages: [{ role: 'system', content: 'Write a concise, natural WhatsApp message based on the user request. Return only the draft.' }, { role: 'user', content: instruction }] }), signal: AbortSignal.timeout(45000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || 'AI provider request failed.');
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error('AI provider returned no draft.');
    res.json({ text });
  } catch (error) { res.status(502).json({ error: error.message }); }
});
app.get('/api/chats', async (req, res) => {
  if (whatsapp.state !== 'ready') return res.status(409).json({ error: 'Connect WhatsApp to view conversations.' });
  try { const chats = await client.getChats(); res.json(chats.sort((a,b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 100).map(c => ({ id: c.id._serialized, name: c.name, unread: c.unreadCount, last: c.lastMessage?.body || '', timestamp: c.timestamp }))); } catch (error) { res.status(500).json({ error: error.message }); }
});
app.get('/api/chats/:id/messages', async (req, res) => {
  if (whatsapp.state !== 'ready') return res.status(409).json({ error: 'Connect WhatsApp to view conversations.' });
  try { const chat = await client.getChatById(req.params.id); const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 1000); const messages = await chat.fetchMessages({ limit }); res.json(messages.map(m => ({ id: m.id._serialized, body: m.body, fromMe: m.fromMe, timestamp: m.timestamp, type: m.type, hasMedia: m.hasMedia }))); } catch (error) { res.status(500).json({ error: error.message }); }
});
app.post('/api/chats/:id/messages', async (req, res) => {
  if (whatsapp.state !== 'ready') return res.status(409).json({ error: 'Connect WhatsApp before sending messages.' });
  const body = String(req.body.message || '').trim().slice(0, 4000);
  if (!body) return res.status(400).json({ error: 'Write a message.' });
  try { await client.sendMessage(req.params.id, body); res.json({ success: true }); } catch (error) { res.status(500).json({ error: error.message }); }
});

app.post('/api/research', async (req, res) => {
  const city = clean(req.body.city);
  if (!/^[\p{L}\p{M}\s.'-]{2,80}$/u.test(city)) return res.status(400).json({ error: 'Enter a city name.' });
  try {
    const geoResponse = await fetch(`https://nominatim.openstreetmap.org/search?city=${encodeURIComponent(city)}&format=json&limit=1`, { headers: { 'User-Agent': 'DoctorOutreach/1.0 (research dashboard)' }, signal: AbortSignal.timeout(15000) });
    if (!geoResponse.ok) throw new Error('City search is unavailable.');
    const places = await geoResponse.json();
    if (!places.length) return res.status(404).json({ error: 'City not found.' });
    const { lat, lon, display_name } = places[0];
    const query = `[out:json][timeout:30];(nwr["amenity"="doctors"](around:12000,${lat},${lon});nwr["healthcare"="doctor"](around:12000,${lat},${lon});nwr["amenity"="clinic"](around:12000,${lat},${lon}););out center 120;`;
    let data;
    for (const endpoint of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
      try { const result = await fetch(endpoint, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(5000) }); if (result.ok) { data = await result.json(); break; } } catch { /* Try the next public mirror. */ }
    }
    if (!data) {
      const fallback = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(`[clinic] ${city}`)}&format=jsonv2&extratags=1&addressdetails=1&limit=40`, { headers: { 'User-Agent': 'DoctorOutreach/1.0 (research dashboard)' }, signal: AbortSignal.timeout(15000) });
      if (!fallback.ok) throw new Error('Doctor search is temporarily unavailable. Please retry later.');
      const matches = await fallback.json();
      data = { elements: matches.filter(item => item.osm_type && item.osm_id).map(item => ({ type: item.osm_type, id: item.osm_id, tags: { ...item.extratags, name: item.name || item.display_name?.split(',')[0], 'addr:street': item.address?.road, 'addr:city': item.address?.city || item.address?.town } })) };
    }
    const found = [];
    for (const entry of data.elements || []) {
      const tags = entry.tags || {};
      const name = clean(tags.name || tags['name:en']);
      if (!name) continue;
      const phone = normalizePhone(tags['contact:phone'] || tags.phone || tags['contact:mobile'] || tags.mobile);
      const source = `https://www.openstreetmap.org/${entry.type}/${entry.id}`;
      const id = crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);
      const lead = { id, name, city, address: clean([tags['addr:street'], tags['addr:city']].filter(Boolean).join(', ')), phone, source, status: 'new', consent: false, updatedAt: new Date().toISOString() };
      found.push(lead);
      if (!leads.some(item => item.id === id)) leads.push(lead);
    }
    save();
    res.json({ city: display_name, found: found.length, withPhone: found.filter(item => item.phone).length, leads });
  } catch (error) { res.status(502).json({ error: error.message }); }
});

app.post('/api/leads', (req, res) => {
  const name = clean(req.body.name);
  const phone = normalizePhone(req.body.phone);
  if (!name || !phone) return res.status(400).json({ error: 'Name and valid phone are required.' });
  if (leads.some(item => item.phone === phone)) return res.status(409).json({ error: 'Phone already exists.' });
  const lead = { id: crypto.randomUUID(), name, city: clean(req.body.city), address: '', phone, source: 'manual', status: 'new', consent: false, updatedAt: new Date().toISOString() };
  leads.unshift(lead); save(); res.json(lead);
});
app.patch('/api/leads/:id', (req, res) => {
  const lead = leads.find(item => item.id === req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found.' });
  if (req.body.phone !== undefined) {
    const phone = normalizePhone(req.body.phone);
    if (!phone) return res.status(400).json({ error: 'Valid phone required.' });
    lead.phone = phone;
  }
  if (req.body.consent !== undefined) lead.consent = req.body.consent === true;
  if (req.body.status === 'opted_out') lead.status = 'opted_out';
  lead.updatedAt = new Date().toISOString(); save(); res.json(lead);
});
// Single-recipient send for MCP clients. Never bypass permission or STOP status.
app.post('/api/send-to-number', async (req, res) => {
  if (sending) return res.status(409).json({ error: 'Another send is in progress.' });
  if (whatsapp.state !== 'ready') return res.status(409).json({ error: 'Connect WhatsApp before sending messages.' });
  const phone = normalizePhone(req.body.phone);
  const message = typeof req.body.message === 'string' ? req.body.message.trim() : '';
  if (!phone) return res.status(400).json({ error: 'Provide a valid phone number.' });
  if (!message || message.length > 300) return res.status(400).json({ error: 'Message must be between 1 and 300 characters.' });
  const lead = leads.find(item => item.phone === phone);
  if (!lead) return res.status(403).json({ error: 'Recipient is not in the permission-verified leads list. Add the contact and record their opt-in first.' });
  if (!lead.consent || lead.status === 'opted_out') return res.status(403).json({ error: 'Recipient has not opted in or has opted out. Sending is blocked.' });
  sending = true;
  try {
    const number = await client.getNumberId(phone);
    if (!number) return res.status(404).json({ error: 'Number is not registered on WhatsApp.' });
    await client.sendMessage(number._serialized, message);
    lead.status = 'sent';
    lead.sentAt = new Date().toISOString();
    lead.updatedAt = lead.sentAt;
    save();
    res.json({ success: true, phone, chat_id: number._serialized });
  } catch (error) {
    res.status(502).json({ error: error.message });
  } finally {
    sending = false;
  }
});

app.post('/api/send', async (req, res) => {
  if (sending) return res.status(409).json({ error: 'Another send is in progress.' });
  if (whatsapp.state !== 'ready') return res.status(409).json({ error: 'Scan the QR and wait for WhatsApp to connect.' });
  const ids = Array.isArray(req.body.ids) ? [...new Set(req.body.ids)].slice(0, 20) : [];
  const message = clean(req.body.message || defaultMessage);
  if (!ids.length || !message) return res.status(400).json({ error: 'Select leads and write a message.' });
  const selected = ids.map(id => leads.find(item => item.id === id));
  if (selected.some(item => !item || !item.phone || !item.consent || item.status === 'opted_out')) return res.status(400).json({ error: 'Every selected lead needs a phone and confirmed permission to receive messages.' });
  sending = true;
  const results = [];
  try {
    for (const lead of selected) {
      try {
        const number = await client.getNumberId(lead.phone);
        if (!number) throw new Error('Number is not on WhatsApp');
        await client.sendMessage(number._serialized, message);
        lead.status = 'sent'; lead.sentAt = new Date().toISOString();
        results.push({ id: lead.id, status: 'sent' });
      } catch (error) { lead.status = 'failed'; results.push({ id: lead.id, status: 'failed', error: error.message }); }
      lead.updatedAt = new Date().toISOString(); save();
      if (selected.length > 1) await new Promise(resolve => setTimeout(resolve, 3000));
    }
  } finally { sending = false; }
  res.json({ results });
});
app.listen(port, () => console.log(`Doctor outreach dashboard on port ${port}`));
