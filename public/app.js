const $ = id => document.getElementById(id);
let password = sessionStorage.getItem('outreachPassword') || '';
let leads = [];
let selected = new Set();
$('password').value = password;
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'error' : ''; }
async function api(url, options = {}) {
  const response = await fetch(`/api${url}`, { ...options, headers: { 'content-type': 'application/json', 'x-app-password': password, ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function cell(text, className = '') { const td = document.createElement('td'); td.textContent = text; td.className = className; return td; }
function draw() {
  $('leadCount').textContent = `${leads.length} leads`;
  $('selectedCount').textContent = `${selected.size} contacts selected`;
  const body = $('leadRows'); body.replaceChildren();
  if (!leads.length) { const tr = document.createElement('tr'); const td = cell('No contacts yet. Search a city or add one.', 'empty'); td.colSpan = 7; tr.append(td); body.append(tr); return; }
  for (const lead of leads) {
    const tr = document.createElement('tr');
    const select = document.createElement('input'); select.type = 'checkbox'; select.checked = selected.has(lead.id); select.disabled = !lead.phone || !lead.consent || lead.status === 'opted_out'; select.onchange = () => { select.checked ? selected.add(lead.id) : selected.delete(lead.id); $('selectedCount').textContent = `${selected.size} contacts selected`; };
    const selectCell = document.createElement('td'); selectCell.append(select); tr.append(selectCell);
    tr.append(cell(lead.name, 'name'), cell(lead.city || lead.address || '—'));
    const phoneCell = document.createElement('td'); const phone = document.createElement('input'); phone.type = 'tel'; phone.value = lead.phone || ''; phone.placeholder = 'Add number'; phone.onchange = () => update(lead.id, { phone: phone.value }); phoneCell.append(phone); tr.append(phoneCell);
    const consentCell = document.createElement('td'); const consent = document.createElement('input'); consent.type = 'checkbox'; consent.checked = lead.consent; consent.onchange = () => update(lead.id, { consent: consent.checked }); consentCell.append(consent); tr.append(consentCell);
    const status = cell(lead.status); status.className = `badge ${lead.status}`; tr.append(status);
    const sourceCell = document.createElement('td'); if (lead.source.startsWith('https://')) { const link = document.createElement('a'); link.href = lead.source; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'OpenStreetMap'; link.className = 'source'; sourceCell.append(link); } else sourceCell.textContent = 'Manual'; tr.append(sourceCell);
    body.append(tr);
  }
}
async function update(id, values) { try { const lead = await api(`/leads/${id}`, { method: 'PATCH', body: JSON.stringify(values) }); leads = leads.map(item => item.id === id ? lead : item); if (!lead.consent || !lead.phone) selected.delete(id); draw(); } catch (error) { notice(error.message, true); draw(); } }
async function refresh() { if (!password) return; try { const [status, items] = await Promise.all([api('/status'), api('/leads')]); leads = items; $('statusText').textContent = status.whatsapp.state.replaceAll('_', ' '); $('statusDot').classList.toggle('ready', status.whatsapp.state === 'ready'); const wrap = $('qrWrap'); wrap.replaceChildren(); wrap.classList.toggle('connected', status.whatsapp.state === 'ready'); if (status.whatsapp.qr) { const img = document.createElement('img'); img.src = status.whatsapp.qr; img.alt = 'WhatsApp login QR'; wrap.append(img); } else wrap.textContent = status.whatsapp.state === 'ready' ? 'WhatsApp connected' : (status.whatsapp.error || 'Waiting for QR…'); draw(); } catch (error) { notice(error.message, true); } }
$('savePassword').onclick = () => { password = $('password').value; sessionStorage.setItem('outreachPassword', password); notice('Dashboard unlocked.'); refresh(); connectEvents(); };
$('researchForm').onsubmit = async event => { event.preventDefault(); $('researchResult').textContent = 'Searching public doctor and clinic listings…'; try { const result = await api('/research', { method: 'POST', body: JSON.stringify({ city: $('city').value }) }); leads = result.leads; draw(); $('researchResult').textContent = `Found ${result.found} listings near ${result.city}; ${result.withPhone} include a public phone number.`; } catch (error) { $('researchResult').textContent = error.message; notice(error.message, true); } };
$('addForm').onsubmit = async event => { event.preventDefault(); try { const lead = await api('/leads', { method: 'POST', body: JSON.stringify({ name: $('newName').value, phone: $('newPhone').value, city: $('city').value }) }); leads.unshift(lead); $('newName').value = ''; $('newPhone').value = ''; draw(); notice('Contact added.'); } catch (error) { notice(error.message, true); } };
$('send').onclick = async () => { if (!selected.size) return notice('Select contacts with confirmed permission first.', true); const ids = [...selected]; if (!confirm(`Send this message to ${ids.length} selected contact(s)?`)) return; $('send').disabled = true; try { const result = await api('/send', { method: 'POST', body: JSON.stringify({ ids, message: $('message').value }) }); const sent = result.results.filter(item => item.status === 'sent').length; notice(`${sent} sent, ${result.results.length - sent} failed.`); selected.clear(); await refresh(); } catch (error) { notice(error.message, true); } finally { $('send').disabled = false; } };
refresh(); setInterval(refresh, 12000);
let activeChat = null;
let activeView = 'overview';
function showView(view) {
  activeView = view;
  const pages = { overview: ['Overview', 'Everything you need to manage your outreach, in one place.'], inbox: ['Inbox', 'Keep up with your WhatsApp conversations.'], research: ['Research', 'Discover potential contacts in a city.'], leads: ['Contacts', 'Review and manage your contact list.'], compose: ['Campaigns', 'Create a message and reach your selected contacts.'], connect: ['Settings', 'Manage your WhatsApp connection and workspace access.'] };
  $('pageTitle').textContent = pages[view][0]; $('pageDescription').textContent = pages[view][1]; $('breadcrumb').textContent = pages[view][0].toUpperCase();
  document.querySelectorAll('.nav').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  $('inboxPanel').hidden = view !== 'inbox';
  document.querySelector('.grid').style.display = ['overview', 'connect', 'research'].includes(view) ? '' : 'none';
  document.querySelector('.connect').style.display = ['overview', 'connect'].includes(view) ? '' : 'none';
  document.querySelector('.research').style.display = ['overview', 'research'].includes(view) ? '' : 'none';
  document.querySelector('.leads').style.display = ['overview', 'leads'].includes(view) ? '' : 'none';
  document.querySelector('.compose').style.display = ['overview', 'compose'].includes(view) ? '' : 'none';
  if (view === 'inbox') loadChats();
}
document.querySelectorAll('.nav').forEach(button => button.onclick = () => showView(button.dataset.view));
async function loadChats() {
  try { const chats = await api('/chats'); const list = $('chatList'); list.replaceChildren(); if (!chats.length) list.textContent = 'No conversations found.'; for (const chat of chats) { const button = document.createElement('button'); button.className = 'chatItem'; const name = document.createElement('strong'); name.textContent = chat.name || chat.id; const preview = document.createElement('span'); preview.textContent = `${chat.unread ? `(${chat.unread}) ` : ''}${chat.last || 'Open conversation'}`; button.append(name, preview); button.onclick = () => { activeChat = chat.id; $('chatTitle').textContent = chat.name || chat.id; loadMessages(); }; list.append(button); } } catch (error) { $('chatList').textContent = error.message; }
}
async function loadMessages() {
  if (!activeChat) return;
  try { const messages = await api(`/chats/${encodeURIComponent(activeChat)}/messages`); const container = $('messages'); container.replaceChildren(); for (const message of messages) { const bubble = document.createElement('div'); bubble.className = `bubble ${message.fromMe ? 'mine' : ''}`; bubble.textContent = message.body || (message.hasMedia ? `[${message.type} attachment]` : `[${message.type}]`); container.append(bubble); } container.scrollTop = container.scrollHeight; } catch (error) { notice(error.message, true); }
}
$('refreshChats').onclick = loadChats;
$('replyForm').onsubmit = async event => { event.preventDefault(); if (!activeChat || !$('reply').value.trim()) return; try { await api(`/chats/${encodeURIComponent(activeChat)}/messages`, { method: 'POST', body: JSON.stringify({ message: $('reply').value }) }); $('reply').value = ''; await loadMessages(); } catch (error) { notice(error.message, true); } };
setInterval(() => { if (activeView === 'inbox' && activeChat) loadMessages(); }, 15000);
let eventController;
async function connectEvents() {
  eventController?.abort();
  if (!password) return;
  const controller = new AbortController(); eventController = controller;
  try {
    const response = await fetch('/api/events', { headers: { 'x-app-password': password }, signal: controller.signal });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    while (true) { const { value, done } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true }); const frames = buffer.split('\n\n'); buffer = frames.pop(); if (frames.some(frame => frame.includes('data: update')) && activeView === 'inbox') { loadChats(); if (activeChat) loadMessages(); } }
  } catch (error) { if (error.name === 'AbortError') return; }
  if (!controller.signal.aborted) setTimeout(connectEvents, 3000);
}
connectEvents();
$('aiDraft').onclick = async () => { const button = $('aiDraft'); button.disabled = true; button.textContent = 'Generating…'; try { const result = await api('/ai/draft', { method: 'POST', body: JSON.stringify({ instruction: $('aiInstruction').value }) }); $('message').value = result.text; notice('Draft generated. Review it before sending.'); } catch (error) { notice(error.message, true); } finally { button.disabled = false; button.textContent = '✦ Generate draft'; } };
