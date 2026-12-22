const fs = require('fs');
const http = require('http');
const express = require('express');
const path = require('path');
const RED = require('node-red');

// Lightweight zero-dependency .env loader
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}
loadEnvFile();

const simulator = require('./lib/simulator');
const agenticEngine = require('./lib/agentic-engine');
const decisionValidator = require('./lib/decision-validator');
const memoryManager = require('./lib/memory-manager');
const n8nClient = require('./lib/n8n-client');

const app = express();
app.use(express.json({ limit: '1mb' }));

// Node-RED Configuration Settings
const settings = {
  httpAdminRoot: '/red',
  httpNodeRoot: '/api/nodered',
  userDir: path.join(__dirname, '.nodered'),
  flowFile: path.join(__dirname, 'flows.json'),
  functionGlobalContext: {
    simulator,
    agenticEngine,
    decisionValidator,
    memoryManager,
    n8nClient
  },
  logging: {
    console: {
      level: 'info',
      metrics: false,
      audit: false
    }
  }
};

const server = http.createServer(app);
RED.init(server, settings);

app.use(settings.httpAdminRoot, RED.httpAdmin);

// Node-RED Validated Actuator Authority Bridge (before RED.httpNode for Express 5 compatibility)
app.post('/api/nodered/actuate', (req, res) => {
  const body = req.body || {};
  const action = body.action || 'IDLE';
  const meta = body.actionMeta || {};
  const telemetry = simulator.getTelemetry({ record: false });

  if (action !== 'EMERGENCY_STOP' && action !== 'CLEAR_EMERGENCY_STOP' && action !== 'STOP_IRRIGATION' && action !== 'STOP_FERTIGATION' && action !== 'STOP_BIOSHIELD') {
    const v = decisionValidator.validateDecision({
      primaryAction: action,
      actionMeta: meta,
      telemetry,
      mode: 'autonomous',
      bypassDuplicateCheck: Boolean(body.approvedByOperator)
    });
    if (v.blocked) {
      return res.status(409).json({ executed: false, simulationMode: true, blockedReason: v.blockReason, validation: v });
    }
    if (v.requiresHumanApproval && !body.approvedByOperator) {
      return res.status(202).json({ executed: false, simulationMode: true, awaitingApproval: true, validation: v });
    }
  }

  const updated = simulator.applyActuation(action, meta.durationSec || 10, meta);
  decisionValidator.markExecuted(action);
  memoryManager.recordAudit({
    actor: 'Node-RED',
    eventType: 'ACTUATOR_AUTHORITY',
    action,
    status: 'EXECUTED_SIMULATED',
    details: { source: body.source || 'http', durationSec: meta.durationSec || 10 }
  });

  simulator.emit('nodered:actuate', {
    primaryAction: action,
    executionStatus: 'EXECUTED',
    simulationMode: true,
    telemetry: updated
  });

  return res.json({ executed: true, simulationMode: true, action, telemetry: updated });
});

app.use(settings.httpNodeRoot, RED.httpNode);
app.use(express.static(path.join(__dirname, 'public')));

// Optional API key authentication when SMARTAGRI_API_KEY is configured in .env
function requireApiKeyIfConfigured(req, res, next) {
  const expected = process.env.SMARTAGRI_API_KEY;
  if (!expected) return next();
  const headerKey = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (headerKey === expected) return next();
  return res.status(401).json({ success: false, error: 'Unauthorized: invalid or missing API key' });
}

