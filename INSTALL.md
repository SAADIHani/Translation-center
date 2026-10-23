# Translation Center — Installation & Operator Runbook

Audience: the IT person or office administrator installing and maintaining the application.

---

## 1. Prerequisites

- **Server PC**: Windows 10 / 11, x64, always-on (or at least on during office hours), wired LAN preferred. Local administrator rights required for installation.
- **Client PCs**: Windows 10 / 11, x64. Reachable to the server PC over the local network.
- A **fixed local IP** for the server PC (set a DHCP reservation in the router, or assign a static IP). The clients will point to this IP.
- TCP port **3001** free on the server PC.
- Antivirus / endpoint protection that won't quarantine the bundled `TranslationCenterDesktop.exe`.
- Build the Windows installer on a **Windows** machine. Building it on macOS or Linux can package the wrong `better-sqlite3` native binary and trigger a startup error mentioning `better_sqlite3.node`.

### Automatic release versions

`npm run build`, `npm run build:win` and `npm run build:mac` automatically increase the patch version before building: `1.0.0` → `1.0.1` → `1.0.2`. Both `package.json` and `package-lock.json` stay in sync, and the installer uses the new version. No Git commit or tag is created.

Each build attempt reserves its version. If the build fails, the next attempt receives the next version number.

---

## 2. Choosing an install mode

The installer asks how this PC should be set up:

| Mode | When to pick it |
|------|-----------------|
| **Server app** | The main office PC. Runs Translation Center normally with both frontend and backend on the same machine. On Windows it also installs the background service. **Requires admin rights on Windows.** |
| **Frontend only** | Every reception, translator, senior PC. Shows only the desktop interface and connects to the server app over LAN. Does **not** require admin rights. |

If the installer is not run as Administrator and you pick **Server app** on Windows, it will block you with a clear message. Cancel, then right-click the installer → **Run as administrator**.

On **macOS**, the `.dmg` itself does not show this choice. Translation Center now asks for **Frontend only / Server app** on the **first launch** and remembers that selection for future launches.

---

## 3. Step-by-step: first deployment

### 3.1 On the server PC

1. Right-click `TranslationCenterDesktop-Setup-X.Y.Z.exe` → **Run as administrator**.
2. Choose install location (default is fine).
3. On the **Setup Mode** page, select **Server app**.
4. Finish the installer. The desktop app is installed normally. On Windows, the installer also registers the `TranslationCenterService`, forces it to **Automatic** startup, configures auto-restart after failure, adds the firewall rule (TCP 3001, private + domain profiles only), and starts the service immediately in the background.
5. Note the server IP:
   ```
   ipconfig
   ```
   Look for the `IPv4 Address` of the LAN adapter, e.g. `192.168.1.50`.
6. Read the **install secret** that the server generated:
   ```
   type "C:\ProgramData\TranslationCenter\install-secret"
   ```
   Or from the source tree:
   ```
   npm run service:show-secret
   ```
   Format: `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`. Keep it safe — clients need it once.

7. Verify the service is up:
   ```
   sc query translationcenterservice.exe
   curl http://localhost:3001/api/health
   ```
   Expected: `{"ok":true,"service":"translation-center","mode":"service"}`
8. Reboot test: after Windows starts, the server should already be running before opening the desktop app. The same main PC can still be used normally as a workstation because the full Translation Center app opens there too.

### 3.2 On each client PC

1. Run the same installer (no admin rights needed for Client-only).
2. On the **Setup Mode** page, select **Frontend only**. Finish.
3. Launch **Translation Center Desktop**. The first-run **Connect** wizard appears:
   - **Server URL**: `http://<server-ip>:3001` (e.g. `http://192.168.1.50:3001`)
   - Click **Connect**. The wizard pings `/api/health`.
   - **Install Secret**: paste the secret you read from the server.
   - Click **Continue**.
4. The login screen appears. Log in with credentials created on the server.

### 3.3 Single-PC office

Use **Server app** on the main computer. The desktop icon launches the normal Translation Center workspace on that same machine, while other office computers use **Frontend only** and connect to it.

---

## 4. First-time login

The application ships with a default admin user (check the project README for the seed credentials). **Change this password immediately** after the first login. Then create the real user accounts:

- 1 admin per office
- 1 reception account per receptionist
- 1 translator account per translator
- 1 senior account per reviewer

