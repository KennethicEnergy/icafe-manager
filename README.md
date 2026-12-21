# CafeTime (icafe-manager)

Prepaid time and lock screens for a PC rental shop. Customers pay at the counter, staff load time from a dashboard, and each PC stays locked until a customer with time logs in.

| Folder | What it is | Built with |
| --- | --- | --- |
| `server/` | Accounts, time, sessions, sales, and the API the dashboard and PCs talk to | Node.js 20+, TypeScript, Fastify, SQLite |
| `dashboard/` | Staff dashboard (works on a phone) | React, Vite, Tailwind CSS v4 |
| `client/` | Lock screen and time notch for each gaming PC | C# / WPF on .NET 8 (Windows) |

Full setup and how-to guide (network, diskless, daily use, troubleshooting): [CafeTime guide](https://claude.ai/artifact/7wCgKpYBosbmHaZ3ZFnn11).

## Quick start (server PC, Windows)

1. Install Node.js 20 or newer (LTS) from nodejs.org.
2. Build the dashboard:
   ```
   cd dashboard
   npm install
   npm run build
   ```
3. Set up the server:
   ```
   cd ../server
   npm install
   copy .env.example .env      (then edit .env: CLIENT_KEY, OWNER_PASSWORD)
   npm run build
   npm start
   ```
4. Open `http://localhost:4000/` and log in with the owner account from `.env`.
5. To run it in the background and start with Windows: `powershell -ExecutionPolicy Bypass -File install-service.ps1` (as Administrator).

## Build the Windows client

On any Windows PC with the .NET 8 SDK:

```
dotnet publish client/CafeTime.Client/CafeTime.Client.csproj -c Release -o publish
```

Or push this repo to GitHub: the workflow in `.github/workflows/build-client.yml` builds `CafeTimeClient.exe` and attaches it to the run as a download.

Install on a PC (as Administrator, from the folder with the exe and the scripts):

```
powershell -ExecutionPolicy Bypass -File install.ps1 -ServerUrl ws://192.168.0.10:4000/ws/client -ClientKey "same as CLIENT_KEY" -LockDown
```

To try it on your own PC first, put `config.json` next to the exe with `"testMode": true`. Test mode never restarts the PC, closes apps or hides the taskbar, and **Ctrl+Shift+F12** on the lock screen quits.

## Development

- `server`: `npm run dev` (restarts on changes). `npm run sim-pc -- PC01` pretends to be a gaming PC: type `register juan 1234`, `login juan 1234`, `logout`, `call`.
- `dashboard`: `npm run dev`, open http://localhost:5173 (API calls go to the server on :4000).

## How time is counted

The server is the only clock. While a customer is logged in it takes the elapsed time off their balance every second, but only while their PC is heard from (heartbeat every 5 s). A PC silent for 60 seconds has its session ended; the client also locks itself if it hears nothing for 60 seconds. Time loaded from the dashboard reaches a playing customer's notch at once.

## Client ↔ server messages (WebSocket `/ws/client`, JSON)

| From PC | Meaning |
| --- | --- |
| `hello {pcName, key, version}` | First message; wrong key closes the connection |
| `heartbeat` | Every 5 s |
| `register {username, pin}` / `login {username, pin}` / `logout` / `callStaff` | Customer actions |

| From server | Meaning |
| --- | --- |
| `welcome {pcName, shopName, ratePerHour, session}` | After hello; `session` resumes after a reconnect |
| `loginOk` / `loginError` / `registerOk` / `registerError` | Answers |
| `time {remainingSec}` | Every 5 s during a session, and after a top-up |
| `lock {reason, reboot, message}` | Session ended (logout, time_up, staff, banned) |
| `message {text}` / `command {action}` / `maintenance {on}` / `settings` | From the dashboard |
