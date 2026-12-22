const { getCropProfile } = require('./crop-profiles');

/**
 * Safety & Actuator Command Validator
 * Enforces hardware safety invariants before Node-RED executes any simulated or physical command:
 * - Sensor validity checks (rejects missing/corrupt telemetry & triggers safe hold)
 * - Maximum irrigation duration clamp
 * - Maximum fertilizer dosing limits
 * - Human-in-the-Loop approval enforcement (always required for fertilizer injection)
 * - Duplicate command prevention (cooldown)
 * - Command timeouts & emergency stop lock
 */
class DecisionValidator {
  constructor() {
    this.hardLimits = {
      maxIrrigationDurationSec: 120,
      maxFertilizerGrams: { nitrogen: 180, phosphorus: 100, potassium: 130 },
      duplicateCooldownMs: 12000,
      defaultCommandTimeoutMs: 15000
    };
    this.lastCommandByAction = new Map();
    this.emergencyStopActive = false;
  }

  validateTelemetry(telemetry) {
    const errors = [];
    if (!telemetry || typeof telemetry !== 'object') {
      return { valid: false, errors: ['Telemetry payload missing'] };
    }

    if (telemetry.sensorFault === true) {
      errors.push('Sensor fault flag reported by field node');
    }
    if (typeof telemetry.soilMoisture !== 'number' || Number.isNaN(telemetry.soilMoisture) || telemetry.soilMoisture < 0 || telemetry.soilMoisture > 100) {
      errors.push(`Invalid soilMoisture: ${telemetry.soilMoisture}`);
    }
    if (typeof telemetry.ambientTemp !== 'number' || Number.isNaN(telemetry.ambientTemp) || telemetry.ambientTemp < -10 || telemetry.ambientTemp > 65) {
      errors.push(`Invalid ambientTemp: ${telemetry.ambientTemp}`);
    }
    if (typeof telemetry.humidity !== 'number' || Number.isNaN(telemetry.humidity) || telemetry.humidity < 0 || telemetry.humidity > 100) {
      errors.push(`Invalid humidity: ${telemetry.humidity}`);
    }
    const npk = telemetry.npk || {};
    for (const k of ['nitrogen', 'phosphorus', 'potassium']) {
      if (typeof npk[k] !== 'number' || Number.isNaN(npk[k]) || npk[k] < 0 || npk[k] > 300) {
        errors.push(`Invalid npk.${k}: ${npk[k]}`);
      }
    }

    return { valid: errors.length === 0, errors };
  }

