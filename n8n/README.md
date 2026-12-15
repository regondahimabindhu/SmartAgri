# SmartAgri n8n Workflows

This directory contains **9 importable n8n workflow JSON files** inside `n8n/workflows/`:

1. `smartagri_sensor_ingestion.json` — Webhook receiver from Node-RED, schema validation, fault hold guard, and orchestrator trigger.
2. `smartagri_ai_orchestrator.json` — Fans out to specialized agent webhooks, invokes `@n8n/n8n-nodes-langchain.agent` (Google Gemini LLM), synthesizes conflicts, and posts validated decisions to `/api/n8n/decision`.
3. `smartagri_irrigation_agent.json` — Computes crop-aware water deficit, duration caps, and heatwave pulse scheduling.
4. `smartagri_weather_intelligence.json` — Queries OpenWeatherMap (`$env.OPENWEATHER_API_KEY`) with telemetry radar fallback to prevent watering before rainstorms.
5. `smartagri_crop_health_agent.json` — Evaluates fungal spore & heat-stress risk with mandatory non-diagnostic disclaimer.
6. `smartagri_fertilizer_agent.json` — Computes NPK dosing within safety bounds and enforces human approval before injection.
7. `smartagri_human_approval.json` — Webhook callback handling operator Approve / Reject decisions via `/api/n8n/approval`.
8. `smartagri_alert_notification.json` — Dispatches critical biosecurity or sensor-fault advisories to Slack (`$env.SLACK_WEBHOOK_URL`) or logs safely locally.
9. `smartagri_feedback_learning.json` — Periodic outcome evaluator posting bounded feedback scale updates to `/api/agent/feedback`.

## Importing Into n8n

1. Start n8n locally (`docker compose up -d`) and open `http://localhost:5678`.
2. In n8n: **Workflows → Import from File**, and import each JSON from `n8n/workflows/` (or `./n8n/workflows` mounted at `/home/node/smartagri-workflows` inside Docker).
3. Configure credentials in n8n UI (**Credentials → New**):
   - **Google Gemini (PaLM) API**: link to `GEMINI_API_KEY` for `smartagri_ai_orchestrator`.
4. Activate all webhook workflows (`01` through `08`) and set `N8N_ENABLED=true` in `.env`.
