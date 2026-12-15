const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_err) {
  DatabaseSync = null;
}

/**
 * Persistent Memory & Feedback Learning Manager
 * Uses built-in Node.js SQLite (data/smartagri.db) with JSON fallback.
 * Stores decision history, n8n workflow executions, safety audit logs, and bounded feedback optimization.
 */
class MemoryManager {
  constructor(dataDir = path.join(__dirname, '..', 'data')) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'smartagri.db');
    this.jsonPath = path.join(dataDir, 'smartagri-memory.json');
    this.db = null;
    this.backend = 'json';
    this.mem = {
      decisions: [],
      n8nExecutions: [],
      auditLogs: [],
      feedbackHistory: [],
      irrigationScaleByCrop: {}
    };
    this._init();
  }

  _init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (DatabaseSync) {
      try {
        this.db = new DatabaseSync(this.dbPath);
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS decisions (
            id TEXT PRIMARY KEY,
            timestamp TEXT NOT NULL,
            crop_type TEXT,
            primary_action TEXT,
            execution_status TEXT,
            approval_status TEXT,
            confidence_score REAL,
            telemetry_json TEXT,
            weather_json TEXT,
            agent_reports_json TEXT,
            validation_json TEXT,
            actuator_result_json TEXT,
            summary TEXT,
            payload_json TEXT
          );
          CREATE TABLE IF NOT EXISTS n8n_executions (
            id TEXT PRIMARY KEY,
            timestamp TEXT NOT NULL,
            workflow_name TEXT NOT NULL,
            trigger_source TEXT,
            status TEXT NOT NULL,
            duration_ms INTEGER,
            http_status INTEGER,
            summary TEXT,
            error_message TEXT
          );
          CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            actor TEXT NOT NULL,
            event_type TEXT NOT NULL,
            action TEXT,
            status TEXT,
            details_json TEXT
          );
          CREATE TABLE IF NOT EXISTS feedback_metrics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            crop_type TEXT NOT NULL,
            action TEXT NOT NULL,
            moisture_before REAL,
            moisture_after REAL,
            efficiency_score REAL,
            recommended_scale REAL
          );
        `);
        this.backend = 'sqlite';
        this._loadFromSqlite();
        return;
      } catch (_err) {
        this.db = null;
      }
    }
    this._loadFromJson();
  }

  _loadFromSqlite() {
    const decRows = this.db.prepare('SELECT payload_json FROM decisions ORDER BY timestamp DESC LIMIT 100').all();
    this.mem.decisions = decRows.map((r) => JSON.parse(r.payload_json));

    const execRows = this.db.prepare('SELECT * FROM n8n_executions ORDER BY timestamp DESC LIMIT 50').all();
    this.mem.n8nExecutions = execRows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      workflowName: r.workflow_name,
      triggerSource: r.trigger_source,
      status: r.status,
      durationMs: r.duration_ms,
      httpStatus: r.http_status,
      summary: r.summary,
      errorMessage: r.error_message
    }));

    const auditRows = this.db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all();
    this.mem.auditLogs = auditRows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      actor: r.actor,
      eventType: r.event_type,
      action: r.action,
      status: r.status,
      details: r.details_json ? JSON.parse(r.details_json) : {}
    }));

    const fbRows = this.db.prepare('SELECT * FROM feedback_metrics ORDER BY id DESC LIMIT 50').all();
    this.mem.feedbackHistory = fbRows.map((r) => ({
      timestamp: r.timestamp,
      cropType: r.crop_type,
      action: r.action,
      moistureBefore: r.moisture_before,
      moistureAfter: r.moisture_after,
      efficiencyScore: r.efficiency_score,
      recommendedScale: r.recommended_scale
    }));

    // Recompute bounded irrigation scale per crop from latest feedback
    for (const row of [...this.mem.feedbackHistory].reverse()) {
      this.mem.irrigationScaleByCrop[row.cropType] = row.recommendedScale;
    }
  }

  _loadFromJson() {
    if (fs.existsSync(this.jsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'));
        this.mem = { ...this.mem, ...parsed };
      } catch (_err) {
        // Start clean on corrupt file
      }
    }
  }

  _persistJson() {
    if (this.backend !== 'json') return;
    fs.writeFileSync(this.jsonPath, JSON.stringify(this.mem, null, 2));
  }

  saveDecision(decision, telemetrySnapshot = null, actuatorResult = null) {
    this.mem.decisions = [decision, ...this.mem.decisions.filter((d) => d.id !== decision.id)].slice(0, 100);

    if (this.db) {
      this.db.prepare(`
        INSERT OR REPLACE INTO decisions (
          id, timestamp, crop_type, primary_action, execution_status, approval_status,
          confidence_score, telemetry_json, weather_json, agent_reports_json,
          validation_json, actuator_result_json, summary, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        decision.id,
        decision.timestamp,
        decision.cropType || '',
        decision.primaryAction || 'IDLE',
        decision.executionStatus || 'MONITORING',
        decision.approvalStatus || 'NOT_REQUIRED',
        Number(decision.confidenceScore || 0),
        JSON.stringify(telemetrySnapshot || decision.telemetrySnapshot || {}),
        JSON.stringify((telemetrySnapshot && telemetrySnapshot.weatherForecast) || {}),
        JSON.stringify(decision.agentReports || {}),
        JSON.stringify(decision.validation || {}),
        JSON.stringify(actuatorResult || decision.actuatorResult || {}),
        decision.summary || '',
        JSON.stringify(decision)
      );
    } else {
      this._persistJson();
    }
    return decision;
  }

  updateDecision(decision) {
    return this.saveDecision(decision, decision.telemetrySnapshot, decision.actuatorResult);
  }

  recordN8nExecution(exec) {
    const record = {
      id: exec.id || `exec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: exec.timestamp || new Date().toISOString(),
      workflowName: exec.workflowName || 'smartagri_ai_orchestrator',
      triggerSource: exec.triggerSource || 'node-red',
      status: exec.status || 'SUCCESS',
      durationMs: Number(exec.durationMs || 0),
      httpStatus: Number(exec.httpStatus || 0),
      summary: exec.summary || '',
      errorMessage: exec.errorMessage || null
    };
    this.mem.n8nExecutions.unshift(record);
    this.mem.n8nExecutions = this.mem.n8nExecutions.slice(0, 50);

    if (this.db) {
      this.db.prepare(`
        INSERT OR REPLACE INTO n8n_executions (
          id, timestamp, workflow_name, trigger_source, status, duration_ms, http_status, summary, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.id,
        record.timestamp,
        record.workflowName,
        record.triggerSource,
        record.status,
        record.durationMs,
        record.httpStatus,
        record.summary,
        record.errorMessage
      );
    } else {
      this._persistJson();
    }
    return record;
  }

  recordAudit({ actor = 'System', eventType = 'ACTION', action = 'IDLE', status = 'OK', details = {} }) {
    const entry = {
      timestamp: new Date().toISOString(),
      actor,
      eventType,
      action,
      status,
      details
    };
    this.mem.auditLogs.unshift(entry);
    this.mem.auditLogs = this.mem.auditLogs.slice(0, 100);

    if (this.db) {
      this.db.prepare(`
        INSERT INTO audit_logs (timestamp, actor, event_type, action, status, details_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(entry.timestamp, entry.actor, entry.eventType, entry.action, entry.status, JSON.stringify(entry.details));
    } else {
      this._persistJson();
    }
    return entry;
  }

  /**
   * Bounded rule-based feedback optimization:
   * Evaluates moisture delta from completed irrigation cycles and adjusts irrigation duration scale
   * strictly within [0.80, 1.15]. Never alters safety limits or retrains autonomously without bounds.
   */
  recordOutcomeFeedback({ cropType, action = 'START_IRRIGATION', moistureBefore, moistureAfter, targetMoisture }) {
    const before = Number(moistureBefore);
    const after = Number(moistureAfter);
    const target = Number(targetMoisture || 50);
    if (!Number.isFinite(before) || !Number.isFinite(after)) {
      return null;
    }

    const currentScale = this.getIrrigationScale(cropType);
    const overshoot = after - target;
    let nextScale = currentScale;
    if (overshoot > 8) {
      nextScale = Math.max(0.8, parseFloat((currentScale - 0.05).toFixed(2)));
    } else if (after < target - 5 && after - before < 8) {
      nextScale = Math.min(1.15, parseFloat((currentScale + 0.05).toFixed(2)));
    }

    const efficiencyScore = Math.max(0, Math.min(100, Math.round(100 - Math.abs(target - after) * 2.5)));
    const record = {
      timestamp: new Date().toISOString(),
      cropType,
      action,
      moistureBefore: before,
      moistureAfter: after,
      efficiencyScore,
      recommendedScale: nextScale
    };

    this.mem.irrigationScaleByCrop[cropType] = nextScale;
    this.mem.feedbackHistory.unshift(record);
    this.mem.feedbackHistory = this.mem.feedbackHistory.slice(0, 50);

    if (this.db) {
      this.db.prepare(`
        INSERT INTO feedback_metrics (
          timestamp, crop_type, action, moisture_before, moisture_after, efficiency_score, recommended_scale
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(record.timestamp, record.cropType, record.action, record.moistureBefore, record.moistureAfter, record.efficiencyScore, record.recommendedScale);
    } else {
      this._persistJson();
    }

    this.recordAudit({
      actor: 'FeedbackOptimizer',
      eventType: 'BOUNDED_OPTIMIZATION',
      action,
      status: 'APPLIED',
      details: record
    });

    return record;
  }

  getIrrigationScale(cropType) {
    return this.mem.irrigationScaleByCrop[cropType] || 1.0;
  }

  getDecisions(limit = 50) {
    return this.mem.decisions.slice(0, limit);
  }

  getN8nExecutions(limit = 30) {
    return this.mem.n8nExecutions.slice(0, limit);
  }

  getAuditLogs(limit = 50) {
    return this.mem.auditLogs.slice(0, limit);
  }

  getFeedbackSummary() {
    return {
      storageBackend: this.backend,
      irrigationScaleByCrop: { ...this.mem.irrigationScaleByCrop },
      recentFeedback: this.mem.feedbackHistory.slice(0, 10)
    };
  }

  clearDecisions() {
    this.mem.decisions = [];
    if (this.db) {
      this.db.exec('DELETE FROM decisions');
    } else {
      this._persistJson();
    }
  }
}

module.exports = new MemoryManager();