// Helper to run Coordinator OODA cycle and apply simulated actuation if validated & approved
function runAgentCycleAndActuate(telemetryInput, options = {}) {
  const telemetry = telemetryInput || simulator.getTelemetry({ record: false });
  const decision = agenticEngine.processCycle(telemetry, options);
  if (decision.executionStatus === 'EXECUTED' && decision.primaryAction !== 'IDLE') {
    const beforeMoisture = telemetry.soilMoisture;
    const updatedTelemetry = simulator.applyActuation(
      decision.primaryAction,
      decision.actionMeta?.durationSec || 10,
      decision.actionMeta || {}
    );
    decision.actuatorResult = {
      simulationMode: true,
      authority: 'Node-RED / Simulator',
      pumpStatus: updatedTelemetry.pumpStatus,
      valveStatus: updatedTelemetry.valveStatus,
      fertigationPump: updatedTelemetry.fertigationPump,
      bioShieldStatus: updatedTelemetry.bioShieldStatus
    };
    memoryManager.updateDecision(decision);
    if (decision.primaryAction === 'START_IRRIGATION') {
      memoryManager.recordOutcomeFeedback({
        cropType: updatedTelemetry.cropType,
        action: decision.primaryAction,
        moistureBefore: beforeMoisture,
        moistureAfter: updatedTelemetry.soilMoisture,
        targetMoisture: updatedTelemetry.cropProfile?.targetMoisture
      });
    }
    return { decision, telemetry: updatedTelemetry };
  }
  return { decision, telemetry };
}

// Server-Sent Events (SSE) Real-Time Stream
const sseClients = new Set();

function buildFullPayload() {
  return {
    telemetry: simulator.getTelemetry({ record: false }),
    logs: agenticEngine.getMemoryHistory(),
    agentStatus: agenticEngine.getStatus(),
    recommendations: agenticEngine.getRecommendations(),
    n8nExecutions: memoryManager.getN8nExecutions(15),
    auditLogs: memoryManager.getAuditLogs(20)
  };
}

function broadcastState(eventName = 'state') {
  if (sseClients.size === 0) return;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(buildFullPayload())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch (_err) {
      sseClients.delete(res);
    }
  }
}

simulator.on('change', () => broadcastState('state'));
agenticEngine.on('change', () => broadcastState('state'));

