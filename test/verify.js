const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { server, RED } = require('../server');

async function run() {
  await new Promise((resolve) => server.listen(0, resolve));
  await RED.start();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const get = (p) => fetch(base + p).then((r) => r.json());
  const post = (p, body) =>
    fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then((r) => r.json());
  const patch = (p, body) =>
    fetch(base + p, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then((r) => r.json());

  try {
    // 1. Verify all 9 n8n workflow JSON files parse cleanly
    const wfDir = path.join(__dirname, '..', 'n8n', 'workflows');
    const expectedWf = [
      'smartagri_sensor_ingestion.json',
      'smartagri_ai_orchestrator.json',
      'smartagri_irrigation_agent.json',
      'smartagri_weather_intelligence.json',
      'smartagri_crop_health_agent.json',
      'smartagri_fertilizer_agent.json',
      'smartagri_human_approval.json',
      'smartagri_alert_notification.json',
      'smartagri_feedback_learning.json'
    ];
    for (const file of expectedWf) {
      const parsed = JSON.parse(fs.readFileSync(path.join(wfDir, file), 'utf8'));
      assert(Array.isArray(parsed.nodes) && parsed.nodes.length >= 2, `${file} invalid nodes`);
    }

    // 2. Dashboard HTML check
    const html = await fetch(`${base}/`).then((r) => r.text());
    assert(html.includes('Specialized AI Agents Status'), 'Dashboard missing 6-agent panel');
    assert(html.includes('n8n Workflow Execution Monitor'), 'Dashboard missing n8n monitor');

    // 3. Example scenario from spec: 22% moisture, 36C, 75% humidity, 10% rain, Tomato
    let res = await post('/api/scenario', { scenario: 'drought' });
    assert.strictEqual(res.decision.primaryAction, 'START_IRRIGATION');
    assert.strictEqual(res.decision.executionStatus, 'EXECUTED');
    assert(res.decision.agentReports.soilMonitoring, 'Missing soilMonitoring agent report');
    assert(res.decision.agentReports.weatherIntelligence, 'Missing weatherIntelligence agent report');
    assert(res.decision.agentReports.irrigationOptimization, 'Missing irrigationOptimization agent report');
    assert(res.decision.agentReports.cropHealth, 'Missing cropHealth agent report');
    assert(res.decision.agentReports.fertilizerRecommendation, 'Missing fertilizerRecommendation agent report');
    assert(res.decision.agentReports.decisionCoordinator, 'Missing decisionCoordinator agent report');
    assert.strictEqual(res.telemetry.simulationMode, true);

    // 4. Rain approaching conflict resolution
    res = await post('/api/scenario', { scenario: 'rain_approaching' });
    assert.strictEqual(res.decision.primaryAction, 'DELAY_IRRIGATION_RAIN');
    assert(res.decision.conflictsResolved.length > 0, 'Expected conflict resolution note');

    // 5. High humidity fungal risk + non-diagnostic disclaimer
    res = await post('/api/scenario', { scenario: 'pest_outbreak' });
    assert.strictEqual(res.decision.primaryAction, 'TRIGGER_BIOSHIELD');
    assert(
      res.decision.agentReports.cropHealth.diagnosticDisclaimer.includes('do not confirm'),
      'Crop Health Agent must not claim sensors confirm disease'
    );

    // 6. Individual N, P, K deficiencies -> always require human approval
    for (const sc of ['nitrogen_deficiency', 'phosphorus_deficiency', 'potassium_deficiency', 'npk_deficiency']) {
      res = await post('/api/scenario', { scenario: sc });
      assert.strictEqual(res.decision.primaryAction, 'START_FERTIGATION', `${sc} should propose START_FERTIGATION`);
      assert.strictEqual(res.decision.executionStatus, 'AWAITING_APPROVAL', `${sc} must require human approval`);
      assert.strictEqual(res.telemetry.fertigationPump, 'OFF', 'Fertigation pump must stay OFF until approved');
    }
    const approved = await post('/api/n8n/approval', { approved: true, note: 'Test approval' });
    assert.strictEqual(approved.success, true);
    assert.strictEqual(approved.telemetry.fertigationPump, 'ON');

    // 7. Heat stress scenario
    res = await post('/api/scenario', { scenario: 'heat_stress' });
    assert.strictEqual(res.decision.agentReports.cropHealth.heatStress, true);

    // 8. Sensor failure safety block
    res = await post('/api/scenario', { scenario: 'sensor_failure' });
    assert.strictEqual(res.decision.executionStatus, 'SENSOR_FAULT_SAFE_HOLD');
    assert.strictEqual(res.telemetry.pumpStatus, 'OFF');

    // 9. Reset to normal & verify n8n endpoints + Node-RED /api/nodered/actuate
    await post('/api/scenario', { scenario: 'normal' });
    const n8nStatus = await get('/api/n8n/status');
    assert.strictEqual(n8nStatus.success, true);
    assert.strictEqual(n8nStatus.simulationMode, true);

    const n8nTel = await post('/api/n8n/telemetry', { source: 'test-suite' });
    assert.strictEqual(n8nTel.success, true);

    const n8nDec = await post('/api/n8n/decision', {
      primaryAction: 'START_IRRIGATION',
      actionMeta: { durationSec: 500 },
      summary: 'n8n test clamped duration',
      bypassDuplicateCheck: true
    });
    assert.strictEqual(n8nDec.decision.executionStatus, 'EXECUTED');
    assert(n8nDec.decision.actionMeta.durationSec <= 90, 'Validator must clamp excessive duration');

    const nrAct = await post('/api/nodered/actuate', { action: 'STOP_IRRIGATION', source: 'test-suite' });
    assert.strictEqual(nrAct.executed, true);
    assert.strictEqual(nrAct.telemetry.pumpStatus, 'OFF');

    // 10. Emergency stop & reset
    const estop = await post('/api/safety/emergency-stop', {});
    assert.strictEqual(estop.emergencyStopActive, true);
    const blocked = await post('/api/n8n/decision', { primaryAction: 'START_IRRIGATION', bypassDuplicateCheck: true });
    assert.strictEqual(blocked.decision.executionStatus, 'EMERGENCY_SHUTDOWN_ACTIVE');
    const reset = await post('/api/safety/reset', {});
    assert.strictEqual(reset.emergencyStopActive, false);

    // 11. Recommendations, feedback, executions, and memory
    const recs = await get('/api/agent/recommendations');
    assert.strictEqual(recs.success, true);
    const execs = await get('/api/n8n/executions');
    assert(execs.executions.length >= 1, 'Expected recorded n8n executions');
    const fb = await post('/api/agent/feedback', { moistureBefore: 30, moistureAfter: 50, targetMoisture: 50 });
    assert.strictEqual(fb.success, true);

    // 12. Slider patch
    const patched = await patch('/api/telemetry', { soilMoisture: 52, ambientTemp: 25, humidity: 58, rainProbability: 10 });
    assert.strictEqual(patched.telemetry.soilMoisture, 52);

    // 13. Duplicate command guard + API key auth enforcement + export + SSE
    const dup1 = await post('/api/n8n/decision', {
      primaryAction: 'START_IRRIGATION',
      actionMeta: { durationSec: 15 },
      bypassDuplicateCheck: false
    });
    assert.strictEqual(dup1.decision.executionStatus, 'EXECUTED');
    const dup2 = await post('/api/n8n/decision', {
      primaryAction: 'START_IRRIGATION',
      actionMeta: { durationSec: 15 },
      bypassDuplicateCheck: false
    });
    assert.strictEqual(dup2.decision.executionStatus, 'DUPLICATE_COMMAND_SUPPRESSED');

    process.env.SMARTAGRI_API_KEY = 'test-secret-key';
    const unauthRes = await fetch(base + '/api/safety/emergency-stop', { method: 'POST' });
    assert.strictEqual(unauthRes.status, 401, 'Expected 401 when SMARTAGRI_API_KEY is configured and missing');
    const authRes = await fetch(base + '/api/safety/emergency-stop', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-key' }
    });
    assert.strictEqual(authRes.status, 200);
    await fetch(base + '/api/safety/reset', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-key' }
    });
    delete process.env.SMARTAGRI_API_KEY;

    const csv = await fetch(base + '/api/export?format=csv').then((r) => r.text());
    assert(csv.includes('timestamp,cropType,primaryAction,executionStatus'), 'CSV header mismatch');

    const sseCtrl = new AbortController();
    const sseRes = await fetch(base + '/api/stream', { signal: sseCtrl.signal });
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    assert(sseText.includes('event: state'), 'SSE stream must emit initial state');
    sseCtrl.abort();

    // 14. Reservoir dry-run protection check
    await patch('/api/telemetry', { waterReservoirLevel: 8, soilMoisture: 20, rainProbability: 5 });
    const dryRun = await post('/api/n8n/decision', {
      primaryAction: 'START_IRRIGATION',
      actionMeta: { durationSec: 15 },
      bypassDuplicateCheck: true
    });
    assert.strictEqual(dryRun.decision.executionStatus, 'RESERVOIR_LOW_SAFE_HOLD');
    await patch('/api/telemetry', { waterReservoirLevel: 85, soilMoisture: 45 });

    // 15. Verify orchestrator workflow includes Merge node & 6-agent reports populated on n8n decision
    const orchJson = JSON.parse(fs.readFileSync(path.join(wfDir, 'smartagri_ai_orchestrator.json'), 'utf8'));
    assert(orchJson.nodes.some((n) => n.type === 'n8n-nodes-base.merge'), 'Orchestrator must include Merge node');
    assert(dryRun.decision.agentReports.soilMonitoring, 'n8n decision should include populated 6-agent reports');

    console.log('ALL 15 SMARTAGRI + NODE-RED + N8N INTEGRATION TESTS PASSED!');
  } finally {
    await RED.stop().catch(() => {});
    server.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
