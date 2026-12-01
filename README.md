# DailyEarly: WhatsApp Year Progress Status Bot

DailyEarly generates a year-progress image and publishes it as a WhatsApp status reliably every midnight.

## Architecture

DailyEarly uses a decoupled architecture designed for near-zero failure rates and minimal device active time:

1. **Lightweight Always-On Scheduler (`src/scheduler.js`)**
   - Keeps no open WhatsApp socket, consuming negligible CPU and memory.
   - Evaluates clock and state every 30s in Asia/Jakarta (WIB, UTC+7).
   - Computes daily target time (midnight + 0–60 min anti-detection jitter) and fixes it in `state/state.json`.
   - Restarts do not trigger duplicate posts or reshuffle jitter.

2. **Short-Lived Status Post Job (`src/post-job.js`)**
   - Spawns only when it is time to post.
   - Device connects with `markOnlineOnConnect: false` and presence set to `unavailable`.
   - Your linked device is **active only for ~3–5 minutes per day** (instead of 24/7).
   - Pulls a fresh daily snapshot of your WhatsApp address book so newly added/deleted contacts are automatically reflected in your status audience.
   - Listens for a verified WhatsApp server ACK. Success is only marked when the server confirms delivery.
   - Reuses an idempotent `messageId` and cached image across retries if retrying on the same day.
   - Lingers for 3 minutes after posting to answer decryption retry requests from recipient devices, backed by a persistent message store.
   - Follow-up session: briefly connects for ~2 minutes at +45 minutes after posting to answer late recipient retry requests.
   - Retries failed attempts with backoff (1m, 2m, 5m, 10m) throughout the day until 23:59 WIB.

## Setup

Requires Node.js >= 18 and dependencies in `package.json`.

```bash
npm install
npm test
npm start
```

If setting up for the first time or re-pairing after a logout:

```bash
npm run login
```

Scan the terminal QR code. Credentials are saved in `.baileys_auth` and backed up to `.baileys_auth.bak`.

## Pterodactyl / 24/7 Server Deployment

1. Set the server startup command to `npm start` (or `node src/scheduler.js`).
2. Server/panel timezone does not matter; scheduling is hardcoded to `Asia/Jakarta` (WIB, UTC+7).
3. Daily activity logs are stored in `logs/YYYY-MM-DD.log`.

## Commands

- `npm start`: starts the 24/7 scheduler.
- `npm run post:now`: immediately forces image generation and status posting.
- `npm run login`: opens an interactive session to scan QR code and pair.
- `npm run generate`: generates `final_status.jpg` without posting.
- `npm test`: executes the automated test suite.

## Project Structure

- `src/scheduler.js`: lightweight scheduler and process supervisor.
- `src/post-job.js`: short-lived child process executing the post workflow.
- `src/generate.js`: canvas and sharp image generator.
- `src/lib/`:
  - `config.js`: paths, durations, and timeouts.
  - `time.js`: timezone-independent WIB time calculations.
  - `state.js`: atomic state persistence and PID lock management.
  - `auth-state.js`: atomic, crash-proof multi-file auth with backup and restore.
  - `message-store.js`: persistent 48h message store to serve decryption retry receipts.
  - `audience.js`: live WhatsApp address book synchronization with cached fallback.
  - `whatsapp.js`: connection management, readiness gate, and server ACK verification.
  - `post-status.js`: status broadcasting and delivery receipt tracker.
- `state/`: persisted state (`state.json`, `audience.json`, `sent-messages.json`).
- `logs/`: daily operational logs.
- `assets/`: fonts, overlays, textures, and fallback background image.