app.get('/api/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  sseClients.add(res);
  res.write(`event: state\ndata: ${JSON.stringify(buildFullPayload())}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch (_err) {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Existing Core REST APIs (Preserved)
app.get('/api/telemetry', (req, res) => {
  res.json(simulator.getTelemetry({ record: false }));
});

app.patch('/api/telemetry', (req, res) => {
  const updated = simulator.updateTelemetryPatch(req.body || {});
  const { decision, telemetry } = runAgentCycleAndActuate(updated, { source: 'dashboard-slider', bypassDuplicateCheck: true });
  res.json({ success: true, telemetry, decision, agentStatus: agenticEngine.getStatus() });
});

app.get('/api/agent/memory', (req, res) => {
  res.json({
    logs: agenticEngine.getMemoryHistory(),
    latestTelemetry: simulator.getTelemetry({ record: false }),
    agentStatus: agenticEngine.getStatus(),
    n8nExecutions: memoryManager.getN8nExecutions(20),
    auditLogs: memoryManager.getAuditLogs(30)
  });
});

app.post('/api/scenario', (req, res) => {
  const { scenario } = req.body || {};
  decisionValidator.resetCooldowns();
  const injected = simulator.injectScenario(scenario);
  const { decision, telemetry } = runAgentCycleAndActuate(injected, { source: 'scenario-injector', bypassDuplicateCheck: true });
  n8nClient.sendTelemetryToN8n(telemetry, `scenario:${scenario}`).catch(() => { });
  res.json({ success: true, scenario, telemetry, decision, agentStatus: agenticEngine.getStatus() });
});

app.post('/api/agent/trigger', async (req, res) => {
  await agenticEngine.syncExternalWeatherIfConfigured(simulator);
  const current = simulator.getTelemetry();
  const { decision, telemetry } = runAgentCycleAndActuate(current, { source: 'manual-trigger', bypassDuplicateCheck: true });
  const n8nResult = await n8nClient.sendTelemetryToN8n(telemetry, 'manual-trigger');
  res.json({ success: true, decision, telemetry, n8nResult, agentStatus: agenticEngine.getStatus() });
});

app.post('/api/crop', (req, res) => {
  const { cropName } = req.body || {};
  decisionValidator.resetCooldowns();
  const updated = simulator.setCrop(cropName);
  const { decision, telemetry } = runAgentCycleAndActuate(updated, { source: 'crop-switch', bypassDuplicateCheck: true });
  res.json({ success: true, cropName, telemetry, decision, agentStatus: agenticEngine.getStatus() });
});

app.post('/api/actuator', (req, res) => {
  const { action } = req.body || {};
  if (!action || typeof action !== 'string') {
    return res.status(400).json({ success: false, error: 'Invalid actuator action' });
  }
  const telemetry = simulator.applyActuation(action);
  memoryManager.recordAudit({
    actor: 'OperatorOverride',
    eventType: 'MANUAL_ACTUATOR',
    action,
    status: 'EXECUTED_SIMULATED',
    details: { simulationMode: true }
  });
  res.json({ success: true, simulationMode: true, action, telemetry });
});

app.post('/api/mode', (req, res) => {
  const { mode } = req.body || {};
  const status = agenticEngine.setMode(mode);
  res.json({ success: true, ...status });
});

app.post('/api/agent/approve', (req, res) => {
  const { approved, note } = req.body || {};
  const result = agenticEngine.resolveApproval(Boolean(approved), simulator, note || '');
  res.json(result);
});

app.post('/api/agent/chat', async (req, res) => {
  const { question } = req.body || {};
  const telemetry = simulator.getTelemetry({ record: false });
  const reply = await agenticEngine.answerQuery(question, telemetry);
  res.json({ success: true, ...reply });
});

app.get('/api/export', (req, res) => {
  const format = (req.query.format || 'json').toLowerCase();
  const logs = agenticEngine.getMemoryHistory();
  const telemetry = simulator.getTelemetry({ record: false });

  if (format === 'csv') {
    const header = 'timestamp,cropType,primaryAction,executionStatus,approvalStatus,confidenceScore,droughtRisk,pestRisk,nutrientRisk,summary\n';
    const rows = logs.map((l) => [
      l.timestamp,
      `"${(l.cropType || '').replace(/"/g, '""')}"`,
      l.primaryAction,
      l.executionStatus,
      l.approvalStatus || '',
      l.confidenceScore,
      l.riskScores?.droughtRisk ?? '',
      l.riskScores?.pestRisk ?? '',
      l.riskScores?.nutrientRisk ?? '',
      `"${(l.summary || '').replace(/"/g, '""')}"`
    ].join(','));
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="smartagri-audit-log.csv"');
    return res.send(header + rows.join('\n'));
  }

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="smartagri-audit-report.json"');
  return res.json({
    exportedAt: new Date().toISOString(),
    simulationMode: true,
    telemetry,
    agentStatus: agenticEngine.getStatus(),
    n8nExecutions: memoryManager.getN8nExecutions(30),
    auditLogs: memoryManager.getAuditLogs(50),
    logs
  });
});

app.delete('/api/agent/memory', (req, res) => {
  agenticEngine.clearMemory();
  res.json({ success: true, message: 'Agent decision history cleared.' });
});

// =====================================================================
// n8n + Multi-Agent + Safety Integration Endpoints (Section 7)
// =====================================================================

