# CafeTime (icafe-manager)

Prepaid time and lock screens for a PC rental shop. Customers pay at the counter, staff load time from a dashboard, and each PC stays locked until a customer with time logs in.

| Folder | What it is | Built with |
| --- | --- | --- |
| `server/` | Accounts, time, sessions, sales, and the API the dashboard and PCs talk to | Node.js 22.16+, TypeScript, Fastify, built-in SQLite |
| `dashboard/` | Staff dashboard (works on a phone) | React, Vite, Tailwind CSS v4 |
| `client/` | Lock screen and time notch for each gaming PC | C# / WPF on .NET 8 (Windows) |

Full setup and how-to guide (network, diskless, daily use, troubleshooting): [CafeTime guide](https://claude.ai/artifact/7wCgKpYBosbmHaZ3ZFnn11).

## Features

**On the rental PCs**
- Lock screen with log in and "Create an account" (full name and birth date); no phone or Wi-Fi needed
- "Forgot your PIN?": checked against that name and birth date, then approved by staff
- "Print a file" on the notch: goes to the staff with copies, color and a note
- "Order merienda" on the notch: customers order snacks from a stock list you keep; you get an alert and the total
- Notch with the time left, Log out (keeps unused time) and Call staff; warnings at 5 minutes and 1 minute
- Locks when time runs out or the server is unreachable for 60 seconds, and can restart to wipe the session. If Windows does not restart, it goes back to the log-in screen and tells the staff
- Three themes with your own shop color

**Dashboard** (computer or phone)
- Live PCs: end a session, send a message, restart, shut down, maintenance unlock, call-staff alerts
- Customers: load time by pesos or minutes, name and age, reset PIN, ban, history
- Requests: files to print, merienda orders and new PINs, with an alert; printed files are deleted after an hour
- Per-feature switches: turn account sign-up, forgot-PIN, printing and merienda on or off
- Sales: today, the last 30 days, and who loaded each top-up
- Optional, and always shown to the customer: the website open on each PC, and a live view of one screen
- Cash count at closing, with any shortage
- Super admin and admin accounts, rates and promos

**Server**: one SQLite file, backed up daily (last 14 kept).

## Screenshots

Demo data. The lock screens and notch are from the real client running on Windows.

| Classic | Material | Liquid glass |
| --- | --- | --- |
| ![Classic lock screen](docs/screenshots/lock-classic.jpg) | ![Material lock screen](docs/screenshots/lock-material.jpg) | ![Liquid glass lock screen](docs/screenshots/lock-liquid-glass.jpg) |

| Register on the rental PC | Notch while staff view the screen |
| --- | --- |
| ![Create an account](docs/screenshots/register.jpg) | ![Notch](docs/screenshots/notch.jpg) |

**Dashboard: live PCs** (Liquid glass theme)

![Live PCs](docs/screenshots/pcs.jpg)

| One PC: controls and websites | Live view |
| --- | --- |
| ![PC controls and websites](docs/screenshots/pc-websites.jpg) | ![Live view](docs/screenshots/live-view.jpg) |

| Load time | Customers | Sales | Settings |
| --- | --- | --- | --- |
| ![Load time](docs/screenshots/load-time.jpg) | ![Customers](docs/screenshots/customers.jpg) | ![Sales](docs/screenshots/sales.jpg) | ![Settings](docs/screenshots/settings.jpg) |

## Network topology

![Shop network topology](docs/topology.svg)

| Device | IP address |
| --- | --- |
| Archer AX23 (gateway, DHCP off) | 192.168.0.1 |
| Server (CafeTime + diskless boot) | 192.168.0.10 |
| Counter PC | 192.168.0.20 |
| PC01 to PC10 | 192.168.0.101 to 192.168.0.110 |

The router plugs straight into the switch; the old Main PC no longer sits between them. The diskless software on the server hands out addresses, so the router's DHCP is off.

## Quick start (server PC, Windows)

Download **[CafeTime.zip](https://github.com/KennethicEnergy/icafe-manager/releases/latest/download/CafeTime.zip)** and extract it. It has the server and the `RentalPC` folder. Do not use **Code > Download ZIP** for the rental PCs: that is only the source code.

1. Install the current Node.js LTS (22.16 or newer) from nodejs.org.
2. Give this PC a fixed address (Windows network settings, or reserve it in the router).
3. Double-click `setup.cmd`. It asks for the super admin login, makes a random client key, starts the server with Windows and opens port 4000 to the shop network.
4. Open the dashboard address it prints and log in.

`setup.cmd` also writes `config.json`, next to it and inside `RentalPC`, so that folder is ready to copy to every rental PC. Keep both private: they hold the client key.

**Updating:** copy the new files over the old folder, keep `server/.env` and `server/data`, and run `setup.cmd` again. Update the server before the rental PCs.

## Build the Windows client

On any Windows PC with the .NET 8 SDK:

```
dotnet publish client/CafeTime.Client/CafeTime.Client.csproj -c Release -o publish
```

Or let GitHub do it: open the latest green **Build Windows client** run in the Actions tab and download **CafeTimeClient** under Artifacts.

The build output (or the GitHub Actions download) is one folder: `CafeTimeClient.exe` with its `.dll` files, `config.json`, `install.cmd`, `install.ps1` and `uninstall.ps1`.

## Installing on all 10 PCs

Use the `RentalPC` folder from `CafeTime.zip`, after running `setup.cmd` on the server: its `config.json` already has the right server address and key. (If you built the client yourself, copy that `config.json` into the build folder first.) Each PC shows up under its Windows computer name.

**With diskless boot: install once.** All 10 PCs boot the same Windows image, so you install into the image and every PC gets it.

1. Boot one PC in the diskless software's edit mode (CCBoot calls it super client).
2. Copy the folder to it and double-click `install.cmd` (it asks for admin rights).
3. Restart, check the lock screen, then save the image.
4. Give each client its own computer name in the diskless software (PC01 to PC10). That name is what shows on the dashboard.

**Before diskless (each PC has its own SSD): one double-click per PC.** Copy the folder to a USB drive or a shared folder on the server, then on each PC:

1. Turn off Shadow Defender's shadow mode first, or the install is wiped on the next restart.
2. Make sure the PC's computer name is unique (PC01 to PC10).
3. Double-click `install.cmd`, then restart.
4. Turn shadow mode back on.

`install.cmd` copies the client to `C:\CafeTime`, writes its config, makes it start at every sign-in (and every minute after, in case it is closed), and turns off Task Manager, Lock, Switch user and Sign out. `uninstall.ps1` undoes all of it.

You can also run the script directly: `powershell -ExecutionPolicy Bypass -File install.ps1 -ServerUrl ws://192.168.0.10:4000/ws/client -ClientKey "..." -LockDown`.

To try it on your own PC first, put `config.json` next to the exe with `"testMode": true`. Test mode never restarts the PC, closes apps or hides the taskbar, and **Ctrl+Shift+F12** on the lock screen quits.

## Super admin and admin

| | Super admin | Admin |
| --- | --- | --- |
| Load time, customers, PCs, Sales, cash count | Yes | Yes |
| Free minutes | No limit | 30 per day by default, reason required |
| Maintenance unlock | Locks itself after 60 min | Locks itself after 15 min |
| Settings, accounts, activity log | Yes | No |

The **Activity** page logs unlocks, free minutes (and refused ones), PIN resets, bans, ended sessions, screen views, cash counts, settings and account changes, and logins. The dashboard has no way to edit or delete entries.

**The limit of this:** anyone with an administrator login on the server PC can change its files, including the database. Keep that login to yourself.

## Brownouts and interruptions

- **All PCs go silent together:** the dashboard shows who was playing, where, and their time left. Timers stop within 15 seconds. After power returns, customers log in again with their PIN.
- **Server restart or network drop under a minute:** sessions carry on and the gap is not charged. Longer than that, PCs lock and unused time is saved.
- **End all sessions** (PCs page) saves everyone's time at once, for an announced brownout, an internet outage or closing.

Put the server, router, modem and switch on a UPS. With a USB UPS, let Windows shut the server down at low battery (power options, critical battery action).

## Themes

**Settings → Theme**: Classic, Liquid glass or Material, plus an optional shop color. It changes the lock screens, the notch and the dashboard as soon as you save.

## Websites and live view

Both are **off** until the super admin turns them on under **Settings → Monitoring**.

- **Websites**: the site name in the browser window in front (`youtube.com`), never the page, searches or typing. Kept in memory for the current session only. Tested in Edge; written to also read Chrome, Firefox, Brave, Opera and Vivaldi.
- **Live view**: about one picture per second of one PC, only during a session. Never recorded. The super admin can see which staff member viewed which screen.

Customers are always told: a line on the lock screen before they log in, and "Staff is viewing this screen" on the notch for as long as someone is watching. Keep those notices. Customers have a right to know, many are minors, and the Data Privacy Act (RA 10173) expects it.

Games in exclusive fullscreen can show as a black picture. Set those games to borderless windowed.


## Development

- `server`: `npm run dev` (restarts on changes). `npm run sim-pc -- PC01` pretends to be a gaming PC: type `register juan 1234`, `login juan 1234`, `logout`, `call`.
- `server`: `npm run build` then `npm test` runs the API tests. GitHub Actions also runs the real client on Windows (`client/tests/windows-e2e.mjs`).
- `dashboard`: `npm run dev`, open http://localhost:5173 (API calls go to the server on :4000).

## How time is counted

The server is the only clock. While a customer is logged in it takes the elapsed time off their balance every second, but only while their PC is heard from (heartbeat every 5 s). A PC silent for 60 seconds has its session ended; the client also locks itself if it hears nothing for 60 seconds. Time loaded from the dashboard reaches a playing customer's notch at once.

## Client ↔ server messages (WebSocket `/ws/client`, JSON)

| From PC | Meaning |
| --- | --- |
| `hello {pcName, key, version}` | First message; wrong key closes the connection |
| `heartbeat` | Every 5 s |
| `web {site}` | Site name in the browser in front, or null (only when turned on) |
| binary message | One JPEG of the screen (only while staff are viewing) |
| `register {username, pin}` / `login {username, pin}` / `logout` / `callStaff` | Customer actions |

| From server | Meaning |
| --- | --- |
| `watch {on}` | Start or stop sending the screen; the notch shows the notice |
| `welcome {pcName, session, ...settings}` | After hello, with the theme and monitoring settings; `session` resumes after a reconnect |
| `loginOk` / `loginError` / `registerOk` / `registerError` | Answers |
| `time {remainingSec}` | Every 5 s during a session, and after a top-up |
| `lock {reason, reboot, message}` | Session ended (logout, time_up, staff, banned) |
| `message {text}` / `command {action}` / `maintenance {on}` / `settings` | From the dashboard |
