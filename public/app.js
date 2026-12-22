// Client Dashboard Logic for SmartAgri (Agentic AI + Node-RED + n8n)

let latestState = {
  telemetry: null,
  logs: [],
  agentStatus: { mode: 'autonomous', pendingApproval: null },
  n8nExecutions: []
};
let lastAnimatedDecisionId = null;
let sliderDebounceTimer = null;
let expandedTools = new Set();

function applyFullState(payload) {
  if (!payload) return;
  if (payload.telemetry) {
    latestState.telemetry = payload.telemetry;
    updateTelemetryUI(payload.telemetry);
    updateDigitalTwin(payload.telemetry);
    drawTelemetryChart(payload.telemetry);
    syncSlidersWithTelemetry(payload.telemetry);
  }
  if (payload.logs) {
    latestState.logs = payload.logs;
    updateLogsUI(payload.logs);
    if (payload.logs[0]) {
      updateRiskSummary(payload.logs[0]);
      updateSpecializedAgentsUI(payload.logs[0]);
      updateRecommendationsUI(payload.logs[0]);
      if (payload.logs[0].id !== lastAnimatedDecisionId) {
        lastAnimatedDecisionId = payload.logs[0].id;
        animateOodaPipeline(payload.logs[0]);
      }
    }
  }
  if (payload.agentStatus) {
    latestState.agentStatus = payload.agentStatus;
    updateModeAndApprovalUI(payload.agentStatus);
  }
  if (payload.n8nExecutions) {
    latestState.n8nExecutions = payload.n8nExecutions;
    updateN8nExecutionsUI(payload.n8nExecutions);
  }
  if (payload.auditLogs) {
    updateAuditLogsUI(payload.auditLogs);
  }
}

async function fetchInitialState() {
  try {
    const [memRes, n8nRes] = await Promise.all([
      fetch('/api/agent/memory'),
      fetch('/api/n8n/status')
    ]);
    const data = await memRes.json();
    const n8nData = await n8nRes.json();
    applyFullState({
      telemetry: data.latestTelemetry,
      logs: data.logs,
      agentStatus: data.agentStatus,
      n8nExecutions: data.n8nExecutions,
      auditLogs: data.auditLogs
    });
    updateN8nStatusUI(n8nData);
  } catch (err) {
    console.error('Failed initial fetch:', err);
  }
}

async function refreshN8nStatus() {
  try {
    const [statusRes, execRes] = await Promise.all([
      fetch('/api/n8n/status'),
      fetch('/api/n8n/executions')
    ]);
    const statusData = await statusRes.json();
    const execData = await execRes.json();
    updateN8nStatusUI(statusData);
    if (execData.executions) updateN8nExecutionsUI(execData.executions);
  } catch (err) {
    console.error('Failed n8n status refresh:', err);
  }
}

function updateN8nStatusUI(data) {
  if (!data || !data.n8n) return;
  const n = data.n8n;
  const pill = document.getElementById('n8n-status-pill');
  const detail = document.getElementById('n8n-status-detail');
  if (pill) {
    if (n.reachable) {
      pill.innerText = 'n8n Connected';
      pill.className = 'status-pill pill-green';
    } else if (n.enabled) {
      pill.innerText = 'n8n Unreachable (Fallback)';
      pill.className = 'status-pill pill-red';
    } else {
      pill.innerText = 'Local Orchestration';
      pill.className = 'status-pill pill-amber';
    }
  }
  if (detail) {
    detail.innerText = n.reachable
      ? `Connected to ${n.baseUrl} (${n.latencyMs}ms) | Storage: ${(data.storageBackend || 'sqlite').toUpperCase()}`
      : `${n.note || 'n8n offline; local 6-agent fallback active.'} | Storage: ${(data.storageBackend || 'sqlite').toUpperCase()}`;
  }
  const backendBadge = document.getElementById('storage-backend-badge');
  if (backendBadge && data.storageBackend) {
    backendBadge.innerText = `${data.storageBackend.toUpperCase()} Persistent Memory`;
  }
}

