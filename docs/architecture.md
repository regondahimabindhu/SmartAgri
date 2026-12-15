# SmartAgri System Architecture

## End-to-End Flow

```mermaid
flowchart LR
    Sensors["IoT Field Sensors / Simulator (MQTT or HTTP)"] --> NodeRED_In["Node-RED: 1. Ingest Telemetry"]
    NodeRED_In --> N8N["n8n AI Orchestrator (9 Workflows)"]
    NodeRED_In --> LocalCoord["Fallback: Local 6-Agent Coordinator"]
    N8N --> Agents["6 Specialized AI Agents + LLM (Gemini / OpenAI)"]
    Agents --> Validator["Decision Validator & Safety Gate"]
    LocalCoord --> Validator
    Validator -->|HITL Gate (Fertilizer / High-Risk)| Approval["Human Operator Approval"]
    Approval --> NodeRED_Act["Node-RED: Final Actuator Authority (/api/nodered/actuate)"]
    Validator -->|Approved / Safe| NodeRED_Act
    NodeRED_Act --> Relays["Simulated Relays (Pump / Valve / Fertigation / BioShield)"]
    Validator --> Memory["MemoryManager (SQLite: data/smartagri.db)"]
    Memory --> Dashboard["Real-Time SSE Dashboard (/)"]
```

## Module Responsibilities

- **`server.js`**: Hosts Express REST + SSE APIs, embeds Node-RED (`/red` and `/api/nodered`), bridges telemetry/decisions with `n8nClient`, enforces optional `SMARTAGRI_API_KEY`, and coordinates `MemoryManager` + `DecisionValidator`.
- **`flows.json`**: Node-RED flow acting as both telemetry ingestor (`5s Telemetry Ticker` + n8n forwarder) and final hardware/simulated actuator authority (`POST /api/nodered/actuate`).
- **`lib/agentic-engine.js`**: Runs the 6 specialized agents:
  1. **Soil Monitoring Agent** — moisture, soil temperature, drought & sensor fault checks.
  2. **Weather Intelligence Agent** — OpenWeatherMap integration / radar forecast & rain-delay overrides.
  3. **Irrigation Optimization Agent** — crop-aware water deficit, feedback-scaled duration, pulsed heatwave delivery.
  4. **Crop Health Agent** — temperature/humidity fungal risk & heat stress with mandatory non-diagnostic disclaimer.
  5. **Fertilizer Recommendation Agent** — N/P/K deficit calculation capped to crop limits, always approval-gated.
  6. **Decision Coordinator Agent** — resolves multi-agent conflicts and enforces safety validation.
- **`lib/decision-validator.js`**: Enforces sensor bounds, max irrigation duration, max NPK dosing, duplicate command cooldown, HITL approval gates, and emergency pump shutdown.
- **`lib/memory-manager.js`**: Persists decisions, n8n workflow execution logs, audit logs, and bounded feedback learning scales in `data/smartagri.db` (`node:sqlite` with JSON fallback).
- **`lib/simulator.js`**: Explicitly marks all telemetry and relay outputs with `simulationMode: true`.
