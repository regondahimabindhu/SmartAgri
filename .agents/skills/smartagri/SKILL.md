---
name: smartagri
description: Smart Agriculture Agentic AI Framework instructions, Node-RED + n8n architecture, and execution guidelines for Antigravity IDE.
---

# Smart Agriculture Agentic AI Framework

## Overview
This repository contains a full-stack, multi-agent precision agriculture framework integrating **Node-RED**, **Express**, **n8n workflow orchestration**, **6 Specialized AI Agents**, a **Safety Validator**, and **SQLite persistent memory**.

## Quick Commands
- Start Server: `npm start` (`node server.js`)
- Run Integration Tests: `npm test` (`node test/verify.js`)
- Full Stack (n8n + PostgreSQL + MQTT + App): `docker compose up -d --build`
- AI Control Center Dashboard: `http://localhost:3000`
- Node-RED Flow Editor: `http://localhost:3000/red`
- Platform Homepage: `http://localhost:3000/home.html`

## Component Structure
- `server.js`: Express REST + SSE server, embedded Node-RED runtime, and n8n bridge endpoints (`/api/n8n/*`).
- `flows.json`: Node-RED telemetry ingestion, n8n forwarding, validated actuator listener, 5-branch router, and MQTT-ready status formatter.
- `lib/crop-profiles.js`: Shared crop thresholds and safety limits.
- `lib/simulator.js`: 10-scenario IoT field simulator (`simulationMode: true`).
- `lib/agentic-engine.js`: 6 specialized AI agents (Soil, Weather, Irrigation, Crop Health, Fertilizer, Decision Coordinator) + Copilot.
- `lib/decision-validator.js`: Bounds, sensor validity, duplicate cooldown, fertilizer HITL gate, and emergency stop.
- `lib/memory-manager.js`: SQLite (`data/smartagri.db`) persistence & bounded feedback optimization.
- `lib/n8n-client.js`: n8n webhook client with offline fallback.
- `n8n/workflows/`: 9 importable n8n workflow JSONs.
- `public/`: Dashboard UI (`index.html`, `dashboard.html`, `home.html`, `style.css`, `app.js`).