function updateN8nExecutionsUI(executions) {
  const box = document.getElementById('n8n-exec-list');
  if (!box) return;
  if (!executions || executions.length === 0) {
    box.innerHTML = '<div style="font-size:11.5px;color:var(--text-muted);">No workflow executions recorded yet.</div>';
    return;
  }
  box.innerHTML = executions.slice(0, 8).map((ex) => {
    const cls = ex.status === 'SUCCESS' || ex.status === 'APPROVED_EXECUTED'
      ? 'pill-green'
      : ex.status.includes('FAIL') || ex.status === 'REJECTED' || ex.status.includes('BLOCKED')
        ? 'pill-red'
        : 'pill-amber';
    return `
      <div class="n8n-exec-item">
        <div class="n8n-exec-top">
          <b>${escapeHtml(ex.workflowName)}</b>
          <span class="status-pill ${cls}">${escapeHtml(ex.status)}</span>
        </div>
        <div style="color:var(--text-muted);">${new Date(ex.timestamp).toLocaleTimeString()} · ${escapeHtml(ex.summary || ex.triggerSource)}</div>
      </div>
    `;
  }).join('');
}

function updateSpecializedAgentsUI(decision) {
  const grid = document.getElementById('specialized-agents-grid');
  if (!grid || !decision || !decision.agentReports) return;
  const r = decision.agentReports;
  const cards = [
    { title: 'Soil Monitoring', data: r.soilMonitoring },
    { title: 'Weather Intelligence', data: r.weatherIntelligence },
    { title: 'Irrigation Optimizer', data: r.irrigationOptimization },
    { title: 'Crop Health', data: r.cropHealth },
    { title: 'Fertilizer Advisor', data: r.fertilizerRecommendation },
    { title: 'Decision Coordinator', data: r.decisionCoordinator }
  ];

  grid.innerHTML = cards.map((c) => {
    const d = c.data || {};
    const st = d.status || 'NOMINAL';
    const cls = (st === 'ALERT' || st === 'FAULT' || st === 'BLOCKED')
      ? 'pill-red'
      : (st === 'WARNING' || st === 'ADVISORY' || st === 'PENDING_APPROVAL' || st === 'ACTION_RECOMMENDED' || st === 'CONSERVATION_DELAY')
        ? 'pill-amber'
        : (st === 'EXECUTED')
          ? 'pill-blue'
          : 'pill-green';
    return `
      <div class="agent-mini-card">
        <div class="agent-mini-head">
          <b>${escapeHtml(c.title)}</b>
          <span class="status-pill ${cls}">${escapeHtml(st)}</span>
        </div>
        <p>${escapeHtml(d.summary || 'Nominal')}</p>
      </div>
    `;
  }).join('');

  const coordPill = document.getElementById('coordinator-status-pill');
  if (coordPill) {
    coordPill.innerText = `${decision.primaryAction} (${(decision.confidenceScore * 100).toFixed(0)}%)`;
  }
}

function updateRecommendationsUI(decision) {
  if (!decision || !decision.agentReports) return;
  const r = decision.agentReports;
  const irr = r.irrigationOptimization || {};
  const wth = r.weatherIntelligence || {};
  const hlth = r.cropHealth || {};
  const fert = r.fertilizerRecommendation || {};

  document.getElementById('rec-irrigation').innerText = irr.summary || 'Moisture nominal.';
  document.getElementById('rec-weather').innerText = wth.summary || 'Weather clear.';
  document.getElementById('rec-health').innerText = hlth.suspectedCondition && hlth.suspectedCondition !== 'None'
    ? `${hlth.suspectedCondition} (${hlth.riskLevel}) — ${hlth.actionRequired}`
    : 'Low environmental fungal/heat risk.';
  document.getElementById('rec-health-disclaimer').innerText =
    hlth.diagnosticDisclaimer || 'Environmental sensor readings indicate risk only and do not confirm plant disease.';
  document.getElementById('rec-fertilizer').innerText = fert.summary || 'NPK balanced.';

  const badge = document.getElementById('rec-conflict-badge');
  if (badge) {
    badge.innerText = decision.conflictsResolved && decision.conflictsResolved.length
      ? `Conflict Resolved: ${decision.conflictsResolved[0]}`
      : 'No active goal conflicts';
  }
}

function connectSSE() {
  const badgeText = document.getElementById('sse-status-text');
  const dot = document.getElementById('sse-pulse-dot');
  const evtSource = new EventSource('/api/stream');

  evtSource.addEventListener('state', (event) => {
    try {
      const payload = JSON.parse(event.data);
      applyFullState(payload);
      if (badgeText) badgeText.innerText = 'OODA Stream Live';
      if (dot) dot.style.background = 'var(--accent-green)';
    } catch (err) {
      console.error('Failed to parse SSE state:', err);
    }
  });

  evtSource.onerror = () => {
    if (badgeText) badgeText.innerText = 'Reconnecting...';
    if (dot) dot.style.background = 'var(--accent-amber)';
  };
}

