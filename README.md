<p align="center">
  <img src="docs/logo.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Dashboard Anästhesie</h1>

<p align="center">
  Strichliste für die Anästhesie-Weiterbildung: pro Verfahren ein Tipp auf Plus, darunter der Stand gegen die Richtzahlen.
</p>

<p align="center">
  <a href="https://github.com/sq3/dashboard-anaesthesie/actions/workflows/build.yaml"><img src="https://github.com/sq3/dashboard-anaesthesie/actions/workflows/build.yaml/badge.svg" alt="build"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=node.js&logoColor=white" alt="Node ≥ 22.13">
  <img src="https://img.shields.io/badge/storage-SQLite-003B57?logo=sqlite&logoColor=white" alt="SQLite">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
    <img src="docs/screenshot-light.png" width="720" alt="Links die Zähler mit Plus und Minus je Verfahren, rechts die Übersicht mit Gesamt 985 von 1800 und Fortschrittsbalken je Richtzahl (Beispieldaten)">
  </picture>
  <br><sub>Beispieldaten</sub>
</p>

## Worum es geht

Die iOS-App „Dashboard Anästhesie“ ist aus dem App Store verschwunden und ließ sich auf ein neues iPhone nicht mehr übertragen. Dieses Projekt ersetzt sie als kleine Web-App: gleiche Bedienung, aber die Daten liegen auf einem Server und überstehen jeden Gerätewechsel.

- **Zählen:** Plus und Minus für 29 Kategorien (Atemweg, Regionalanästhesie, Geburtshilfe, OP-Gebiet, invasive Verfahren, Intensiv)
- **Übersicht:** Gesamt gegen 1800 und jede Gruppe gegen ihre Richtzahl, mit Haken bei erreichtem Ziel
- **Import und Export:** CSV im Format der alten App, Import direkt nach dem Login
- **Mehrere Accounts:** jede Person sieht nur ihre eigenen Zahlen
- **Aufs iPhone:** in Safari „Zum Home-Bildschirm“, läuft dann wie eine App
- **Hell und dunkel:** folgt der Systemeinstellung

## Architektur

```
Browser ──► oauth2-proxy (SSO) ──► dashboard-anaesthesie ──► SQLite (/data)
             setzt X-Forwarded-Email      Node, 1 Replica          tägl. Snapshot
```

- **Ein Prozess, keine Abhängigkeiten:** `server.js` nutzt nur Node-Bordmittel, inklusive `node:sqlite`. Kein `npm install`, kein Build-Schritt.
- **Auth macht der Proxy, nicht die App.** Die App liest den Account aus `X-Forwarded-Email`, `X-Auth-Request-Email` oder `X-Forwarded-User` und antwortet ohne Header mit 401.
- **Daten:** Tabelle `counts` (Account, Kategorie, Stand) und `events` als Audit-Log, in dem jeder Tipp und jeder Import mit Zeit und Account steht.
- **Backup:** einmal täglich ein Snapshot per `VACUUM INTO` nach `/data/backups/`, die letzten 30 bleiben liegen. Weil das auf demselben Volume liegt, braucht es zusätzlich ein Volume-Backup.
- **Betrieb:** genau 1 Replica mit Strategy `Recreate` auf einem RWO-Volume, weil SQLite nur einen Schreiber verträgt.

> [!IMPORTANT]
> Die App vertraut dem Account-Header ungeprüft. Den Pod darf deshalb nur der Proxy erreichen. Im Cluster sorgt eine NetworkPolicy dafür. Ohne sie kann jeder, der den Service direkt anspricht, einen fremden Account vortäuschen.

## API

| Methode | Pfad | Zweck |
|---|---|---|
| `GET` | `/api/counts` | Stand aller Kategorien des Accounts |
| `POST` | `/api/counts/:key` | Body `{"d":1}` oder `{"d":-1}`, atomar, nie unter 0 |
| `POST` | `/api/import` | Body ist CSV-Text im Format der alten App und ersetzt alle Zähler des Accounts |
| `GET` | `/api/export.csv` | CSV im Format der alten App |
| `GET` | `/healthz` | Liveness und Readiness, ohne Auth |

## Lokal starten

```bash
DEV_USER=ich@example.com PORT=8080 node server.js
```

`DEV_USER` ersetzt den Proxy-Header und ist nur für die lokale Entwicklung gedacht. Daten landen in `./data`.

Mit Docker:

```bash
docker build -t dashboard-anaesthesie .
docker run --rm -p 8080:8080 -e DEV_USER=ich@example.com -v "$PWD/data:/data" dashboard-anaesthesie
```

## Deployment

- **Image:** GitHub Actions baut bei jedem Push auf `main` ein Multi-Arch-Image (amd64, arm64) als `ghcr.io/sq3/dashboard-anaesthesie:sha-<short>` und schreibt den neuen Tag in `deploy/kustomization.yaml`. ArgoCD muss also nur dem Repo folgen.
- **Manifeste:** `deploy/` ist ein Kustomize-Verzeichnis mit Deployment, Service und PVC. Es ist als Source einer ArgoCD-Application gedacht. Namespace, Route, oauth2-proxy, NetworkPolicy und StorageClass kommen von der Plattform.
- **Package-Sichtbarkeit:** Legt GitHub das Image beim ersten Build privat an, stellst du es einmal in den Package-Settings auf Public. Die Referenz auf `ghcr-pull` im Deployment ist dann wirkungslos und kann per Patch entfernt werden.

## Wie gerechnet wird

| Übersicht | Summe aus | Ziel |
|---|---|---|
| **Gesamt** | ITN, LM, Video, Fiber, Sectio ITN, alle rückenmarksnahen und peripheren Verfahren | 1800 |
| Fiberoptik | Fiber | 25 |
| Video | Video | 20 |
| Sono | Sono | 50 |
| Abdomen | Abdomen | 300 |
| ASA 3 | ASA 3 | 100 |
| Kopf | Kopf | 25 |
| Kindernarkosen | Kind | 50 |
| Geburtshilfe | Sectio ITN, Sectio Reg, PDA Geburt | 50 |
| Sectio | Sectio ITN, Sectio Reg | 25 |
| Thorax | Thorax | 25 |
| Kopf/Hals | Kopf/Hals | 100 |
| rückenm. Reg. | SPA, PDA, Sectio Reg, PDA Geburt | 50 |
| periph. Reg. | NFB, AXB, ISB, DIB, Sonstige, PWB | 50 |

Ziele und Summen sind aus der alten App übernommen und gegen deren Werte geprüft. ZVK, Arterie, Broncho, Pleura, Ambulant, Intensiv und NIV werden gezählt, haben aber kein Ziel.

## Lizenz

[MIT](LICENSE) © 2026 Marc Schnitzius
