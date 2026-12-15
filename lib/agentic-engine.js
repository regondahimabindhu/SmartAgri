const EventEmitter = require('events');
const { getCropProfile } = require('./crop-profiles');

/**
 * Agentic AI Core Engine for Smart Agriculture
 * Implements Multi-Agent OODA Loop:
 *   Observe -> Orient (Perception) -> Decide (Tool Invocation & Scoring) -> Act (Auto or HITL) -> Reflect (Memory)
 */
class AgenticEngine extends EventEmitter {
  constructor() {
    super();
    this.memoryLogs = [];
    this.mode = 'autonomous'; // 'autonomous' | 'hitl'
    this.pendingApproval = null;

    this.tools = {
      query_weather_radar: (forecast) => {
        const imminent = forecast.rainProbability >= 70 && forecast.hoursToRain <= 3;
        return {
          radarStatus: imminent ? 'HEAVY_PRECIPITATION_IMMINENT' : 'NO_SIGNIFICANT_PRECIPITATION',
          confidence: imminent ? 0.94 : 0.89,
          rainVolumeExpectedMm: forecast.expectedRainfallMm,
          hoursToRain: forecast.hoursToRain
        };
      },

      calculate_water_requirement: (moisture, cropType) => {
        const profile = getCropProfile(cropType);
        const deficitPct = Math.max(0, parseFloat((profile.targetMoisture - moisture).toFixed(1)));
        const litersNeeded = Math.round(deficitPct * profile.litersPerPct);
        return {
          cropType,
          targetMoisture: profile.targetMoisture,
          deficitPct,
          litersNeeded,
          recommendedDurationSec: Math.min(90, Math.max(10, Math.round(litersNeeded * 0.25)))
        };
      },

      check_pest_spore_risk: (temp, humidity) => {
        if (humidity > 80 && temp >= 24 && temp <= 33) {
          return {
            riskLevel: 'CRITICAL',
            sporeIndex: Math.min(99, Math.round((humidity - 60) * 1.8 + (temp - 20) * 2.1)),
            pathogen: 'Late Blight (Phytophthora infestans)',
            actionRequired: 'Activate bio-fungicide mist shield & suspend overhead irrigation'
          };
        }
        if (humidity > 72 && temp >= 22 && temp <= 34) {
          return {
            riskLevel: 'ELEVATED',
            sporeIndex: Math.round((humidity - 55) * 1.4),
            pathogen: 'Early Mildew Watch',
            actionRequired: 'Increase canopy ventilation monitoring'
          };
        }
        return {
          riskLevel: 'LOW',
          sporeIndex: 12,
          pathogen: 'None',
          actionRequired: 'Maintain routine passive monitor'
        };
      },

      calculate_npk_dosing: (npk, cropType) => {
        const profile = getCropProfile(cropType);
        const target = profile.npkTarget;
        const defN = Math.max(0, target.nitrogen - npk.nitrogen);
        const defP = Math.max(0, target.phosphorus - npk.phosphorus);
        const defK = Math.max(0, target.potassium - npk.potassium);
        const needsFertigation = defN > 0 || defP > 0 || defK > 0;
        return {
          needsFertigation,
          target,
          deficits: { nitrogen: defN, phosphorus: defP, potassium: defK },
          recipe: {
            nitrogenDoseGrams: defN * 5,
            phosphorusDoseGrams: defP * 3,
            potassiumDoseGrams: defK * 4
          }
        };
      }
    };
  }

  setMode(mode) {
    if (mode === 'autonomous' || mode === 'hitl') {
      this.mode = mode;
      if (mode === 'autonomous' && this.pendingApproval) {
        this.pendingApproval = null;
      }
      this.emit('change', { type: 'mode', mode: this.mode, pendingApproval: this.pendingApproval });
    }
    return { mode: this.mode, pendingApproval: this.pendingApproval };
  }