function animateOodaPipeline(decision) {
  const stages = [1, 2, 3, 4, 5].map((n) => document.getElementById(`ooda-step-${n}`));
  stages.forEach((el) => el && el.classList.remove('active'));
  const actSub = document.getElementById('ooda-act-sub');
  if (actSub && decision) {
    actSub.innerText = `${decision.primaryAction} (${decision.executionStatus || 'EXECUTED'})`;
  }
  stages.forEach((el, idx) => {
    if (!el) return;
    setTimeout(() => {
      stages.forEach((s) => s && s.classList.remove('active'));
      el.classList.add('active');
    }, idx * 160);
  });
}

function updateRiskSummary(decision) {
  const el = document.getElementById('val-risk-summary');
  if (!el || !decision?.riskScores) return;
  const r = decision.riskScores;
  el.innerText = `Drought: ${r.droughtRisk}% | Pest: ${r.pestRisk}% | ET₀: ${r.evapotranspirationRate}`;
}

function updateTelemetryUI(data) {
  const profile = data.cropProfile || { minMoisture: 35, targetMoisture: 50, npkTarget: { nitrogen: 40, phosphorus: 25, potassium: 45 }, icon: '🌱' };
  const fault = Boolean(data.sensorFault);

  document.getElementById('val-soil-moisture').innerText = fault || data.soilMoisture === null ? 'ERR' : data.soilMoisture;
  document.getElementById('val-ambient-temp').innerText = fault ? 'ERR' : data.ambientTemp;
  document.getElementById('val-humidity').innerText = fault ? 'ERR' : data.humidity;
  document.getElementById('val-rain-prob').innerText = data.weatherForecast.rainProbability;
  document.getElementById('val-rain-hours').innerText = data.weatherForecast.hoursToRain;

  document.getElementById('val-npk').innerText = `${data.npk.nitrogen} / ${data.npk.phosphorus} / ${data.npk.potassium}`;
  document.getElementById('val-pest').innerText = data.pestRiskIndex;
  document.getElementById('val-reservoir').innerText = data.waterReservoirLevel;
  document.getElementById('val-crop').innerText = data.cropType;
  document.getElementById('val-crop-target').innerText = `${profile.targetMoisture}% H2O (Min ${profile.minMoisture}%)`;

  const mSafe = typeof data.soilMoisture === 'number' ? data.soilMoisture : 0;
  const tSafe = typeof data.ambientTemp === 'number' && data.ambientTemp > -20 ? data.ambientTemp : 0;
  const hSafe = typeof data.humidity === 'number' && data.humidity <= 100 ? data.humidity : 0;

  document.getElementById('bar-soil-moisture').style.width = `${Math.min(100, Math.max(0, mSafe))}%`;
  document.getElementById('bar-ambient-temp').style.width = `${Math.min(100, Math.max(0, (tSafe / 50) * 100))}%`;
  document.getElementById('bar-humidity').style.width = `${Math.min(100, Math.max(0, hSafe))}%`;
  document.getElementById('bar-rain-prob').style.width = `${Math.min(100, Math.max(0, data.weatherForecast.rainProbability))}%`;
  document.getElementById('bar-reservoir').style.width = `${Math.min(100, Math.max(0, data.waterReservoirLevel))}%`;

  document.getElementById('bar-npk-n').style.width = `${Math.min(100, (data.npk.nitrogen / 80) * 100)}%`;
  document.getElementById('bar-npk-p').style.width = `${Math.min(100, (data.npk.phosphorus / 60) * 100)}%`;
  document.getElementById('bar-npk-k').style.width = `${Math.min(100, (data.npk.potassium / 80) * 100)}%`;

  document.getElementById('val-water-saved').innerText = (data.totalWaterSavedLiters || 0).toLocaleString();
  document.getElementById('val-water-used-today').innerText = (data.todayWaterUsedLiters || 0).toLocaleString();
  document.getElementById('val-total-cycles').innerText = data.totalIrrigationCycles;
  document.getElementById('pill-reservoir-liters').innerText = `${Math.round(data.waterReservoirLevel * 50).toLocaleString()} / 5,000 L`;
  document.getElementById('last-update-time').innerText = 'Last updated: ' + new Date(data.timestamp).toLocaleTimeString();

  // Emergency banner toggle
  const estopBanner = document.getElementById('estop-banner');
  const estopBtn = document.getElementById('btn-estop');
  const resetBtn = document.getElementById('btn-estop-reset');
  if (estopBanner) estopBanner.style.display = data.emergencyStopActive ? 'block' : 'none';
  if (estopBtn) estopBtn.style.display = data.emergencyStopActive ? 'none' : 'inline-flex';
  if (resetBtn) resetBtn.style.display = data.emergencyStopActive ? 'inline-flex' : 'none';

  // Status Pills
  if (fault) {
    updatePill('pill-soil-moisture', 'SENSOR FAULT', 'pill-red');
    updatePill('pill-ambient-temp', 'SENSOR FAULT', 'pill-red');
    updatePill('pill-humidity', 'SENSOR FAULT', 'pill-red');
    updatePill('pill-pest-status', 'FAULT', 'pill-red');
  } else {
    const moistureLow = mSafe < profile.minMoisture;
    const moistureSevere = mSafe < profile.minMoisture - 10;
    updatePill(
      'pill-soil-moisture',
      moistureSevere ? 'Critical Drought' : moistureLow ? 'Below Crop Min' : 'Optimal',
      moistureSevere ? 'pill-red' : moistureLow ? 'pill-amber' : 'pill-green'
    );
    updatePill('pill-ambient-temp', tSafe >= (profile.heatStressTemp || 34) ? 'Heat Stress' : 'Normal', tSafe >= (profile.heatStressTemp || 34) ? 'pill-amber' : 'pill-blue');
    updatePill('pill-humidity', hSafe > 80 ? 'Spore Risk Damp' : 'Balanced', hSafe > 80 ? 'pill-amber' : 'pill-green');

    const pestHigh = data.pestRiskIndex.includes('HIGH');
    const pestElev = data.pestRiskIndex.includes('ELEVATED');
    updatePill(
      'pill-pest-status',
      pestHigh ? 'RISK ALERT' : pestElev ? 'Watch' : 'Safe',
      pestHigh ? 'pill-red' : pestElev ? 'pill-amber' : 'pill-green'
    );
  }

  const rainImminent = data.weatherForecast.rainProbability >= 70 && data.weatherForecast.hoursToRain <= 3;
  updatePill('pill-rain', rainImminent ? 'Incoming Storm' : data.weatherForecast.condition, rainImminent ? 'pill-amber' : 'pill-green');

  const npkLow =
    data.npk.nitrogen < profile.npkTarget.nitrogen - 8 ||
    data.npk.phosphorus < profile.npkTarget.phosphorus - 6 ||
    data.npk.potassium < profile.npkTarget.potassium - 8;
  updatePill('pill-npk', npkLow ? 'Depleted (Approval Needed)' : 'Nutrient Rich', npkLow ? 'pill-red' : 'pill-green');

  updatePill('status-pump', data.pumpStatus, data.pumpStatus === 'ON' ? 'pill-red' : 'pill-green');
  updatePill('status-valve', data.valveStatus, data.valveStatus.includes('OPEN') ? 'pill-amber' : 'pill-green');
  updatePill('status-fertigation', data.fertigationPump, data.fertigationPump === 'ON' ? 'pill-purple' : 'pill-green');
  updatePill('status-bioshield', data.bioShieldStatus || 'STANDBY', data.bioShieldStatus === 'ACTIVE' ? 'pill-amber' : 'pill-green');

  document.querySelectorAll('.btn-crop').forEach((btn) => {
    btn.classList.toggle('active', btn.innerText.includes(data.cropType.split(' ')[0]));
  });
  document.querySelectorAll('.btn-scenario').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scenario === data.activeScenario);
  });
}

