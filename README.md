<p align="center">
  <img src="docs/logo.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Dashboard Anästhesie</h1>

<p align="center">
  A tally sheet for anaesthesia residency training: one tap on plus per procedure, with progress against the required case numbers right below.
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
    <img src="docs/screenshot-light.png" width="720" alt="Left: counters with plus and minus for each procedure. Right: overview with a total of 985 of 1800 and a progress bar per target (sample data)">
  </picture>
  <br><sub>Sample data</sub>
</p>

## What it's about

Anaesthesia residents in Germany have to log a minimum number of procedures (intubations, regional blocks, C-sections, paediatric cases and so on) before they can sit their specialist exam. Many used the iOS app "Dashboard Anästhesie" to keep count. It disappeared from the App Store and could no longer be moved to a new iPhone, taking years of tallies with it.

This project replaces it with a small web app: same workflow, but the data lives on a server and survives every device change. The UI is in German, like the original.

- **Counting:** plus and minus for 29 categories (airway, regional anaesthesia, obstetrics, surgical field, invasive procedures, ICU)
- **Overview:** total against 1800 and every group against its target, with a check mark once a target is reached
- **Import and export:** CSV in the old app's format, import right after login
- **Multiple accounts:** everyone sees only their own numbers
- **On the iPhone:** "Add to Home Screen" in Safari, then it runs like an app
- **Light and dark:** follows the system setting

## Architecture

```
Browser ──► oauth2-proxy (SSO) ──► dashboard-anaesthesie ──► SQLite (/data)
             sets X-Forwarded-Email     Node, 1 replica           daily snapshot
```

- **One process, zero dependencies:** `server.js` uses only Node built-ins, including `node:sqlite`. No `npm install`, no build step.
- **The proxy handles auth, not the app.** The app reads the account from `X-Forwarded-Email`, `X-Auth-Request-Email` or `X-Forwarded-User` and returns 401 without one of these headers.
- **Data:** a `counts` table (account, category, count) and an `events` table as an audit log that records every tap and every import with timestamp and account.
- **Backup:** once a day a snapshot via `VACUUM INTO` to `/data/backups/`, keeping the last 30. Since these sit on the same volume, you still need a volume backup on top.
- **Operations:** exactly 1 replica with strategy `Recreate` on an RWO volume, because SQLite only tolerates a single writer.

> [!IMPORTANT]
> The app trusts the account header without verification. Only the proxy may reach the pod. In the cluster a NetworkPolicy enforces this. Without it, anyone who talks to the service directly can impersonate another account.

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/counts` | Current count of every category for the account |
| `POST` | `/api/counts/:key` | Body `{"d":1}` or `{"d":-1}`, atomic, never below 0 |
| `POST` | `/api/import` | Body is CSV text in the old app's format and replaces all of the account's counters |
| `GET` | `/api/export.csv` | CSV in the old app's format |
| `GET` | `/healthz` | Liveness and readiness, no auth |

## Run locally

```bash
DEV_USER=me@example.com PORT=8080 node server.js
```

`DEV_USER` stands in for the proxy header and is meant for local development only. Data goes to `./data`.

With Docker:

```bash
docker build -t dashboard-anaesthesie .
docker run --rm -p 8080:8080 -e DEV_USER=me@example.com -v "$PWD/data:/data" dashboard-anaesthesie
```

## Deployment

- **Image:** on every push to `main`, GitHub Actions builds a multi-arch image (amd64, arm64) as `ghcr.io/sq3/dashboard-anaesthesie:sha-<short>` and writes the new tag into `deploy/kustomization.yaml`. ArgoCD only has to follow the repo.
- **Manifests:** `deploy/` is a Kustomize directory with Deployment, Service and PVC, meant as the source of an ArgoCD Application. Namespace, route, oauth2-proxy, NetworkPolicy and StorageClass come from the platform.
- **Package visibility:** if GitHub creates the image as private on the first build, switch it to public once in the package settings. The `ghcr-pull` reference in the Deployment then has no effect and can be removed with a patch.

## How the numbers add up

Tile labels are shown as they appear in the (German) UI.

| Tile | Meaning | Sum of | Target |
|---|---|---|---|
| **Gesamt** | Total | ITN, LM, Video, Fiber, Sectio ITN, all neuraxial and peripheral blocks | 1800 |
| Fiberoptik | Fibreoptic intubation | Fiber | 25 |
| Video | Video laryngoscopy | Video | 20 |
| Sono | Ultrasound | Sono | 50 |
| Abdomen | Abdominal surgery | Abdomen | 300 |
| ASA 3 | ASA 3 patients | ASA 3 | 100 |
| Kopf | Neurosurgery | Kopf | 25 |
| Kindernarkosen | Paediatric anaesthesia | Kind | 50 |
| Geburtshilfe | Obstetrics | Sectio ITN, Sectio Reg, PDA Geburt | 50 |
| Sectio | C-section | Sectio ITN, Sectio Reg | 25 |
| Thorax | Thoracic surgery | Thorax | 25 |
| Kopf/Hals | Head and neck surgery | Kopf/Hals | 100 |
| rückenm. Reg. | Neuraxial regional | SPA, PDA, Sectio Reg, PDA Geburt | 50 |
| periph. Reg. | Peripheral regional | NFB, AXB, ISB, DIB, Sonstige, PWB | 50 |

Targets and sums are taken from the old app and checked against its values. ZVK (central line), Arterie (arterial line), Broncho, Pleura, Ambulant (outpatient), Intensiv (ICU) and NIV are counted but have no target.

## License

[MIT](LICENSE) © 2026 Marc Schnitzius
