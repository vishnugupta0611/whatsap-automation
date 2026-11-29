# Doctor outreach dashboard

Research public doctor and clinic listings by city, review phone numbers, connect WhatsApp by QR, and send a short introductory message to selected contacts who have agreed to receive it.

## Run locally

1. Install Node.js 20 or newer and run `npm install` in this folder.
2. Copy `.env.example` to `.env` and set a strong `APP_PASSWORD`.
3. Open `http://localhost:3000`, enter the password, and scan the QR with WhatsApp → Linked Devices.
4. Search a city such as Kanpur. Verify each listing and number, mark permission only when you have it, select contacts, then send.

OpenStreetMap often has no phone number for a listing. The app shows the listing source, lets you add a number, and supports manual contacts. Numbers without a country code are treated as Indian numbers. Data is saved in `data/leads.json`.

## Render

Create a **Web Service** from this folder. Use Node 20 or newer, build command `npm install`, start command `npm start`, and set `APP_PASSWORD` in the Render environment. The app listens on `PORT` automatically. The Baileys client connects without Chromium. Free instances sleep and have ephemeral storage; after a restart you may lose the WhatsApp login, saved leads, and locally synced messages. A persistent disk with `DATA_DIR` set to its mount path is needed for reliable retention. Keep the dashboard password private.

Baileys uses WhatsApp's unofficial web protocol and can break when WhatsApp changes it. After switching from whatsapp-web.js you must scan a new QR code. The inbox displays messages received or synced to this device; older history is not guaranteed. Media is currently shown as an attachment label. Send only to contacts who have agreed to receive messages; the dashboard records permission and honors STOP replies. This app sends only when you press **Send to selected**.