function updateDigitalTwin(data) {
  const profile = data.cropProfile || { minMoisture: 35, targetMoisture: 50, icon: '🌱' };
  const zones = data.zones || [];
  const zA = zones[0] || { moisture: data.soilMoisture || 0 };
  const zB = zones[1] || { moisture: data.soilMoisture || 0 };
  const zC = zones[2] || { moisture: data.soilMoisture || 0 };

  const soilColor = (m) => (m < profile.minMoisture - 8 ? '#78350f' : m < profile.minMoisture ? '#854d0e' : '#14532d');

  document.getElementById('svg-zone-a-soil').setAttribute('fill', soilColor(zA.moisture));
  document.getElementById('svg-zone-b-soil').setAttribute('fill', soilColor(zB.moisture));
  document.getElementById('svg-zone-c-soil').setAttribute('fill', soilColor(zC.moisture));

  document.getElementById('svg-zone-a-moist').textContent = data.sensorFault ? 'ERR' : `${zA.moisture}%`;
  document.getElementById('svg-zone-b-moist').textContent = data.sensorFault ? 'ERR' : `${zB.moisture}%`;
  document.getElementById('svg-zone-c-moist').textContent = data.sensorFault ? 'ERR' : `${zC.moisture}%`;

  const icon = profile.icon || '🌱';
  document.getElementById('svg-crop-icon-a').textContent = icon;
  document.getElementById('svg-crop-icon-b').textContent = icon;
  document.getElementById('svg-crop-icon-c').textContent = icon;

  const pumpOn = data.pumpStatus === 'ON';
  document.getElementById('svg-drip-anim').style.display = pumpOn ? 'block' : 'none';
  document.getElementById('svg-main-pipe').setAttribute('stroke', pumpOn ? '#38bdf8' : '#334155');
  document.getElementById('svg-zone-a-status').textContent = pumpOn ? 'IRRIGATING (SIM)' : 'VALVE CLOSED';
  document.getElementById('svg-zone-a-status').setAttribute('fill', pumpOn ? '#38bdf8' : '#9ca3af');

  const bioOn = data.bioShieldStatus === 'ACTIVE';
  document.getElementById('svg-bioshield-ring').style.display = bioOn ? 'block' : 'none';
  document.getElementById('svg-zone-b-status').textContent = bioOn ? 'SHIELD ACTIVE' : 'BIO: STANDBY';
  document.getElementById('svg-zone-b-status').setAttribute('fill', bioOn ? '#fbbf24' : '#9ca3af');

  const fertOn = data.fertigationPump === 'ON';
  document.getElementById('svg-fert-anim').style.display = fertOn ? 'block' : 'none';
  document.getElementById('svg-zone-c-status').textContent = fertOn ? 'DOSING NPK' : 'INJECTOR OFF';
  document.getElementById('svg-zone-c-status').setAttribute('fill', fertOn ? '#c084fc' : '#9ca3af');

  const storm = data.weatherForecast.rainProbability >= 70 && data.weatherForecast.hoursToRain <= 3;
  document.getElementById('svg-storm-group').style.display = storm ? 'block' : 'none';
  document.getElementById('svg-sun-group').style.display = storm ? 'none' : 'block';
  document.getElementById('twin-weather-badge').innerText = storm
    ? `⛈️ Rain in ${data.weatherForecast.hoursToRain}h (${data.weatherForecast.rainProbability}%)`
    : `☀️ ${data.weatherForecast.condition}`;

  const maxTankH = 160;
  const tankH = Math.max(8, (data.waterReservoirLevel / 100) * maxTankH);
  const tankY = 44 + (maxTankH - tankH);
  document.getElementById('svg-tank-fill').setAttribute('y', tankY);
  document.getElementById('svg-tank-fill').setAttribute('height', tankH);
  document.getElementById('svg-tank-pct').textContent = `${data.waterReservoirLevel}%`;
}

