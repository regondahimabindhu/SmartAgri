const memoryManager = require('./memory-manager');

/**
 * n8n Workflow Orchestration Client
 * Bridges Express / Node-RED telemetry to n8n Webhook triggers and records execution health.
 * Never hardcodes credentials; uses process.env.N8N_* variables and degrades safely if n8n is offline.
 */
class N8nClient {
  getConfig() {
    const enabled = String(process.env.N8N_ENABLED || 'false').toLowerCase() === 'true';
    const baseUrl = (process.env.N8N_BASE_URL || 'http://localhost:5678').replace(/\/+$/, '');
    const webhookPath = process.env.N8N_INGEST_WEBHOOK_PATH || '/webhook/smartagri-sensor-ingestion';
    const webhookUrl = process.env.N8N_WEBHOOK_URL || `${baseUrl}${webhookPath}`;
    const apiKeyConfigured = Boolean(process.env.N8N_API_KEY);
    const timeoutMs = Number(process.env.N8N_TIMEOUT_MS || 5000);

    return {
      enabled,
      baseUrl,
      webhookUrl,
      apiKeyConfigured,
      timeoutMs
    };
  }

  async checkHealth() {
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      return {
        configured: true,
        enabled: false,
        reachable: false,
        mode: 'LOCAL_SIMULATION_FALLBACK',
        baseUrl: cfg.baseUrl,
        webhookUrl: cfg.webhookUrl,
        apiKeyConfigured: cfg.apiKeyConfigured,
        note: 'Set N8N_ENABLED=true in .env and start n8n (docker-compose up -d) to enable live external n8n orchestration.'
      };
    }

    const start = Date.now();
    try {
      const headers = {};
      if (process.env.N8N_API_KEY) {
        headers['X-N8N-API-KEY'] = process.env.N8N_API_KEY;
      }
      const res = await fetch(`${cfg.baseUrl}/healthz`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(Math.min(cfg.timeoutMs, 3000))
      });
      return {
        configured: true,
        enabled: true,
        reachable: res.ok,
        statusCode: res.status,
        latencyMs: Date.now() - start,
        mode: res.ok ? 'N8N_LIVE_CONNECTED' : 'N8N_DEGRADED',
        baseUrl: cfg.baseUrl,
        webhookUrl: cfg.webhookUrl,
        apiKeyConfigured: cfg.apiKeyConfigured
      };
    } catch (err) {
      return {
        configured: true,
        enabled: true,
        reachable: false,
        latencyMs: Date.now() - start,
        mode: 'LOCAL_FALLBACK_N8N_UNREACHABLE',
        error: err.message,
        baseUrl: cfg.baseUrl,
        webhookUrl: cfg.webhookUrl,
        apiKeyConfigured: cfg.apiKeyConfigured
      };
    }
  }

  async sendTelemetryToN8n(telemetry, triggerSource = 'node-red') {
    const cfg = this.getConfig();
    const start = Date.now();

    if (!cfg.enabled) {
      const rec = memoryManager.recordN8nExecution({
        workflowName: 'smartagri_sensor_ingestion',
        triggerSource,
        status: 'SIMULATED_LOCAL',
        durationMs: Date.now() - start,
        httpStatus: 200,
        summary: 'N8N_ENABLED=false; local Multi-Agent Coordinator executed pipeline directly.'
      });
      return { forwarded: false, reason: 'N8N_DISABLED_LOCAL_FALLBACK', execution: rec };
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (process.env.N8N_WEBHOOK_SECRET) {
        headers['x-smartagri-secret'] = process.env.N8N_WEBHOOK_SECRET;
      }
      if (process.env.N8N_API_KEY) {
        headers['X-N8N-API-KEY'] = process.env.N8N_API_KEY;
      }

      const res = await fetch(cfg.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          source: triggerSource,
          timestamp: new Date().toISOString(),
          telemetry
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs)
      });

      const bodyText = await res.text();
      let parsed = null;
      try {
        parsed = JSON.parse(bodyText);
      } catch (_err) {
        parsed = { raw: bodyText };
      }

      const rec = memoryManager.recordN8nExecution({
        workflowName: 'smartagri_sensor_ingestion',
        triggerSource,
        status: res.ok ? 'SUCCESS' : 'FAILED',
        durationMs: Date.now() - start,
        httpStatus: res.status,
        summary: res.ok
          ? `Forwarded ${telemetry.cropType} telemetry to n8n webhook`
          : `n8n webhook returned HTTP ${res.status}`,
        errorMessage: res.ok ? null : bodyText.slice(0, 200)
      });

      return { forwarded: res.ok, response: parsed, execution: rec };
    } catch (err) {
      const rec = memoryManager.recordN8nExecution({
        workflowName: 'smartagri_sensor_ingestion',
        triggerSource,
        status: 'FAILED_OFFLINE',
        durationMs: Date.now() - start,
        httpStatus: 0,
        summary: 'n8n unreachable; fell back safely to local Agentic Coordinator',
        errorMessage: err.message
      });
      return { forwarded: false, reason: 'N8N_UNREACHABLE', error: err.message, execution: rec };
    }
  }
}

module.exports = new N8nClient();