---

## 5. Activation

Translation Center runs in **30-day trial mode** out of the box. After 30 days you must enter an activation key.

1. On the server PC, open **Settings → Activation**. Copy the **Activation ID** (the machine fingerprint).
2. Send this ID to the developer.
3. The developer, in the separate `TRANSLATION-APP-ACTIVATOR` folder, runs:
   ```
   npm run key -- <activation-id>
   ```
   and returns a signed key (103 Base32 characters, displayed in groups of five separated by hyphens).
4. Paste it in **Settings → Activation → Activation Key** → **Activate**.

Notes:
- The key is **bound to the server PC's hardware**. Replacing the motherboard requires a new key.
- Clients do **not** activate separately — they inherit the server's licence.
- Rolling the system clock back more than 1 hour invalidates the trial.
- Once activated, the licence has no expiry date.
- After trial expiry, the backend rejects business requests, including login, file access and backups. Health checks and activation status stay available for setup and recovery.
- Open clients recheck activation every 15 seconds and when brought into focus; the known trial deadline also locks the screen. Existing socket connections are disconnected within 5 seconds of expiry.
- A failed activation check blocks access and displays a retry button. Client PCs automatically detect activation performed on the server PC.

Run `npm run test:activation` to verify expiry, failed checks, HTTP/socket enforcement and activation recovery against isolated temporary data and signing keys.

### Test the expired-trial screen safely

For local testing, you can start the app in a temporary expired-trial mode without modifying the saved activation files:

```
npm run dev:trial-expired
```

This only affects that process. Test overrides can only restrict access; there is no override to force an active trial. If you need the same behavior for another entry point, start it through:

```
node scripts/run-with-activation-test-mode.js expired <your-command>
```

> **Critical:** the developer must back up `TRANSLATION-APP-ACTIVATOR/keys/activation_private.pem` somewhere safe. Losing it means no new activation keys can ever be issued.

---

## 6. Day-to-day operations

### Find the install secret again
```
type "C:\ProgramData\TranslationCenter\install-secret"
```

### Restart the service
```
sc stop translationcenterservice.exe
sc start translationcenterservice.exe
```
Or use **services.msc** → `TranslationCenterService`.

### Check service status
```
sc query translationcenterservice.exe
```

### View live logs
The service writes to:
```
C:\ProgramData\TranslationCenter\logs\daemon.out.log     (stdout)
C:\ProgramData\TranslationCenter\logs\daemon.err.log     (stderr)
C:\ProgramData\TranslationCenter\logs\daemon.wrapper.log (winsw)
```
Tail with:
```
powershell -Command "Get-Content 'C:\ProgramData\TranslationCenter\logs\daemon.out.log' -Wait -Tail 50"
```

### Reconnect a client to a different server
On the client: **Settings → Server connection → Reset connection**. Re-runs the wizard.

---

## 7. Backups (mandatory)

All data lives in:
```
C:\ProgramData\TranslationCenter\
```

The important contents:
- `translation_center.db` (and `translation_center.db-wal`, `translation_center.db-shm` if present) — all tasks, users, payments, files index
- `uploads/` — original documents and translations
- `install-secret` — the LAN secret
- `activation.json` — activation state
- `logs/` — service logs

### Recommended: scheduled daily backup

Create a Windows Task Scheduler job that runs nightly:

```
robocopy "C:\ProgramData\TranslationCenter" "D:\Backups\TranslationCenter" /MIR /XD logs /R:2 /W:5 /LOG:"D:\Backups\tc-backup.log"
```

Replace `D:\Backups\...` with an external drive, NAS share, or a cloud-sync folder (OneDrive/Google Drive). Exclude `logs/` to keep size down.

### Manual backup before any major change