  validateDecision({ primaryAction, actionMeta = {}, telemetry, mode = 'autonomous', bypassDuplicateCheck = false }) {
    const checks = [];
    const profile = getCropProfile(telemetry?.cropType);
    const sanitizedMeta = {
      ...actionMeta,
      commandTimeoutMs: this.hardLimits.defaultCommandTimeoutMs,
      simulationMode: true
    };

    // 1. Emergency shutdown lock check
    if (this.emergencyStopActive && ['START_IRRIGATION', 'START_FERTIGATION', 'TRIGGER_BIOSHIELD'].includes(primaryAction)) {
      checks.push({ rule: 'EMERGENCY_LOCK', passed: false, detail: 'Emergency shutdown is active; reset required before actuation.' });
      return {
        approvedToExecute: false,
        requiresHumanApproval: false,
        blocked: true,
        blockReason: 'EMERGENCY_SHUTDOWN_ACTIVE',
        effectiveAction: 'STOP_IRRIGATION',
        sanitizedMeta,
        checks
      };
    }
    checks.push({ rule: 'EMERGENCY_LOCK', passed: true, detail: 'No emergency lock active' });

    // 2. Sensor validity check
    const sensorCheck = this.validateTelemetry(telemetry);
    if (!sensorCheck.valid) {
      checks.push({ rule: 'SENSOR_VALIDITY', passed: false, detail: sensorCheck.errors.join('; ') });
      return {
        approvedToExecute: false,
        requiresHumanApproval: false,
        blocked: true,
        blockReason: 'SENSOR_FAULT_SAFE_HOLD',
        effectiveAction: telemetry?.pumpStatus === 'ON' ? 'STOP_IRRIGATION' : 'IDLE',
        sanitizedMeta,
        checks
      };
    }
    checks.push({ rule: 'SENSOR_VALIDITY', passed: true, detail: 'All sensor channels within valid physical bounds' });

    // 2b. Reservoir dry-run protection
    if ((primaryAction === 'START_IRRIGATION' || (primaryAction === 'START_FERTIGATION' && sanitizedMeta.irrigateAlso)) &&
        typeof telemetry.waterReservoirLevel === 'number' && telemetry.waterReservoirLevel <= 10) {
      checks.push({
        rule: 'RESERVOIR_DRY_RUN_GUARD',
        passed: false,
        detail: `Water reservoir critically low (${telemetry.waterReservoirLevel}% <= 10%). Blocking pump to prevent dry-run damage.`
      });
      return {
        approvedToExecute: false,
        requiresHumanApproval: false,
        blocked: true,
        blockReason: 'RESERVOIR_LOW_SAFE_HOLD',
        effectiveAction: telemetry.pumpStatus === 'ON' ? 'STOP_IRRIGATION' : 'IDLE',
        sanitizedMeta,
        checks
      };
    }
    checks.push({ rule: 'RESERVOIR_DRY_RUN_GUARD', passed: true, detail: 'Reservoir level safe for pump operation' });

    // 3. Max irrigation duration enforcement
    if (primaryAction === 'START_IRRIGATION' || (primaryAction === 'START_FERTIGATION' && sanitizedMeta.irrigateAlso)) {
      const cap = Math.min(this.hardLimits.maxIrrigationDurationSec, profile.maxIrrigationDurationSec || 90);
      const requested = Number(sanitizedMeta.durationSec || 10);
      if (requested > cap) {
        sanitizedMeta.durationSec = cap;
        checks.push({ rule: 'MAX_IRRIGATION_DURATION', passed: true, detail: `Clamped duration ${requested}s -> ${cap}s safety limit` });
      } else {
        sanitizedMeta.durationSec = Math.max(5, requested);
        checks.push({ rule: 'MAX_IRRIGATION_DURATION', passed: true, detail: `Duration ${sanitizedMeta.durationSec}s <= ${cap}s limit` });
      }
    }

    // 4. Max fertilizer dosing limits
    if (primaryAction === 'START_FERTIGATION' && sanitizedMeta.recipe) {
      const maxF = profile.maxFertilizerGrams || this.hardLimits.maxFertilizerGrams;
      const clamped = {};
      let wasClamped = false;
      for (const [key, limit] of [
        ['nitrogenDoseGrams', maxF.nitrogen],
        ['phosphorusDoseGrams', maxF.phosphorus],
        ['potassiumDoseGrams', maxF.potassium]
      ]) {
        const val = Math.max(0, Number(sanitizedMeta.recipe[key] || 0));
        if (val > limit) {
          wasClamped = true;
          clamped[key] = limit;
        } else {
          clamped[key] = val;
        }
      }
      sanitizedMeta.recipe = clamped;
      checks.push({
        rule: 'MAX_FERTILIZER_DOSING',
        passed: true,
        detail: wasClamped ? 'Fertilizer dose clamped to crop maximum safety limit' : 'NPK dose within safe limits'
      });
    }

    // 5. Duplicate command prevention
    if (!bypassDuplicateCheck && ['START_IRRIGATION', 'START_FERTIGATION', 'TRIGGER_BIOSHIELD'].includes(primaryAction)) {
      const lastTs = this.lastCommandByAction.get(primaryAction);
      const now = Date.now();
      if (lastTs && now - lastTs < this.hardLimits.duplicateCooldownMs) {
        checks.push({
          rule: 'DUPLICATE_COMMAND_GUARD',
          passed: false,
          detail: `Suppressed duplicate ${primaryAction} within ${Math.round(this.hardLimits.duplicateCooldownMs / 1000)}s cooldown`
        });
        return {
          approvedToExecute: false,
          requiresHumanApproval: false,
          blocked: true,
          blockReason: 'DUPLICATE_COMMAND_SUPPRESSED',
          effectiveAction: 'IDLE',
          sanitizedMeta,
          checks
        };
      }
      checks.push({ rule: 'DUPLICATE_COMMAND_GUARD', passed: true, detail: 'Cooldown clear' });
    }

    // 6. Human-in-the-Loop policy:
    // - Fertilizer injection ALWAYS requires human approval (Safety rule 3E)
    // - In 'hitl' mode, irrigation & bioshield also require human approval
    const isFertilizer = primaryAction === 'START_FERTIGATION';
    const isHitlGated = mode === 'hitl' && ['START_IRRIGATION', 'START_FERTIGATION', 'TRIGGER_BIOSHIELD'].includes(primaryAction);
    const requiresHumanApproval = isFertilizer || isHitlGated;

    if (requiresHumanApproval) {
      checks.push({
        rule: 'HUMAN_APPROVAL_GATE',
        passed: false,
        detail: isFertilizer
          ? 'Fertilizer injection always requires operator approval before actuation'
          : 'HITL mode enabled: operator approval required'
      });
      return {
        approvedToExecute: false,
        requiresHumanApproval: true,
        blocked: false,
        blockReason: null,
        effectiveAction: primaryAction,
        sanitizedMeta,
        checks
      };
    }

    checks.push({ rule: 'HUMAN_APPROVAL_GATE', passed: true, detail: 'Permitted under autonomous safety policy' });
    return {
      approvedToExecute: true,
      requiresHumanApproval: false,
      blocked: false,
      blockReason: null,
      effectiveAction: primaryAction,
      sanitizedMeta,
      checks
    };
  }

  markExecuted(action) {
    if (action && action !== 'IDLE') {
      this.lastCommandByAction.set(action, Date.now());
    }
  }

  resetCooldowns() {
    this.lastCommandByAction.clear();
  }

  setEmergencyStop(active) {
    this.emergencyStopActive = Boolean(active);
    if (!active) {
      this.lastCommandByAction.clear();
    }
    return this.emergencyStopActive;
  }

  getSafetyStatus() {
    return {
      emergencyStopActive: this.emergencyStopActive,
      hardLimits: this.hardLimits
    };
  }
}

module.exports = new DecisionValidator();
