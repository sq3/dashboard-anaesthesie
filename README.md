# Dashboard Anästhesie

Ersatz für die iOS-App „Dashboard Anästhesie“, die nicht mehr im App Store ist.
Pro Kategorie Plus/Minus, darunter die Übersicht mit Gesamt x/1800 und den Zielen je Gruppe.

## Architektur

- **App:** ein Node-Prozess (`server.js`), keine npm-Abhängigkeiten, eingebautes `node:sqlite`.
- **Daten:** `/data/counts.db` (SQLite, WAL). Tabelle `counts` (user, key, n) mit dem aktuellen Stand pro Account, `events` als Audit-Log (jeder Tipp und jeder Import mit Zeit und User).
- **Multi-Account:** Der Account ist die E-Mail aus dem Proxy-Header (kleingeschrieben). Jeder sieht und ändert nur seine eigenen Zähler. Neue Accounts starten bei 0.
- **Altdaten:** keine Seed-Daten im Repo. Nach dem Login kann jeder Account den CSV-Export der alten App importieren. Der Import ersetzt alle Zähler dieses Accounts (die App fragt vorher nach, wenn schon Zahlen da sind).
- **Backup:** täglicher Snapshot per `VACUUM INTO` nach `/data/backups/counts-YYYY-MM-DD.db`, die letzten 30 bleiben. Liegt auf demselben Volume, also zusätzlich Volume-Backup (Longhorn/Velero) einrichten.
- **Auth:** nicht in der App. Davor gehört oauth2-proxy (SSO). Die App vertraut dem Header `X-Forwarded-Email` / `X-Auth-Request-Email` / `X-Forwarded-User` und lehnt Requests ohne ihn mit 401 ab. **Deshalb darf nur der Proxy den Pod erreichen** (NetworkPolicy), sonst kann jeder einen fremden Account per Header vortäuschen.
- **Betrieb:** genau 1 Replica, Strategy `Recreate`, RWO-PVC (SQLite = ein Schreiber).

## API

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/api/counts` | aktueller Stand aller Kategorien |
| POST | `/api/counts/:key` | Body `{"d":1}` oder `{"d":-1}`, atomar, nie unter 0 |
| POST | `/api/import` | Body = CSV-Text im Format der alten App, ersetzt alle Zähler des Accounts |
| GET | `/api/export.csv` | CSV im Format der alten App |
| GET | `/healthz` | Liveness/Readiness, ohne Auth |

## Build & Deploy

- GitHub Actions baut bei Push auf `main` ein Multi-Arch-Image (amd64/arm64) nach `ghcr.io/sq3/dashboard-anaesthesie:sha-<short>` und pinnt den Tag in `deploy/kustomization.yaml` (GitOps-Commit vom Bot).
- `deploy/` ist ein Kustomize-Verzeichnis (Deployment, Service, PVC), gedacht als Source einer ArgoCD-Application im Homelab-GitOps-Repo. Ingress/HTTPRoute, oauth2-proxy und Namespace kommen von der Plattform.
- Das GHCR-Package ist öffentlich (einmalig nach dem ersten Build in den Package-Settings auf Public stellen, falls GitHub es privat anlegt). Die Referenz auf `ghcr-pull` im Deployment ist dann wirkungslos und kann per Patch entfernt werden.

## Lokal

```bash
DEV_USER=ich@example.com PORT=8080 node server.js   # Node >= 22.13, DEV_USER nur lokal
```

## Kategorien-Logik

Gesamt = ITN + LM + Video + Fiber + Sectio ITN + rückenmarksnahe (SPA, PDA, Sectio Reg, PDA Geburt) + periphere Regionalverfahren (NFB, AXB, ISB, DIB, Sonstige, PWB). Ergibt mit dem CSV-Export vom 17.12.2026 genau 838, wie in der alten App.