1. Stop the service: `sc stop translationcenterservice.exe`
2. Copy the whole `C:\ProgramData\TranslationCenter\` folder somewhere safe.
3. Restart: `sc start translationcenterservice.exe`

### Restore on a new PC

1. Install Translation Center in **Server** mode on the new PC (do not finish the wizard yet).
2. Stop the service: `sc stop translationcenterservice.exe`
3. Replace `C:\ProgramData\TranslationCenter\` with your backup.
4. Start the service: `sc start translationcenterservice.exe`
5. **Important**: the activation key is bound to the old PC's hardware. Request a new key from the developer using the new machine's Activation ID.
6. On every client, do **Settings → Reset connection** (the install secret stayed the same since it's part of the backup).

---

## 8. Updating the application

1. Back up `C:\ProgramData\TranslationCenter\` (see §7).
2. Run the new installer on the server PC (admin rights). Pick the **same mode** as before.
3. The installer stops the service, replaces the program files, runs migrations on the existing database (never wipes data), and restarts the service.
4. Update each client PC the same way (Client-only mode).

If the install secret changes during an update (it shouldn't, but if you reset it), every client must be reconnected.

---

## 9. Uninstalling

The uninstaller:
- Stops and removes the Windows Service
- Removes the firewall rule
- Removes program files from `Program Files\Translation Center Desktop`

It does **not** remove `C:\ProgramData\TranslationCenter\` (your data). Delete it manually if you want a complete wipe.

---

## 10. Troubleshooting

### Client wizard says "Cannot reach server"
- Server PC is off / sleeping → wake it. Disable sleep in Power Options for the server PC.
- Wrong IP → re-check `ipconfig` on the server.
- Firewall blocking → on the server, check that the rule "Translation Center Service (TCP 3001)" exists in Windows Defender Firewall → Advanced → Inbound Rules.
- Different subnet → server and client must be on the same LAN segment.
- Port 3001 used by another app → change the port (advanced; contact developer).

### Client wizard says "Install secret rejected"
- Re-read `C:\ProgramData\TranslationCenter\install-secret` on the server. The file content is the source of truth.
- The secret is **case-insensitive but dashes matter**. Copy-paste rather than retype.

### Service won't start
- Check `daemon.err.log`.
- Common cause: another instance of the app already listening on 3001. Quit Tradexa from its tray icon, then run `sc start translationcenterservice.exe`.
- If `better-sqlite3` errors → the app's Electron runtime is missing. Reinstall.

### Local Mac development says "slice is not valid mach-o file"
The SQLite native binary may have been replaced by a Windows build. The local Electron launcher now checks SQLite in Electron and restores a compatible cached host binary automatically. Windows builds preserve that cache before replacing native dependencies and validate the restored binary afterwards.

Run `npm run ensure:native` to check or repair it manually. If there is no compatible cached binary, run `npm run rebuild:native`. Run `npm run test:native` to verify cache preservation and repair without changing application data.

### "Trial expired" right after install
- Clock was rolled back. Set the system clock to the correct date and restart the service. If the problem persists, contact the developer to reset the activation file.

### A user is locked out / forgot password
- Log in as admin → **Users** → edit user → set a new temporary password.

### Login throttled ("too many attempts")
- The server temporarily blocks repeated wrong-password attempts. Wait 5 minutes, or restart the service.

---

## 11. Network & security checklist

- [ ] Server PC has a **static or reserved IP**.
- [ ] Server PC's Windows is **set to never sleep** (Power Options → Sleep → Never; "When plugged in" for laptops).
- [ ] Firewall rule for TCP 3001 exists and is limited to **Private + Domain** profiles (not Public).
- [ ] The LAN is **trusted** (no random guests on the same Wi-Fi). If untrusted Wi-Fi is unavoidable, isolate the server in a VLAN or use a dedicated wired switch.
- [ ] Backups are tested at least once: stop the service, restore from backup to a temp folder, verify `translation_center.db` opens.
- [ ] Admin password changed from the default.
- [ ] Install secret stored in the office password manager.
- [ ] Activation private key (`TRANSLATION-APP-ACTIVATOR/keys/activation_private.pem`) backed up off-machine by the developer.

---

## 12. Quick reference card (print this)

| What | Where / How |
|------|-------------|
| Server URL | `http://<server-ip>:3001` |
| Install secret | `C:\ProgramData\TranslationCenter\install-secret` |
| Data folder | `C:\ProgramData\TranslationCenter\` |
| Service name | `TranslationCenterService` |
| Restart service | `sc stop translationcenterservice.exe && sc start translationcenterservice.exe` |
| Logs | `C:\ProgramData\TranslationCenter\logs\daemon.out.log` |
| Reset client connection | App → Settings → **Reset connection** |
| Activation page | App → Settings → **Activation** |
| Health check | `curl http://<server-ip>:3001/api/health` |

---

*For development questions or feature requests, contact the development team.*
