# n8n & Node-RED Integration Guide

## 1. Importing n8n Workflows

Import all 9 JSON files from `n8n/workflows/` into your n8n instance (`http://localhost:5678`):
1. `smartagri_sensor_ingestion.json`
2. `smartagri_ai_orchestrator.json`
3. `smartagri_irrigation_agent.json`
4. `smartagri_weather_intelligence.json`
5. `smartagri_crop_health_agent.json`
6. `smartagri_fertilizer_agent.json`
7. `smartagri_human_approval.json`
8. `smartagri_alert_notification.json`
9. `smartagri_feedback_learning.json`

## 2. Environment Variables & Credentials

Set these in `.env` (never hardcode keys inside workflow JSONs):
- `N8N_ENABLED=true`
- `N8N_BASE_URL=http://localhost:5678` (or `http://n8n:5678` inside Docker Compose)
- `SMARTAGRI_BASE_URL=http://localhost:3000` (or `http://smartagri:3000` inside Docker Compose)
- `SMARTAGRI_API_KEY` (optional shared header `x-api-key` checked on `/api/n8n/decision`, `/api/n8n/approval`, and `/api/safety/*`)
- `OPENWEATHER_API_KEY`, `GEMINI_API_KEY`, `SLACK_WEBHOOK_URL`

## 3. REST API Contract

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/n8n/telemetry` | `POST` | Receives sensor readings from Node-RED/UI and forwards to n8n webhook (with safe local fallback) |
| `/api/n8n/decision` | `POST` | Receives structured AI decision from n8n, runs `DecisionValidator`, queues approval or executes |
| `/api/n8n/status` | `GET` | Reports n8n connectivity, storage backend, and safety lock state |
| `/api/n8n/executions` | `GET` | Lists recent n8n workflow executions |
| `/api/n8n/approval` | `POST` | Operator approval/rejection (`{ "approved": true }`) forwarding approved commands |
| `/api/agent/recommendations` | `GET` | Returns latest 6 specialized agent outputs, safety checks, and feedback metrics |
| `/api/agent/feedback` | `POST` | Records moisture outcome delta for bounded feedback scaling (`0.80x`–`1.15x`) |
| `/api/safety/emergency-stop` | `POST` | Halts all simulated pumps/valves and locks autonomous actuation |
| `/api/safety/reset` | `POST` | Clears emergency lock after inspection |

## 4. End-to-End Verification

Run the automated integration test suite:
```bash
npm test
```
