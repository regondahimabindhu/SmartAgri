# 🌱 SmartAgri: Agentic AI + Node-RED + n8n Integration

An autonomous, safety-validated multi-agent precision agriculture IoT framework integrating **Node.js / Express**, **Node-RED**, **n8n workflow orchestration**, **6 specialized AI agents**, **Human-in-the-Loop (HITL) safety gates**, and **SQLite persistent memory**.

> **Simulation Notice:** By default (`SIMULATION_MODE=true`), field sensors and hardware relays run in software simulation mode (`FieldSimulator`) and are clearly labeled `[SIMULATED]` in logs and UI. Never treat simulated outputs as physical hardware operations until real MQTT/GPIO nodes are connected in Node-RED.

---

## 🏛️ Target Architecture

```
IoT Sensors (Simulated / MQTT) → Node-RED → n8n Workflows → 6 Specialized AI Agents → Safety Validator → Node-RED Actuator Authority → Dashboard
```

### Specialized AI Agents (`lib/agentic-engine.js`)
1. **Soil Monitoring Agent** — moisture, soil temperature, drought severity, sensor fault detection.
2. **Weather Intelligence Agent** — OpenWeatherMap API / radar check, rain-conflict override.
3. **Irrigation Optimization Agent** — crop-aware deficit, bounded feedback duration scaling, pulsed heatwave delivery.
4. **Crop Health Agent** — temperature/humidity fungal risk & heat stress with mandatory non-diagnostic disclaimer.
5. **Fertilizer Recommendation Agent** — N/P/K deficit calculation capped by crop limits, always approval-gated.
6. **Decision Coordinator Agent** — resolves goal conflicts, validates safety invariants, and records persistent history.

---

## 📁 Project Structure

```
SmartAgri/
├── server.js                    # Express REST + SSE + Node-RED + n8n bridge
├── flows.json                   # Node-RED ingestion + /api/nodered/actuate authority
├── package.json                 # Scripts (start, dev, test) & dependencies
├── .env.example                 # Environment & credential template
├── Dockerfile                   # Container image for SmartAgri app
├── docker-compose.yml           # n8n + PostgreSQL + Mosquitto MQTT + SmartAgri
├── lib/
│   ├── agentic-engine.js        # 6 Specialized Agents + Coordinator + Copilot
│   ├── crop-profiles.js         # Shared crop baselines & safety caps
│   ├── decision-validator.js    # Bounds, duplicate guard, HITL gate, emergency stop
│   ├── memory-manager.js        # SQLite (data/smartagri.db) + JSON fallback + feedback
│   ├── n8n-client.js            # n8n webhook client & offline fallback handler
│   └── simulator.js             # 10-scenario IoT field simulator
├── n8n/
│   ├── workflows/               # 9 importable n8n workflow JSONs
│   └── README.md
├── public/
│   ├── index.html               # Upgraded Agentic AI + n8n Control Center Dashboard
│   ├── home.html                # Platform Overview Homepage
│   ├── app.js                   # Live SSE client, Digital Twin, 6-Agent & n8n monitor
│   └── style.css                # Glassmorphic dark UI styles
├── docs/
│   ├── architecture.md
│   ├── installation.md
│   └── integration-guide.md
└── test/
    └── verify.js                # End-to-end automated integration test suite
```

---

## 🚀 Quick Start

```bash
npm install
cp .env.example .env
npm start
```

- **AI Control Center Dashboard:** `http://localhost:3000`
- **Node-RED Flow Editor:** `http://localhost:3000/red`
- **Platform Homepage:** `http://localhost:3000/home.html`

### Run Automated Verification Tests
```bash
npm test
```

### Run Full Stack with Docker Compose (n8n + PostgreSQL + MQTT)
```bash
docker compose up -d --build
```
Then open n8n at `http://localhost:5678` and import the 9 workflows from `n8n/workflows/` (see [n8n/README.md](n8n/README.md)).