// 1. Send / ingest telemetry into n8n orchestration pipeline
app.post('/api/n8n/telemetry', async (req, res) => {
  try {
    const body = req.body || {};
    const incoming = body.telemetry && typeof body.telemetry === 'object' ? body.telemetry : body;
    let telemetry;
    if (incoming.soilMoisture !== undefined || incoming.ambientTemp !== undefined || incoming.humidity !== undefined || incoming.npk) {
      telemetry = simulator.updateTelemetryPatch({
        soilMoisture: incoming.soilMoisture,
        soilTemp: incoming.soilTemp,
        ambientTemp: incoming.ambientTemp,
        humidity: incoming.humidity,
        rainProbability: incoming.weatherForecast?.rainProbability ?? incoming.rainProbability,
        hoursToRain: incoming.weatherForecast?.hoursToRain ?? incoming.hoursToRain,
        nitrogen: incoming.npk?.nitrogen ?? incoming.nitrogen,
        phosphorus: incoming.npk?.phosphorus ?? incoming.phosphorus,
        potassium: incoming.npk?.potassium ?? incoming.potassium
      });
    } else {
      telemetry = simulator.getTelemetry({ record: false });
    }

    const n8nResult = await n8nClient.sendTelemetryToN8n(telemetry, body.source || 'api-n8n-telemetry');

    // If n8n successfully handled orchestration and returned or posted a decision, avoid double-actuating locally
    if (n8nResult.forwarded && n8nResult.response && n8nResult.response.decision) {
      return res.json({
        success: true,
        simulationMode: true,
        n8n: n8nResult,
        decision: n8nResult.response.decision,
        telemetry: n8nResult.response.telemetry || simulator.getTelemetry({ record: false })
      });
    }

    const { decision, telemetry: finalTelemetry } = runAgentCycleAndActuate(telemetry, {
      source: n8nResult.forwarded ? 'n8n-bridge' : 'local-fallback',
      bypassDuplicateCheck: true
    });

    res.json({
      success: true,
      simulationMode: true,
      n8n: n8nResult,
      decision,
      telemetry: finalTelemetry
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 2. Receive structured AI decision from n8n Orchestrator & route through Safety Validator -> Node-RED
app.post('/api/n8n/decision', requireApiKeyIfConfigured, (req, res) => {
  const payload = req.body || {};
  if (!payload.primaryAction || typeof payload.primaryAction !== 'string') {
    return res.status(400).json({ success: false, error: 'primaryAction is required' });
  }

  const telemetry = simulator.getTelemetry({ record: false });
  const decision = agenticEngine.ingestExternalN8nDecision(payload, telemetry);
  let updatedTelemetry = telemetry;

  if (decision.executionStatus === 'EXECUTED' && decision.primaryAction !== 'IDLE') {
    updatedTelemetry = simulator.applyActuation(
      decision.primaryAction,
      decision.actionMeta?.durationSec || 10,
      decision.actionMeta || {}
    );
    decision.actuatorResult = {
      simulationMode: true,
      authority: 'Node-RED',
      pumpStatus: updatedTelemetry.pumpStatus,
      valveStatus: updatedTelemetry.valveStatus,
      fertigationPump: updatedTelemetry.fertigationPump,
      bioShieldStatus: updatedTelemetry.bioShieldStatus
    };
    memoryManager.updateDecision(decision);
    memoryManager.recordAudit({
      actor: 'Node-RED',
      eventType: 'ACTUATOR_AUTHORITY',
      action: decision.primaryAction,
      status: 'EXECUTED_SIMULATED',
      details: { source: 'n8n-decision', decisionId: decision.id }
    });
    simulator.emit('nodered:actuate', {
      primaryAction: decision.primaryAction,
      executionStatus: 'EXECUTED',
      simulationMode: true,
      telemetry: updatedTelemetry
    });
  }

  res.json({
    success: true,
    simulationMode: true,
    decision,
    telemetry: updatedTelemetry
  });
});

// 3. Retrieve n8n integration status & workflow health
app.get('/api/n8n/status', async (_req, res) => {
  const health = await n8nClient.checkHealth();
  res.json({
    success: true,
    simulationMode: true,
    n8n: health,
    safety: decisionValidator.getSafetyStatus(),
    storageBackend: memoryManager.backend,
    recentExecutionsCount: memoryManager.getN8nExecutions(50).length
  });
});

// 4. Retrieve n8n workflow execution logs
app.get('/api/n8n/executions', (_req, res) => {
  res.json({
    success: true,
    executions: memoryManager.getN8nExecutions(40)
  });
});

// 5. Handle human approval from n8n / Dashboard
app.post('/api/n8n/approval', requireApiKeyIfConfigured, (req, res) => {
  const { approved, note } = req.body || {};
  if (typeof approved !== 'boolean') {
    return res.status(400).json({ success: false, error: 'Boolean approved field is required' });
  }
  const result = agenticEngine.resolveApproval(approved, simulator, note || 'n8n-approval-endpoint');
  if (!result.success) {
    return res.status(404).json(result);
  }
  if (approved && result.decision) {
    simulator.emit('nodered:actuate', {
      primaryAction: result.decision.primaryAction,
      executionStatus: 'APPROVED_AND_EXECUTED',
      simulationMode: true,
      telemetry: result.telemetry
    });
  }
  memoryManager.recordN8nExecution({
    workflowName: 'smartagri_human_approval',
    triggerSource: 'human-approval-api',
    status: approved ? 'APPROVED_EXECUTED' : 'REJECTED',
    httpStatus: 200,
    summary: `Operator ${approved ? 'approved' : 'rejected'} ${result.decision?.primaryAction || 'action'}`
  });
  return res.json({ ...result, simulationMode: true });
});

// 6. Structured recommendations from all 6 specialized AI agents
app.get('/api/agent/recommendations', (_req, res) => {
  res.json({
    success: true,
    ...agenticEngine.getRecommendations(),
    auditLogs: memoryManager.getAuditLogs(20)
  });
});

// 7. Feedback learning & safety emergency stop endpoints
app.post('/api/agent/feedback', (req, res) => {
  const { cropType, action, moistureBefore, moistureAfter, targetMoisture } = req.body || {};
  const telemetry = simulator.getTelemetry({ record: false });
  const record = memoryManager.recordOutcomeFeedback({
    cropType: cropType || telemetry.cropType,
    action: action || 'START_IRRIGATION',
    moistureBefore,
    moistureAfter,
    targetMoisture: targetMoisture || telemetry.cropProfile?.targetMoisture
  });
  if (!record) {
    return res.status(400).json({ success: false, error: 'moistureBefore and moistureAfter numbers are required' });
  }
  broadcastState('state');
  return res.json({ success: true, feedback: record, summary: memoryManager.getFeedbackSummary() });
});

app.post('/api/safety/emergency-stop', requireApiKeyIfConfigured, (_req, res) => {
  decisionValidator.setEmergencyStop(true);
  agenticEngine.pendingApproval = null;
  const telemetry = simulator.applyActuation('EMERGENCY_STOP');
  memoryManager.recordAudit({
    actor: 'SafetyController',
    eventType: 'EMERGENCY_SHUTDOWN',
    action: 'EMERGENCY_STOP',
    status: 'LOCKED',
    details: { simulationMode: true }
  });
  broadcastState('state');
  res.json({ success: true, simulationMode: true, emergencyStopActive: true, telemetry });
});

app.post('/api/safety/reset', requireApiKeyIfConfigured, (_req, res) => {
  decisionValidator.setEmergencyStop(false);
  const telemetry = simulator.applyActuation('CLEAR_EMERGENCY_STOP');
  memoryManager.recordAudit({
    actor: 'SafetyController',
    eventType: 'EMERGENCY_RESET',
    action: 'CLEAR_EMERGENCY_STOP',
    status: 'UNLOCKED',
    details: { simulationMode: true }
  });
  broadcastState('state');
  res.json({ success: true, simulationMode: true, emergencyStopActive: false, telemetry });
});

// Default fallback to index.html
app.use((req, res, next) => {
  if (req.path.startsWith('/red') || req.path.startsWith('/api')) {
    return next();
  }
  if (req.method === 'GET') {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  next();
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  server.listen(PORT, () => {
    console.log('=======================================================');
    console.log('🌱 SmartAgri: Agentic AI + Node-RED + n8n Framework');
    console.log('-------------------------------------------------------');
    console.log(`🖥️  AI Control Dashboard:  http://localhost:${PORT}`);
    console.log(`🔴 Node-RED Flow Editor:  http://localhost:${PORT}/red`);
    console.log(`💾 Memory Storage:        ${memoryManager.backend.toUpperCase()}`);
    console.log(`⚙️  Simulation Mode:       ${simulator.state.simulationMode ? 'ENABLED' : 'HARDWARE'}`);
    console.log('=======================================================');
    RED.start();
  });
}

module.exports = { app, server, RED };