function drawTelemetryChart(data) {
  const canvas = document.getElementById('telemetry-chart');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const pad = { top: 18, right: 16, bottom: 26, left: 34 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.fillStyle = '#9ca3af';
  ctx.font = '10px Outfit, sans-serif';
  ctx.lineWidth = 1;

  for (let pct = 0; pct <= 100; pct += 25) {
    const y = pad.top + plotH - (pct / 100) * plotH;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(w - pad.right, y);
    ctx.stroke();
    ctx.fillText(`${pct}`, 6, y + 3);
  }

  const targetMoisture = data.cropProfile?.targetMoisture || 50;
  const targetY = pad.top + plotH - (targetMoisture / 100) * plotH;
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
  ctx.beginPath();
  ctx.moveTo(pad.left, targetY);
  ctx.lineTo(w - pad.right, targetY);
  ctx.stroke();
  ctx.fillStyle = '#34d399';
  ctx.fillText(`Target ${targetMoisture}%`, w - 76, targetY - 4);
  ctx.restore();

  const history = data.history || [];
  if (history.length < 2) return;

  const drawSeries = (key, color, scaleMax = 100) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    history.forEach((pt, idx) => {
      const x = pad.left + (idx / Math.max(1, history.length - 1)) * plotW;
      const val = Math.min(scaleMax, Math.max(0, pt[key]));
      const y = pad.top + plotH - (val / scaleMax) * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  drawSeries('humidity', '#38bdf8', 100);
  drawSeries('ambientTemp', '#f59e0b', 50);
  drawSeries('soilMoisture', '#10b981', 100);

  history.forEach((pt, idx) => {
    if (!pt.eventMarker || pt.eventMarker === 'INIT') return;
    const x = pad.left + (idx / Math.max(1, history.length - 1)) * plotW;
    ctx.fillStyle = pt.eventMarker.includes('DELAY') ? '#fbbf24' : '#c084fc';
    ctx.beginPath();
    ctx.arc(x, pad.top + 6, 3.5, 0, Math.PI * 2);
    ctx.fill();
  });
}

function updateModeAndApprovalUI(status) {
  const autoBtn = document.getElementById('mode-btn-auto');
  const hitlBtn = document.getElementById('mode-btn-hitl');
  if (autoBtn && hitlBtn) {
    autoBtn.classList.toggle('active', status.mode === 'autonomous');
    hitlBtn.classList.toggle('active', status.mode === 'hitl');
  }

  const fbScaleEl = document.getElementById('val-feedback-scale');
  if (fbScaleEl && status.feedback && latestState.telemetry) {
    const scale = status.feedback.irrigationScaleByCrop?.[latestState.telemetry.cropType] || 1.0;
    fbScaleEl.innerText = `${Number(scale).toFixed(2)}x`;
  }

  const banner = document.getElementById('hitl-banner');
  if (!banner) return;
  if (status.pendingApproval) {
    const p = status.pendingApproval;
    banner.style.display = 'block';
    document.getElementById('hitl-title').innerText = `Proposed Action: ${p.primaryAction} (${(p.confidenceScore * 100).toFixed(0)}% Confidence)`;
    document.getElementById('hitl-summary').innerText = p.summary;
    document.getElementById('hitl-plan').innerHTML = (p.actionPlan || []).map((a) => `<span>• ${escapeHtml(a)}</span>`).join('');
  } else {
    banner.style.display = 'none';
  }
}

function updatePill(id, text, className) {
  const el = document.getElementById(id);
  if (el) {
    el.innerText = text;
    el.className = `status-pill ${className}`;
  }
}

function toggleToolInspector(toolKey) {
  if (expandedTools.has(toolKey)) expandedTools.delete(toolKey);
  else expandedTools.add(toolKey);
  updateLogsUI(latestState.logs);
}

function updateLogsUI(logs) {
  const container = document.getElementById('reasoning-logs');
  if (!logs || logs.length === 0) {
    container.innerHTML = `
      <div class="log-entry">
        <span class="log-time">[${new Date().toLocaleTimeString()}]</span>
        <span class="log-action">AGENT READY</span>
        <div class="log-step">No active agent decision logs. Trigger a cycle or inject a scenario.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = logs.map((log, logIdx) => {
    const timeStr = new Date(log.timestamp).toLocaleTimeString();
    const statusClass =
      log.executionStatus === 'AWAITING_APPROVAL' ? 'pill-amber' :
        log.executionStatus === 'REJECTED_BY_OPERATOR' || String(log.executionStatus).includes('BLOCK') || String(log.executionStatus).includes('FAULT') || String(log.executionStatus).includes('EMERGENCY') ? 'pill-red' :
          log.executionStatus === 'MONITORING' ? 'pill-blue' : 'pill-green';

    const stepsHtml = (log.reasoningSteps || []).map((step) => `<div class="log-step">${escapeHtml(step)}</div>`).join('');

    const toolsHtml = (log.toolExecutions || []).map((t, tIdx) => {
      const key = `${log.id || logIdx}_${tIdx}`;
      const isOpen = expandedTools.has(key);
      return `
        <button class="tool-badge" onclick="toggleToolInspector('${key}')">
          🔧 ${escapeHtml(t.tool)}() ${isOpen ? '▾' : '▸'}
        </button>
      `;
    }).join('');

    const expandedHtml = (log.toolExecutions || []).map((t, tIdx) => {
      const key = `${log.id || logIdx}_${tIdx}`;
      if (!expandedTools.has(key)) return '';
      return `<pre class="tool-inspector">${escapeHtml(JSON.stringify({ tool: t.tool, input: t.input, output: t.output }, null, 2))}</pre>`;
    }).join('');

    return `
      <div class="log-entry">
        <div class="log-header">
          <span class="log-time">[${timeStr}]</span>
          <span class="log-action">ACTION: ${escapeHtml(log.primaryAction)}</span>
          <span class="status-pill ${statusClass}">${escapeHtml(log.executionStatus || 'EXECUTED')}</span>
          <span style="font-size: 11px; color: var(--text-muted);">Source: ${escapeHtml(log.source || 'node-red')} | Conf: ${(log.confidenceScore * 100).toFixed(0)}%</span>
        </div>
        <div class="tool-badges-row">${toolsHtml}</div>
        ${expandedHtml}
        ${stepsHtml}
      </div>
    `;
  }).join('');
}

function switchHistoryTab(tab) {
  const decBox = document.getElementById('reasoning-logs');
  const audBox = document.getElementById('audit-logs-container');
  const decBtn = document.getElementById('tab-btn-decisions');
  const audBtn = document.getElementById('tab-btn-audit');
  if (!decBox || !audBox) return;
  const showAudit = tab === 'audit';
  decBox.style.display = showAudit ? 'none' : 'block';
  audBox.style.display = showAudit ? 'block' : 'none';
  if (decBtn) {
    decBtn.style.color = showAudit ? 'var(--text-muted)' : '#fff';
    decBtn.style.borderColor = showAudit ? 'var(--border-color)' : 'var(--accent-green)';
  }
  if (audBtn) {
    audBtn.style.color = showAudit ? '#fff' : 'var(--text-muted)';
    audBtn.style.borderColor = showAudit ? 'var(--accent-green)' : 'var(--border-color)';
  }
}

function updateAuditLogsUI(auditLogs) {
  const container = document.getElementById('audit-logs-container');
  if (!container) return;
  if (!auditLogs || auditLogs.length === 0) {
    container.innerHTML = '<div class="log-entry"><div class="log-step">No safety audit entries recorded yet.</div></div>';
    return;
  }
  container.innerHTML = auditLogs.slice(0, 30).map((a) => {
    const cls = a.status.includes('BLOCK') || a.status.includes('LOCK') || a.status.includes('REJECT') ? 'pill-red' : 'pill-green';
    return `
      <div class="log-entry">
        <div class="log-header">
          <span class="log-time">[${new Date(a.timestamp).toLocaleTimeString()}]</span>
          <span class="log-action">${escapeHtml(a.actor)} · ${escapeHtml(a.eventType)}</span>
          <span class="status-pill ${cls}">${escapeHtml(a.status)}</span>
        </div>
        <div class="log-step">Action: ${escapeHtml(a.action || 'NONE')} ${a.details ? '| ' + escapeHtml(JSON.stringify(a.details)) : ''}</div>
      </div>
    `;
  }).join('');
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toggleWhatIfLab() {
  const panel = document.getElementById('whatif-panel');
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

function syncSlidersWithTelemetry(data) {
  if (data.sensorFault) return;
  const setSlider = (id, lblId, val, suffix) => {
    const s = document.getElementById(id);
    const l = document.getElementById(lblId);
    if (s && document.activeElement !== s) s.value = val;
    if (l) l.innerText = `${val}${suffix}`;
  };
  setSlider('slider-moisture', 'lbl-slider-moisture', data.soilMoisture, '%');
  setSlider('slider-temp', 'lbl-slider-temp', data.ambientTemp, '°C');
  setSlider('slider-humidity', 'lbl-slider-humidity', data.humidity, '%');
  setSlider('slider-rain', 'lbl-slider-rain', data.weatherForecast.rainProbability, '%');
  setSlider('slider-hours', 'lbl-slider-hours', data.weatherForecast.hoursToRain, 'h');
  setSlider('slider-n', 'lbl-slider-n', data.npk.nitrogen, ' mg/kg');
}

function onSliderInput(field, value, labelId, suffix) {
  const lbl = document.getElementById(labelId);
  if (lbl) lbl.innerText = `${value}${suffix}`;
  clearTimeout(sliderDebounceTimer);
  sliderDebounceTimer = setTimeout(async () => {
    try {
      const res = await fetch('/api/telemetry', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: Number(value) })
      });
      const data = await res.json();
      applyFullState({ telemetry: data.telemetry, agentStatus: data.agentStatus });
    } catch (err) {
      console.error('Failed slider patch:', err);
    }
  }, 180);
}

async function injectScenario(scenario) {
  try {
    const res = await fetch('/api/scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario })
    });
    const data = await res.json();
    applyFullState({ telemetry: data.telemetry, agentStatus: data.agentStatus });
    fetchInitialState();
  } catch (err) {
    console.error('Failed to inject scenario:', err);
  }
}

async function selectCrop(cropName) {
  try {
    const res = await fetch('/api/crop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cropName })
    });
    const data = await res.json();
    applyFullState({ telemetry: data.telemetry, agentStatus: data.agentStatus });
    fetchInitialState();
  } catch (err) {
    console.error('Failed to select crop:', err);
  }
}

async function manualActuator(action) {
  try {
    const res = await fetch('/api/actuator', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action })
    });
    const data = await res.json();
    applyFullState({ telemetry: data.telemetry });
  } catch (err) {
    console.error('Failed manual actuation:', err);
  }
}

async function triggerAgentCycle() {
  try {
    const res = await fetch('/api/agent/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    const data = await res.json();
    applyFullState({ telemetry: data.telemetry, agentStatus: data.agentStatus });
    fetchInitialState();
  } catch (err) {
    console.error('Failed to trigger agent cycle:', err);
  }
}

async function triggerN8nSync() {
  try {
    await fetch('/api/n8n/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'dashboard-n8n-sync' })
    });
    refreshN8nStatus();
    fetchInitialState();
  } catch (err) {
    console.error('Failed n8n sync:', err);
  }
}

async function authorizedFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const storedKey = sessionStorage.getItem('smartagri_api_key');
  if (storedKey) headers['x-api-key'] = storedKey;

  let res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    const key = window.prompt('Enter SMARTAGRI_API_KEY to authorize this action:');
    if (key) {
      sessionStorage.setItem('smartagri_api_key', key.trim());
      headers['x-api-key'] = key.trim();
      res = await fetch(url, { ...options, headers });
    }
  }
  return res;
}

async function triggerEmergencyStop() {
  try {
    const res = await authorizedFetch('/api/safety/emergency-stop', { method: 'POST' });
    const data = await res.json();
    if (data.telemetry) applyFullState({ telemetry: data.telemetry });
    fetchInitialState();
  } catch (err) {
    console.error('Failed emergency stop:', err);
  }
}

async function resetEmergencyStop() {
  try {
    const res = await authorizedFetch('/api/safety/reset', { method: 'POST' });
    const data = await res.json();
    if (data.telemetry) applyFullState({ telemetry: data.telemetry });
    fetchInitialState();
  } catch (err) {
    console.error('Failed emergency reset:', err);
  }
}

async function setAgentMode(mode) {
  try {
    const res = await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode })
    });
    const data = await res.json();
    applyFullState({ agentStatus: { mode: data.mode, pendingApproval: data.pendingApproval } });
  } catch (err) {
    console.error('Failed to switch mode:', err);
  }
}

async function resolveApproval(approved) {
  try {
    const res = await authorizedFetch('/api/n8n/approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved, note: 'Dashboard operator decision' })
    });
    const data = await res.json();
    if (data.telemetry) applyFullState({ telemetry: data.telemetry });
    fetchInitialState();
  } catch (err) {
    console.error('Failed approval resolution:', err);
  }
}

async function clearAgentMemory() {
  try {
    await fetch('/api/agent/memory', { method: 'DELETE' });
    fetchInitialState();
  } catch (err) {
    console.error('Failed to clear agent memory:', err);
  }
}

function appendCopilotMessage(text, role) {
  const box = document.getElementById('copilot-messages');
  if (!box) return;
  const div = document.createElement('div');
  div.className = `copilot-msg ${role}`;
  div.innerText = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

async function askCopilot(question) {
  const q = (question || '').trim();
  if (!q) return;
  appendCopilotMessage(q, 'user');
  try {
    const res = await fetch('/api/agent/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: q })
    });
    const data = await res.json();
    const srcBadge = document.getElementById('copilot-source');
    if (srcBadge && data.source) srcBadge.innerText = data.source;
    appendCopilotMessage(data.answer || 'No response generated.', 'bot');
  } catch (_err) {
    appendCopilotMessage('Copilot endpoint unreachable.', 'bot');
  }
}

function handleCopilotSubmit(event) {
  event.preventDefault();
  const input = document.getElementById('copilot-input');
  const q = input.value;
  input.value = '';
  askCopilot(q);
}

// Initialize Dashboard
fetchInitialState();
connectSSE();
