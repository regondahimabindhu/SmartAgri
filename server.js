const http = require('http');
const express = require('express');
const path = require('path');
const RED = require('node-red');
const simulator = require('./lib/simulator');
const agenticEngine = require('./lib/agentic-engine');

const app = express();
app.use(express.json());

// Node-RED Configuration Settings
const settings = {
  httpAdminRoot: '/red',
  httpNodeRoot: '/api/nodered',
  userDir: path.join(__dirname, '.nodered'),
  flowFile: path.join(__dirname, 'flows.json'),
  functionGlobalContext: {
    simulator: simulator,
    agenticEngine: agenticEngine
  },
  logging: {
    console: {
      level: 'info',
      metrics: false,
      audit: false
    }
  }
};

// Create Express Server
const server = http.createServer(app);

// Initialize Node-RED runtime
RED.init(server, settings);

// Mount Node-RED admin editor & node routes
app.use(settings.httpAdminRoot, RED.httpAdmin);
app.use(settings.httpNodeRoot, RED.httpNode);

// Serve static frontend dashboard
app.use(express.static(path.join(__dirname, 'public')));

// Helper to execute an OODA cycle and apply actuation only if approved/autonomous
function runAgentCycleAndActuate(telemetryInput) {
  const telemetry = telemetryInput || simulator.getTelemetry({ record: false });
  const decision = agenticEngine.processCycle(telemetry);
  if (decision.executionStatus === 'EXECUTED' && decision.primaryAction !== 'IDLE') {
    const updatedTelemetry = simulator.applyActuation(
      decision.primaryAction,
      decision.actionMeta?.durationSec || 10,
      decision.actionMeta || {}
    );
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
    agentStatus: agenticEngine.getStatus()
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

// Application REST APIs
app.get('/api/telemetry', (req, res) => {
  res.json(simulator.getTelemetry({ record: false }));
});

app.patch('/api/telemetry', (req, res) => {
  const updated = simulator.updateTelemetryPatch(req.body || {});
  const { decision, telemetry } = runAgentCycleAndActuate(updated);
  res.json({ success: true, telemetry, decision, agentStatus: agenticEngine.getStatus() });
});

app.get('/api/agent/memory', (req, res) => {
  res.json({
    logs: agenticEngine.getMemoryHistory(),
    latestTelemetry: simulator.getTelemetry({ record: false }),
    agentStatus: agenticEngine.getStatus()
  });
});

app.post('/api/scenario', (req, res) => {
  const { scenario } = req.body || {};
  const injected = simulator.injectScenario(scenario);
  const { decision, telemetry } = runAgentCycleAndActuate(injected);
  res.json({ success: true, scenario, telemetry, decision, agentStatus: agenticEngine.getStatus() });
});

app.post('/api/agent/trigger', (req, res) => {
  const current = simulator.getTelemetry();
  const { decision, telemetry } = runAgentCycleAndActuate(current);
  res.json({ success: true, decision, telemetry, agentStatus: agenticEngine.getStatus() });
});

app.post('/api/crop', (req, res) => {
  const { cropName } = req.body || {};
  const updated = simulator.setCrop(cropName);
  const { decision, telemetry } = runAgentCycleAndActuate(updated);
  res.json({ success: true, cropName, telemetry, decision, agentStatus: agenticEngine.getStatus() });
});

app.post('/api/actuator', (req, res) => {
  const { action } = req.body || {};
  const telemetry = simulator.applyActuation(action);
  res.json({ success: true, action, telemetry });
});

app.post('/api/mode', (req, res) => {
  const { mode } = req.body || {};
  const status = agenticEngine.setMode(mode);
  res.json({ success: true, ...status });
});

app.post('/api/agent/approve', (req, res) => {
  const { approved } = req.body || {};
  const result = agenticEngine.resolveApproval(Boolean(approved), simulator);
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
    const header = 'timestamp,cropType,primaryAction,executionStatus,confidenceScore,droughtRisk,pestRisk,nutrientRisk,summary\n';
    const rows = logs.map((l) => [
      l.timestamp,
      `"${(l.cropType || '').replace(/"/g, '""')}"`,
      l.primaryAction,
      l.executionStatus,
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
    telemetry,
    agentStatus: agenticEngine.getStatus(),
    logs
  });
});

app.delete('/api/agent/memory', (req, res) => {
  agenticEngine.clearMemory();
  res.json({ success: true, message: 'Agent memory logs cleared.' });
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
    console.log(`=======================================================`);
    console.log(`🌱 Agentic AI Smart Agriculture Framework Running!`);
    console.log(`-------------------------------------------------------`);
    console.log(`🖥️  Web Dashboard UI:      http://localhost:${PORT}`);
    console.log(`🔄 Node-RED Flow Editor:  http://localhost:${PORT}/red`);
    console.log(`=======================================================`);
    RED.start();
  });
}

module.exports = { app, server, RED };