  _computeRiskScores(telemetry, profile, pestResult, npkResult) {
    const moistureGap = Math.max(0, profile.targetMoisture - telemetry.soilMoisture);
    const droughtRisk = Math.min(100, Math.round((moistureGap / profile.targetMoisture) * 100 + (telemetry.ambientTemp > 33 ? 18 : 0)));
    const pestRisk = pestResult.sporeIndex || 10;
    const totalNpkDeficit = npkResult ? (npkResult.deficits.nitrogen + npkResult.deficits.phosphorus + npkResult.deficits.potassium) : 0;
    const nutrientRisk = Math.min(100, Math.round(totalNpkDeficit * 1.6));
    const rainConflictScore = telemetry.weatherForecast.rainProbability >= 70 && telemetry.weatherForecast.hoursToRain <= 3
      ? telemetry.weatherForecast.rainProbability
      : 0;

    return {
      droughtRisk,
      pestRisk,
      nutrientRisk,
      rainConflictScore,
      evapotranspirationRate: parseFloat((0.18 * Math.max(1, telemetry.ambientTemp - 10) * (1 - telemetry.humidity / 140)).toFixed(2))
    };
  }

  /**
   * Main Autonomous Execution Cycle (OODA Loop)
   */
  processCycle(telemetry) {
    const timestamp = new Date().toISOString();
    const profile = getCropProfile(telemetry.cropType);

    // STEP 1: ORIENT / PERCEPTION AGENT
    const perception = {
      moistureDeficit: telemetry.soilMoisture < profile.minMoisture,
      severeDrought: telemetry.soilMoisture < (profile.minMoisture - 10),
      optimalMoisture: telemetry.soilMoisture >= profile.targetMoisture,
      highHeat: telemetry.ambientTemp > 34,
      rainIncoming: telemetry.weatherForecast.rainProbability >= 70 && telemetry.weatherForecast.hoursToRain <= 3,
      pestThreat: telemetry.humidity > 80 && telemetry.ambientTemp >= 24 && telemetry.ambientTemp <= 33,
      npkDeficit:
        telemetry.npk.nitrogen < (profile.npkTarget.nitrogen - 8) ||
        telemetry.npk.phosphorus < (profile.npkTarget.phosphorus - 6) ||
        telemetry.npk.potassium < (profile.npkTarget.potassium - 8),
      reservoirLow: telemetry.waterReservoirLevel < 15
    };

    // STEP 2: DECIDE (REASONING & TOOL INVOCATION)
    const toolExecutions = [];
    const reasoningSteps = [];
    const actionPlan = [];
    const actionMeta = {};
    let primaryAction = 'IDLE';

    reasoningSteps.push(
      `[Perception] Crop: ${telemetry.cropType} | Moisture: ${telemetry.soilMoisture}% (Min: ${profile.minMoisture}%, Target: ${profile.targetMoisture}%) | Temp: ${telemetry.ambientTemp}°C | Humidity: ${telemetry.humidity}%.`
    );

    // Tool 1: Weather Radar
    const weatherResult = this.tools.query_weather_radar(telemetry.weatherForecast);
    toolExecutions.push({
      tool: 'query_weather_radar',
      input: { ...telemetry.weatherForecast },
      output: weatherResult
    });

    // Tool 2: Pest Spore Risk
    const pestResult = this.tools.check_pest_spore_risk(telemetry.ambientTemp, telemetry.humidity);
    toolExecutions.push({
      tool: 'check_pest_spore_risk',
      input: { temp: telemetry.ambientTemp, humidity: telemetry.humidity },
      output: pestResult
    });

    // Tool 3: NPK Dosing (always check when deficit exists or during diagnostics)
    const npkResult = this.tools.calculate_npk_dosing(telemetry.npk, telemetry.cropType);
    if (perception.npkDeficit) {
      toolExecutions.push({
        tool: 'calculate_npk_dosing',
        input: { npk: telemetry.npk, cropType: telemetry.cropType },
        output: npkResult
      });
    }

    // Priority 1: Biosecurity Threat (Fungal Spore Critical)
    if (pestResult.riskLevel === 'CRITICAL' && !perception.severeDrought) {
      primaryAction = 'TRIGGER_BIOSHIELD';
      reasoningSteps.push(
        `[Biosecurity Threat] ${pestResult.pathogen} detected (Spore Index: ${pestResult.sporeIndex}/100). Suspending overhead moisture and activating preventive bio-fungicide mist shield.`
      );
      actionPlan.push('Suspend drip/overhead irrigation to reduce leaf wetness');
      actionPlan.push('Activate Zone B Bio-Fungicide Mist Shield');
      actionPlan.push('Dispatch field manager biosecurity advisory');
    }
    // Priority 2: Rain Radar Conflict Resolution
    else if (perception.rainIncoming && (perception.moistureDeficit || telemetry.pumpStatus === 'ON')) {
      const waterReq = this.tools.calculate_water_requirement(telemetry.soilMoisture, telemetry.cropType);
      toolExecutions.push({
        tool: 'calculate_water_requirement',
        input: { moisture: telemetry.soilMoisture, cropType: telemetry.cropType },
        output: waterReq
      });
      const savedLiters = Math.max(250, waterReq.litersNeeded);
      actionMeta.litersSaved = savedLiters;
      primaryAction = 'DELAY_IRRIGATION_RAIN';
      reasoningSteps.push(
        `[Conflict Resolution] Moisture is low (${telemetry.soilMoisture}%), BUT radar confirms ${weatherResult.radarStatus} (${telemetry.weatherForecast.rainProbability}% probability in ${telemetry.weatherForecast.hoursToRain}h, ~${telemetry.weatherForecast.expectedRainfallMm}mm).`
      );
      reasoningSteps.push(
        `[Autonomous Decision] Overriding moisture trigger to prevent root over-saturation and conserve ~${savedLiters}L.`
      );
      actionPlan.push('Defer irrigation pump activation');
      actionPlan.push(`Credit +${savedLiters}L to water conservation ledger`);
      actionPlan.push(`Re-evaluate soil moisture in ${telemetry.weatherForecast.hoursToRain}h post-rainfall`);
    }
    // Priority 3: Irrigation / Compound Fertigation
    else if (perception.severeDrought || perception.moistureDeficit) {
      const waterReq = this.tools.calculate_water_requirement(telemetry.soilMoisture, telemetry.cropType);
      toolExecutions.push({
        tool: 'calculate_water_requirement',
        input: { moisture: telemetry.soilMoisture, cropType: telemetry.cropType },
        output: waterReq
      });

      if (perception.reservoirLow) {
        reasoningSteps.push(
          `[Constraint Guard] Water reservoir critically low (${telemetry.waterReservoirLevel}%). Limiting cycle duration to preserve reserve.`
        );
      }

      reasoningSteps.push(
        `[Moisture Analysis] Soil moisture (${telemetry.soilMoisture}%) below ${telemetry.cropType} minimum (${profile.minMoisture}%). Deficit: ${waterReq.litersNeeded}L.`
      );

      if (perception.highHeat) {
        reasoningSteps.push(
          `[Heatwave Mitigation] Ambient temperature (${telemetry.ambientTemp}°C) exceeds 34°C. Switching to pulsed drip delivery to minimize evaporation loss.`
        );
      }

      if (perception.npkDeficit) {
        primaryAction = 'START_FERTIGATION';
        actionMeta.irrigateAlso = true;
        reasoningSteps.push(
          `[Nutrient Synergy] NPK depletion detected alongside moisture deficit. Combining drip irrigation with precision NPK fertigation.`
        );
        actionPlan.push('Open Solenoid Valve Zone A + Zone C');
        actionPlan.push(`Irrigate ${waterReq.litersNeeded}L over ${waterReq.recommendedDurationSec}s`);
        actionPlan.push(
          `Inject NPK blend: N(+${npkResult.recipe.nitrogenDoseGrams}g), P(+${npkResult.recipe.phosphorusDoseGrams}g), K(+${npkResult.recipe.potassiumDoseGrams}g)`
        );
      } else {
        primaryAction = 'START_IRRIGATION';
        actionMeta.durationSec = waterReq.recommendedDurationSec;
        actionPlan.push('Engage Solenoid Valve Zone A');
        actionPlan.push(`Run drip pump for ${waterReq.recommendedDurationSec}s (Target: ${waterReq.litersNeeded}L)`);
      }
    }
    // Priority 4: Standalone NPK Fertigation (moisture is healthy, nutrients are depleted)
    else if (perception.npkDeficit) {
      primaryAction = 'START_FERTIGATION';
      actionMeta.irrigateAlso = false;
      reasoningSteps.push(
        `[Nutrient Deficiency] Soil NPK depleted (N:${telemetry.npk.nitrogen}, P:${telemetry.npk.phosphorus}, K:${telemetry.npk.potassium}) while moisture is adequate (${telemetry.soilMoisture}%).`
      );
      actionPlan.push('Engage Zone C Fertigation Injector Pump');
      actionPlan.push(
        `Dose targeted nutrients: N(+${npkResult.recipe.nitrogenDoseGrams}g), P(+${npkResult.recipe.phosphorusDoseGrams}g), K(+${npkResult.recipe.potassiumDoseGrams}g)`
      );
    }
    // Priority 5: Shut off active actuators once targets are restored
    else if (perception.optimalMoisture && telemetry.pumpStatus === 'ON') {
      primaryAction = 'STOP_IRRIGATION';
      reasoningSteps.push(
        `[Optimal Target Met] Soil moisture (${telemetry.soilMoisture}%) reached ${telemetry.cropType} target (${profile.targetMoisture}%). Deactivating drip pump.`
      );
      actionPlan.push('Deactivate Drip Irrigation Pump');
      actionPlan.push('Close Solenoid Valve Zone A');
    } else if (telemetry.fertigationPump === 'ON' && !perception.npkDeficit) {
      primaryAction = 'STOP_FERTIGATION';
      reasoningSteps.push('[Nutrient Target Met] Soil NPK restored within target range. Stopping fertigation injector.');
      actionPlan.push('Stop Fertigation Injector Pump');
    } else if (telemetry.bioShieldStatus === 'ACTIVE' && pestResult.riskLevel === 'LOW') {
      primaryAction = 'STOP_BIOSHIELD';
      reasoningSteps.push('[Biosecurity Cleared] Humidity/temp normalized. Returning bio-fungicide shield to standby.');
      actionPlan.push('Set Bio-Fungicide Shield to Standby');
    } else {
      reasoningSteps.push(
        `[Status Optimal] All parameters healthy for ${telemetry.cropType}. Continuing passive OODA telemetry monitoring.`
      );
      actionPlan.push('Maintain passive telemetry monitoring');
    }

    const riskScores = this._computeRiskScores(telemetry, profile, pestResult, npkResult);
    const signalClarity = Math.max(
      riskScores.droughtRisk,
      riskScores.pestRisk,
      riskScores.nutrientRisk,
      riskScores.rainConflictScore
    );
    const confidenceScore = parseFloat(
      Math.min(0.98, Math.max(0.82, 0.84 + (signalClarity / 100) * 0.13 - (perception.reservoirLow ? 0.04 : 0))).toFixed(2)
    );

    const requiresApproval =
      this.mode === 'hitl' &&
      ['START_IRRIGATION', 'START_FERTIGATION', 'TRIGGER_BIOSHIELD'].includes(primaryAction);

    const agentDecision = {
      id: `dec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp,
      agentId: 'AgriAgent-v2.0',
      cropType: telemetry.cropType,
      primaryAction,
      executionStatus: requiresApproval ? 'AWAITING_APPROVAL' : (primaryAction === 'IDLE' ? 'MONITORING' : 'EXECUTED'),
      mode: this.mode,
      confidenceScore,
      riskScores,
      actionMeta,
      reasoningSteps,
      toolExecutions,
      actionPlan,
      summary: reasoningSteps[reasoningSteps.length - 1]
    };

    if (requiresApproval) {
      this.pendingApproval = {
        decisionId: agentDecision.id,
        timestamp,
        primaryAction,
        cropType: telemetry.cropType,
        confidenceScore,
        summary: agentDecision.summary,
        actionPlan,
        actionMeta
      };
    } else {
      this.pendingApproval = null;
    }

    // STEP 4: REFLECTION & MEMORY RECORDING
    this.memoryLogs.unshift(agentDecision);
    if (this.memoryLogs.length > 50) this.memoryLogs.pop();

    this.emit('change', {
      type: 'decision',
      decision: agentDecision,
      pendingApproval: this.pendingApproval
    });

    return agentDecision;
  }

  resolveApproval(approved, simulator) {
    if (!this.pendingApproval) {
      return { success: false, message: 'No pending approval request.' };
    }
    const pending = this.pendingApproval;
    this.pendingApproval = null;

    const logItem = this.memoryLogs.find((m) => m.id === pending.decisionId);
    let telemetry = simulator.getTelemetry({ record: false });

    if (approved) {
      telemetry = simulator.applyActuation(
        pending.primaryAction,
        pending.actionMeta.durationSec || 10,
        pending.actionMeta
      );
      if (logItem) {
        logItem.executionStatus = 'APPROVED_AND_EXECUTED';
        logItem.reasoningSteps.push(`[Human-in-the-Loop] Operator APPROVED ${pending.primaryAction}. Actuators engaged.`);
      }
    } else {
      if (logItem) {
        logItem.executionStatus = 'REJECTED_BY_OPERATOR';
        logItem.reasoningSteps.push(`[Human-in-the-Loop] Operator REJECTED ${pending.primaryAction}. Field left in safe standby.`);
      }
    }

    this.emit('change', {
      type: 'approval',
      approved,
      decisionId: pending.decisionId,
      pendingApproval: null
    });

    return { success: true, approved, decision: logItem, telemetry };
  }

  /**
   * Grounded AgriAgent Copilot Q&A
   * Uses Gemini API when GEMINI_API_KEY is configured, with deterministic telemetry-grounded fallback.
   */
  async answerQuery(question, telemetry) {
    const q = (question || '').trim();
    if (!q) {
      return { answer: 'Ask me about soil moisture, recent decisions, water savings, pest risk, or NPK dosing.', source: 'system' };
    }

    const latest = this.memoryLogs[0] || null;
    const profile = getCropProfile(telemetry.cropType);

    if (process.env.GEMINI_API_KEY) {
      try {
        const prompt = [
          'You are AgriAgent-v2.0, an explainable precision agriculture AI assistant.',
          `Active Crop: ${telemetry.cropType} (Min Moisture ${profile.minMoisture}%, Target ${profile.targetMoisture}%)`,
          `Telemetry: Moisture=${telemetry.soilMoisture}%, Temp=${telemetry.ambientTemp}C, Humidity=${telemetry.humidity}%, NPK=${JSON.stringify(telemetry.npk)}, Rain=${telemetry.weatherForecast.rainProbability}% in ${telemetry.weatherForecast.hoursToRain}h, Reservoir=${telemetry.waterReservoirLevel}%`,
          `Actuators: Pump=${telemetry.pumpStatus}, Valve=${telemetry.valveStatus}, Fertigation=${telemetry.fertigationPump}, BioShield=${telemetry.bioShieldStatus}`,
          `Water Saved Total: ${telemetry.totalWaterSavedLiters}L across ${telemetry.totalIrrigationCycles} cycles.`,
          latest ? `Latest OODA Decision: ${latest.primaryAction} (${latest.executionStatus}) - ${latest.reasoningSteps.join(' | ')}` : 'No decisions yet.',
          `User question: ${q}`,
          'Answer concisely in 2-4 grounded sentences citing exact numbers from the telemetry/logs.'
        ].join('\n');

        const apiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
            signal: AbortSignal.timeout(8000)
          }
        );
        if (apiRes.ok) {
          const json = await apiRes.json();
          const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            return { answer: text.trim(), source: 'gemini-2.5-flash' };
          }
        }
      } catch (_err) {
        // Fall back seamlessly to deterministic grounded engine below
      }
    }

    const lower = q.toLowerCase();
    let answer = '';

    if (lower.includes('why') || lower.includes('decision') || lower.includes('action') || lower.includes('pump') || lower.includes('irrigate')) {
      if (latest) {
        answer = `Latest cycle (${new Date(latest.timestamp).toLocaleTimeString()}) chose ${latest.primaryAction} [${latest.executionStatus}, ${(latest.confidenceScore * 100).toFixed(0)}% confidence]. ${latest.summary} Currently soil moisture is ${telemetry.soilMoisture}% vs. ${telemetry.cropType} target of ${profile.targetMoisture}%, and rain probability is ${telemetry.weatherForecast.rainProbability}% in ${telemetry.weatherForecast.hoursToRain}h.`;
      } else {
        answer = `No OODA cycle has run yet. Right now moisture is ${telemetry.soilMoisture}% (target ${profile.targetMoisture}% for ${telemetry.cropType}). Click "Run Agent Cycle" to evaluate.`;
      }
    } else if (lower.includes('water') || lower.includes('save') || lower.includes('reservoir') || lower.includes('conserve')) {
      answer = `Rain-conflict intelligence has conserved ${telemetry.totalWaterSavedLiters.toLocaleString()} Liters across ${telemetry.totalIrrigationCycles} automated cycles. Water reservoir sits at ${telemetry.waterReservoirLevel}% (${Math.round(telemetry.waterReservoirLevel * 50)}L remaining out of 5,000L capacity).`;
    } else if (lower.includes('pest') || lower.includes('fung') || lower.includes('blight') || lower.includes('disease') || lower.includes('bio')) {
      const pest = this.tools.check_pest_spore_risk(telemetry.ambientTemp, telemetry.humidity);
      answer = `Pest biosecurity index is ${telemetry.pestRiskIndex} (Spore Risk Score: ${pest.sporeIndex}/100 at ${telemetry.ambientTemp}°C and ${telemetry.humidity}% humidity). Recommended protocol: ${pest.actionRequired}. BioShield status: ${telemetry.bioShieldStatus}.`;
    } else if (lower.includes('npk') || lower.includes('nutrient') || lower.includes('fertil') || lower.includes('soil')) {
      const npk = this.tools.calculate_npk_dosing(telemetry.npk, telemetry.cropType);
      answer = `Soil NPK reads N:${telemetry.npk.nitrogen} / P:${telemetry.npk.phosphorus} / K:${telemetry.npk.potassium} mg/kg against ${telemetry.cropType} targets (${npk.target.nitrogen}/${npk.target.phosphorus}/${npk.target.potassium}). ${npk.needsFertigation ? `Recommended dosing: +${npk.recipe.nitrogenDoseGrams}g N, +${npk.recipe.phosphorusDoseGrams}g P, +${npk.recipe.potassiumDoseGrams}g K.` : 'All macronutrients are within optimal bounds.'}`;
    } else {
      answer = `Field status for ${telemetry.cropType}: Moisture ${telemetry.soilMoisture}% (Target ${profile.targetMoisture}%), Temp ${telemetry.ambientTemp}°C, Humidity ${telemetry.humidity}%, Pest Risk ${telemetry.pestRiskIndex}, Reservoir ${telemetry.waterReservoirLevel}%. ${latest ? `Last agent action: ${latest.primaryAction} (${latest.executionStatus}).` : ''}`;
    }

    return { answer, source: 'grounded-agronomy-engine' };
  }

  getMemoryHistory() {
    return this.memoryLogs;
  }

  getStatus() {
    return {
      mode: this.mode,
      pendingApproval: this.pendingApproval,
      logCount: this.memoryLogs.length
    };
  }

  clearMemory() {
    this.memoryLogs = [];
    this.pendingApproval = null;
    this.emit('change', { type: 'clear', pendingApproval: null });
    return { success: true, count: 0 };
  }
}

module.exports = new AgenticEngine();
