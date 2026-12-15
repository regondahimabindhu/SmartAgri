# Installation & Deployment Guide

## Prerequisites

- **Node.js v20+** (Node.js v24+ includes built-in `node:sqlite`; earlier versions automatically fall back to JSON persistence)
- **npm**
- **Docker & Docker Compose** (optional, required only for running external `n8n`, `PostgreSQL`, and `Mosquitto` MQTT broker)

## Option A: Local Node.js Development (Simulation Fallback Mode)

```bash
git clone https://github.com/regondahimabindhu/SmartAgri.git
cd SmartAgri
npm install
cp .env.example .env
npm start
```

Open:
- **AI Control Center Dashboard:** `http://localhost:3000`
- **Node-RED Flow Editor:** `http://localhost:3000/red`
- **Platform Overview Homepage:** `http://localhost:3000/home.html`

> When `N8N_ENABLED=false` (default), SmartAgri automatically executes the full 6-Agent Coordinator locally and records executions as `SIMULATED_LOCAL` so the project runs cleanly without external containers.

## Option B: Full Stack with n8n + PostgreSQL + MQTT (Docker Compose)

1. Copy `.env.example` to `.env` and fill in optional keys (`OPENWEATHER_API_KEY`, `GEMINI_API_KEY`, `SMARTAGRI_API_KEY`, `POSTGRES_PASSWORD`).
2. Set `N8N_ENABLED=true` in `.env`.
3. Start all services:
   ```bash
   docker compose up -d --build
   ```
4. Access:
   - **SmartAgri Dashboard:** `http://localhost:3000`
   - **Node-RED Editor:** `http://localhost:3000/red`
   - **n8n Workflow UI:** `http://localhost:5678`
   - **Mosquitto MQTT Broker:** `localhost:1883`
