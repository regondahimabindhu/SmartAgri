const EventEmitter = require('events');
const { getCropProfile } = require('./crop-profiles');
const decisionValidator = require('./decision-validator');
const memoryManager = require('./memory-manager');

/**
 * Multi-Agent OODA Core Engine for Smart Agriculture
 * Architecture:
 *   A. Soil Monitoring Agent
 *   B. Weather Intelligence Agent
 *   C. Irrigation Optimization Agent
 *   D. Crop Health Agent
 *   E. Fertilizer Recommendation Agent
 *   F. Decision Coordinator Agent -> Safety Validator -> Node-RED Actuator Authority
 */
class AgenticEngine extends EventEmitter {
  constructor() {
    super();
    this.mode = 'autonomous'; // 'autonomous' | 'hitl'
    this.pendingApproval = null;
    this.lastExternalWeatherFetch = null;

    this.tools = {
      query_weather_radar: (forecast) => {
        const rainProb = Number(forecast?.rainProbability ?? 0);
        const hours = Number(forecast?.hoursToRain ?? 24);
        const imminent = rainProb >= 70 && hours <= 3;
        return {
          radarStatus: imminent ? 'HEAVY_PRECIPITATION_IMMINENT' : 'NO_SIGNIFICANT_PRECIPITATION',
          confidence: imminent ? 0.94 : 0.89,
          rainVolumeExpectedMm: Number(forecast?.expectedRainfallMm ?? 0),
          hoursToRain: hours,
          source: forecast?.source || 'Simulated Weather Radar'
        };
      },

      calculate_water_requirement: (moisture, cropType, feedbackScale = 1.0) => {
        const profile = getCropProfile(cropType);
        const safeMoisture = typeof moisture === 'number' ? moisture : profile.targetMoisture;
        const deficitPct = Math.max(0, parseFloat((profile.targetMoisture - safeMoisture).toFixed(1)));
        const litersNeeded = Math.round(deficitPct * profile.litersPerPct * feedbackScale);
        const rawDuration = Math.max(8, Math.round(litersNeeded * 0.22));
        return {
          cropType,
          targetMoisture: profile.targetMoisture,
          deficitPct,
          feedbackScale,
          litersNeeded,
          recommendedDurationSec: Math.min(profile.maxIrrigationDurationSec || 90, rawDuration)
        };
      },

      check_pest_spore_risk: (temp, humidity, cropType) => {
        const profile = getCropProfile(cropType);
        const heatStress = typeof temp === 'number' && temp >= (profile.heatStressTemp || 34);
        if (typeof humidity === 'number' && typeof temp === 'number' && humidity > 80 && temp >= 24 && temp <= 33) {
          return {
            riskLevel: 'CRITICAL',
            sporeIndex: Math.min(99, Math.round((humidity - 60) * 1.8 + (temp - 20) * 2.1)),
            heatStress,
            suspectedCondition: 'Fungal Blight-Conducive Environment (e.g., Phytophthora infestans)',
            diagnosticDisclaimer: 'Environmental sensor readings indicate elevated risk only and do not confirm plant disease without visual or lab inspection.',
            actionRequired: 'Activate preventive bio-fungicide mist shield & suspend overhead irrigation'
          };
        }
        if (heatStress) {
          return {
            riskLevel: 'ELEVATED_HEAT_STRESS',
            sporeIndex: 25,
            heatStress: true,
            suspectedCondition: 'High-Temperature Canopy Transpiration Stress',
            diagnosticDisclaimer: 'Environmental sensor readings indicate heat stress risk; verify leaf turgor manually.',
            actionRequired: 'Schedule evaporative cooling pulse irrigation if moisture allows'
          };
        }
        if (typeof humidity === 'number' && typeof temp === 'number' && humidity > 72 && temp >= 22 && temp <= 34) {
          return {
            riskLevel: 'ELEVATED',
            sporeIndex: Math.round((humidity - 55) * 1.4),
            heatStress: false,
            suspectedCondition: 'Elevated Moisture Watch',
            diagnosticDisclaimer: 'Environmental conditions only; does not confirm pathogen presence.',
            actionRequired: 'Increase canopy airflow monitoring'
          };
        }
        return {
          riskLevel: 'LOW',
          sporeIndex: 12,
          heatStress: false,
          suspectedCondition: 'None',
          diagnosticDisclaimer: 'Environmental conditions within nominal range.',
          actionRequired: 'Maintain routine passive monitor'
        };
      },

      calculate_npk_dosing: (npk, cropType) => {
        const profile = getCropProfile(cropType);
        const target = profile.npkTarget;
        const nVal = Number(npk?.nitrogen ?? target.nitrogen);
        const pVal = Number(npk?.phosphorus ?? target.phosphorus);
        const kVal = Number(npk?.potassium ?? target.potassium);

        const defN = Math.max(0, target.nitrogen - nVal);
        const defP = Math.max(0, target.phosphorus - pVal);
        const defK = Math.max(0, target.potassium - kVal);
        const deficientNutrients = [];
        if (nVal < target.nitrogen - 8) deficientNutrients.push('Nitrogen (N)');
        if (pVal < target.phosphorus - 6) deficientNutrients.push('Phosphorus (P)');
        if (kVal < target.potassium - 8) deficientNutrients.push('Potassium (K)');

        const needsFertigation = deficientNutrients.length > 0;
        const maxF = profile.maxFertilizerGrams || { nitrogen: 150, phosphorus: 90, potassium: 120 };
        return {
          needsFertigation,
          deficientNutrients,
          target,
          deficits: { nitrogen: defN, phosphorus: defP, potassium: defK },
          recipe: {
            nitrogenDoseGrams: Math.min(maxF.nitrogen, defN * 5),
            phosphorusDoseGrams: Math.min(maxF.phosphorus, defP * 3),
            potassiumDoseGrams: Math.min(maxF.potassium, defK * 4)
          }
        };
      }
    };

    // Specialized Agent Modules
    this.agents = {
      soilMonitoring: {
        name: 'Soil Monitoring Agent',
        analyze: (telemetry, profile, sensorValidation) => {
          if (!sensorValidation.valid) {
            return {
              agent: 'Soil Monitoring Agent',
              status: 'FAULT',
              sensorAnomaly: true,
              errors: sensorValidation.errors,
              droughtLevel: 'UNKNOWN',
              recommendation: 'HOLD_AND_INSPECT_SENSORS',
              summary: `Sensor anomaly detected (${sensorValidation.errors.join(', ')}). Blocking autonomous irrigation.`
            };
          }

          const moisture = telemetry.soilMoisture;
          const severeDrought = moisture < profile.minMoisture - 10;
          const deficit = moisture < profile.minMoisture;
          const optimal = moisture >= profile.targetMoisture;
          const overSaturated = moisture > profile.maxMoisture;

          let droughtLevel = 'OPTIMAL';
          let recommendation = 'MONITOR';
          if (severeDrought) {
            droughtLevel = 'SEVERE_DROUGHT';
            recommendation = 'URGENT_IRRIGATION';
          } else if (deficit) {
            droughtLevel = 'DEFICIT';
            recommendation = 'IRRIGATE';
          } else if (overSaturated) {
            droughtLevel = 'OVER_SATURATED';
            recommendation = 'STOP_IRRIGATION';
          }

          return {
            agent: 'Soil Monitoring Agent',
            status: severeDrought ? 'ALERT' : deficit ? 'WARNING' : 'NOMINAL',
            sensorAnomaly: false,
            soilMoisture: moisture,
            soilTemp: telemetry.soilTemp,
            droughtLevel,
            optimal,
            recommendation,
            summary: `Moisture ${moisture}% (Min ${profile.minMoisture}%, Target ${profile.targetMoisture}%), Soil Temp ${telemetry.soilTemp}°C -> ${droughtLevel}.`
          };
        }
      },

      weatherIntelligence: {
        name: 'Weather Intelligence Agent',
        analyze: (telemetry) => {
          const radar = this.tools.query_weather_radar(telemetry.weatherForecast);
          const rainIncoming = radar.radarStatus === 'HEAVY_PRECIPITATION_IMMINENT';
          return {
            agent: 'Weather Intelligence Agent',
            status: rainIncoming ? 'ADVISORY' : 'NOMINAL',
            rainIncoming,
            radar,
            recommendation: rainIncoming ? 'DEFER_IRRIGATION_FOR_RAIN' : 'CLEAR_FOR_FIELD_OPS',
            summary: rainIncoming
              ? `Rainstorm incoming (${telemetry.weatherForecast.rainProbability}% prob in ${telemetry.weatherForecast.hoursToRain}h, ~${telemetry.weatherForecast.expectedRainfallMm}mm). Defer irrigation.`
              : `Weather ${telemetry.weatherForecast.condition} (${telemetry.weatherForecast.rainProbability}% rain in ${telemetry.weatherForecast.hoursToRain}h).`
          };
        }
      },

      irrigationOptimization: {
        name: 'Irrigation Optimization Agent',
        analyze: (telemetry, profile, soilReport, weatherReport) => {
          if (soilReport.sensorAnomaly) {
            return {
              agent: 'Irrigation Optimization Agent',
              status: 'BLOCKED',
              action: 'IDLE',
              summary: 'Irrigation calculation suspended due to invalid sensor telemetry.'
            };
          }

          const feedbackScale = memoryManager.getIrrigationScale(telemetry.cropType);
          const waterReq = this.tools.calculate_water_requirement(telemetry.soilMoisture, telemetry.cropType, feedbackScale);

          if (weatherReport.rainIncoming && (soilReport.droughtLevel === 'DEFICIT' || soilReport.droughtLevel === 'SEVERE_DROUGHT' || telemetry.pumpStatus === 'ON')) {
            const litersSaved = Math.max(250, waterReq.litersNeeded);
            return {
              agent: 'Irrigation Optimization Agent',
              status: 'CONSERVATION_DELAY',
              action: 'DELAY_IRRIGATION_RAIN',
              litersSaved,
              waterReq,
              summary: `Deferring ${waterReq.litersNeeded}L cycle due to incoming rain; conserving ~${litersSaved}L.`
            };
          }

          if (soilReport.droughtLevel === 'SEVERE_DROUGHT' || soilReport.droughtLevel === 'DEFICIT') {
            const highHeat = telemetry.ambientTemp >= (profile.heatStressTemp || 34);
            return {
              agent: 'Irrigation Optimization Agent',
              status: 'ACTION_RECOMMENDED',
              action: 'START_IRRIGATION',
              pulsedDelivery: highHeat,
              waterReq,
              summary: `Recommend ${highHeat ? 'pulsed ' : ''}drip irrigation: ${waterReq.litersNeeded}L for ${waterReq.recommendedDurationSec}s (feedback scale ${feedbackScale}x).`
            };
          }

          if ((soilReport.optimal || soilReport.droughtLevel === 'OVER_SATURATED') && telemetry.pumpStatus === 'ON') {
            return {
              agent: 'Irrigation Optimization Agent',
              status: 'SHUTOFF_RECOMMENDED',
              action: 'STOP_IRRIGATION',
              waterReq,
              summary: `Target moisture reached (${telemetry.soilMoisture}%). Recommend stopping irrigation pump.`
            };
          }

          return {
            agent: 'Irrigation Optimization Agent',
            status: 'NOMINAL',
            action: 'IDLE',
            waterReq,
            summary: 'No irrigation required; moisture within crop target window.'
          };
        }
      },

      cropHealth: {
        name: 'Crop Health Agent',
        analyze: (telemetry, profile, sensorValidation) => {
          if (!sensorValidation.valid) {
            return {
              agent: 'Crop Health Agent',
              status: 'UNKNOWN',
              riskLevel: 'SENSOR_FAULT',
              diagnosticDisclaimer: 'Cannot evaluate crop microclimate while sensor telemetry is invalid.',
              recommendation: 'INSPECT_SENSORS',
              summary: 'Microclimate assessment paused due to sensor fault.'
            };
          }
          const pest = this.tools.check_pest_spore_risk(telemetry.ambientTemp, telemetry.humidity, telemetry.cropType);
          const tempRange = profile.optimalTempRange || [18, 30];
          const heatAdvisory = telemetry.ambientTemp > tempRange[1];
          return {
            agent: 'Crop Health Agent',
            status: pest.riskLevel === 'CRITICAL' ? 'ALERT' : pest.riskLevel.includes('ELEVATED') ? 'WARNING' : 'NOMINAL',
            ...pest,
            heatAdvisory,
            recommendation: pest.riskLevel === 'CRITICAL' ? 'TRIGGER_BIOSHIELD' : heatAdvisory ? 'HEAT_MITIGATION_MONITOR' : 'ROUTINE_MONITOR',
            summary: `${pest.suspectedCondition} (${pest.riskLevel}, score ${pest.sporeIndex}/100). ${pest.diagnosticDisclaimer}`
          };
        }
      },

      fertilizerRecommendation: {
        name: 'Fertilizer Recommendation Agent',
        analyze: (telemetry, _profile, sensorValidation) => {
          if (!sensorValidation.valid) {
            return {
              agent: 'Fertilizer Recommendation Agent',
              status: 'BLOCKED',
              needsFertigation: false,
              requiresApproval: true,
              summary: 'Nutrient dosing blocked until valid NPK and moisture sensors are restored.'
            };
          }
          const npkResult = this.tools.calculate_npk_dosing(telemetry.npk, telemetry.cropType);
          return {
            agent: 'Fertilizer Recommendation Agent',
            status: npkResult.needsFertigation ? 'ACTION_RECOMMENDED' : 'NOMINAL',
            requiresApproval: true,
            ...npkResult,
            summary: npkResult.needsFertigation
              ? `Deficiency in ${npkResult.deficientNutrients.join(', ')}. Proposed dose: +${npkResult.recipe.nitrogenDoseGrams}g N, +${npkResult.recipe.phosphorusDoseGrams}g P, +${npkResult.recipe.potassiumDoseGrams}g K (Approval Required).`
              : 'Soil NPK balanced against active crop targets.'
          };
        }
      }
    };
  }

  /**
   * Optionally fetches live OpenWeather forecast if OPENWEATHER_API_KEY is configured.
   */
  async syncExternalWeatherIfConfigured(simulator) {
    const apiKey = process.env.OPENWEATHER_API_KEY;
    if (!apiKey) return { fetched: false, reason: 'OPENWEATHER_API_KEY not configured' };

    const lat = process.env.FARM_LAT || '34.0922';
    const lon = process.env.FARM_LON || '-116.2432';
    try {
      const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&units=metric&cnt=2&appid=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return { fetched: false, status: res.status };
      const data = await res.json();
      const next = data?.list?.[0];
      if (!next) return { fetched: false, reason: 'Empty forecast' };

      const rainProb = Math.round((next.pop || 0) * 100);
      const rainMm = Number(next.rain?.['3h'] || 0);
      const patch = {
        condition: next.weather?.[0]?.description || 'Forecast Updated',
        rainProbability: rainProb,
        expectedRainfallMm: rainMm,
        hoursToRain: rainProb >= 50 ? 3 : 12,
        source: 'OpenWeatherMap API'
      };
      simulator.updateWeatherForecast(patch);
      this.lastExternalWeatherFetch = new Date().toISOString();
      return { fetched: true, patch };
    } catch (err) {
      return { fetched: false, error: err.message };
    }
  }

  setMode(mode) {
    if (mode === 'autonomous' || mode === 'hitl') {
      this.mode = mode;
      if (mode === 'autonomous' && this.pendingApproval && this.pendingApproval.primaryAction !== 'START_FERTIGATION') {
        this.pendingApproval = null;
      }
      this.emit('change', { type: 'mode', mode: this.mode, pendingApproval: this.pendingApproval });
    }
    return { mode: this.mode, pendingApproval: this.pendingApproval };
  }

  _computeRiskScores(telemetry, profile, cropHealthReport, fertReport) {
    const safeMoisture = typeof telemetry.soilMoisture === 'number' ? telemetry.soilMoisture : profile.minMoisture;
    const safeTemp = typeof telemetry.ambientTemp === 'number' && telemetry.ambientTemp > -20 ? telemetry.ambientTemp : 25;
    const safeHumidity = typeof telemetry.humidity === 'number' && telemetry.humidity <= 100 ? telemetry.humidity : 60;

    const moistureGap = Math.max(0, profile.targetMoisture - safeMoisture);
    const droughtRisk = Math.min(100, Math.round((moistureGap / profile.targetMoisture) * 100 + (safeTemp > 33 ? 18 : 0)));
    const pestRisk = cropHealthReport.sporeIndex || 10;
    const deficits = fertReport.deficits || { nitrogen: 0, phosphorus: 0, potassium: 0 };
    const nutrientRisk = Math.min(100, Math.round((deficits.nitrogen + deficits.phosphorus + deficits.potassium) * 1.6));
    const rainConflictScore = telemetry.weatherForecast.rainProbability >= 70 && telemetry.weatherForecast.hoursToRain <= 3
      ? telemetry.weatherForecast.rainProbability
      : 0;

    return {
      droughtRisk,
      pestRisk,
      nutrientRisk,
      rainConflictScore,
      evapotranspirationRate: parseFloat((0.18 * Math.max(1, safeTemp - 10) * (1 - safeHumidity / 140)).toFixed(2))
    };
  }

  /**
   * Decision Coordinator Agent (OODA Cycle)
   */
  processCycle(telemetry, options = {}) {
    const timestamp = new Date().toISOString();
    const profile = getCropProfile(telemetry.cropType);
    const sensorValidation = decisionValidator.validateTelemetry(telemetry);

    // Run 5 Specialized Agents
    const soilReport = this.agents.soilMonitoring.analyze(telemetry, profile, sensorValidation);
    const weatherReport = this.agents.weatherIntelligence.analyze(telemetry);
    const irrigationReport = this.agents.irrigationOptimization.analyze(telemetry, profile, soilReport, weatherReport);
    const cropHealthReport = this.agents.cropHealth.analyze(telemetry, profile, sensorValidation);
    const fertReport = this.agents.fertilizerRecommendation.analyze(telemetry, profile, sensorValidation);

    const agentReports = {
      soilMonitoring: soilReport,
      weatherIntelligence: weatherReport,
      irrigationOptimization: irrigationReport,
      cropHealth: cropHealthReport,
      fertilizerRecommendation: fertReport
    };

    const toolExecutions = [
      { tool: 'query_weather_radar', input: { ...telemetry.weatherForecast }, output: weatherReport.radar },
      { tool: 'check_pest_spore_risk', input: { temp: telemetry.ambientTemp, humidity: telemetry.humidity, cropType: telemetry.cropType }, output: cropHealthReport }
    ];
    if (irrigationReport.waterReq) {
      toolExecutions.push({
        tool: 'calculate_water_requirement',
        input: { moisture: telemetry.soilMoisture, cropType: telemetry.cropType },
        output: irrigationReport.waterReq
      });
    }
    if (fertReport.needsFertigation) {
      toolExecutions.push({
        tool: 'calculate_npk_dosing',
        input: { npk: telemetry.npk, cropType: telemetry.cropType },
        output: fertReport
      });
    }

    // Decision Coordinator: Resolve Conflicts & Prioritize Safety -> Crop Health -> Water Conservation -> Nutrition
    const reasoningSteps = [];
    const actionPlan = [];
    const conflictsResolved = [];
    let actionMeta = {};
    let primaryAction = 'IDLE';

    reasoningSteps.push(`[Soil Agent] ${soilReport.summary}`);
    reasoningSteps.push(`[Weather Agent] ${weatherReport.summary}`);
    reasoningSteps.push(`[Crop Health Agent] ${cropHealthReport.summary}`);
    if (fertReport.needsFertigation) {
      reasoningSteps.push(`[Fertilizer Agent] ${fertReport.summary}`);
    }

    if (soilReport.sensorAnomaly) {
      primaryAction = telemetry.pumpStatus === 'ON' ? 'STOP_IRRIGATION' : 'IDLE';
      conflictsResolved.push('Sensor failure detected -> overrode all automated actuation for failsafe hold.');
      reasoningSteps.push(`[Coordinator Safety] Sensor fault (${sensorValidation.errors.join('; ')}). Halting actuators and flagging maintenance.`);
      actionPlan.push('Hold automated irrigation and fertigation');
      actionPlan.push('Dispatch sensor maintenance alert');
    } else if (cropHealthReport.riskLevel === 'CRITICAL' && soilReport.droughtLevel !== 'SEVERE_DROUGHT') {
      primaryAction = 'TRIGGER_BIOSHIELD';
      if (soilReport.droughtLevel === 'DEFICIT') {
        conflictsResolved.push('Fungal spore risk vs. mild moisture deficit -> suspended overhead/drip watering and prioritized bio-shield.');
      }
      reasoningSteps.push(`[Coordinator] Prioritizing biosecurity mitigation (${cropHealthReport.suspectedCondition}).`);
      actionPlan.push('Suspend irrigation to reduce leaf wetness');
      actionPlan.push('Activate simulated Zone B Bio-Fungicide Mist Shield');
      actionPlan.push(cropHealthReport.diagnosticDisclaimer);
    } else if (irrigationReport.action === 'DELAY_IRRIGATION_RAIN') {
      primaryAction = 'DELAY_IRRIGATION_RAIN';
      actionMeta = { litersSaved: irrigationReport.litersSaved };
      conflictsResolved.push(`Low soil moisture (${telemetry.soilMoisture}%) vs. ${telemetry.weatherForecast.rainProbability}% incoming rain -> deferred pump to conserve ${irrigationReport.litersSaved}L.`);
      reasoningSteps.push(`[Coordinator Conflict Resolution] ${irrigationReport.summary}`);
      actionPlan.push('Defer irrigation pump activation');
      actionPlan.push(`Credit +${irrigationReport.litersSaved}L to water conservation ledger`);
    } else if (irrigationReport.action === 'START_IRRIGATION') {
      const req = irrigationReport.waterReq;
      if (fertReport.needsFertigation) {
        primaryAction = 'START_FERTIGATION';
        actionMeta = {
          irrigateAlso: true,
          durationSec: req.recommendedDurationSec,
          litersNeeded: req.litersNeeded,
          recipe: fertReport.recipe
        };
        conflictsResolved.push('Combined water deficit + NPK depletion -> scheduled joint fertigation cycle gated by human approval.');
        reasoningSteps.push('[Coordinator] Combining irrigation with precision NPK fertigation (awaiting operator approval).');
        actionPlan.push(`Irrigate ${req.litersNeeded}L (${req.recommendedDurationSec}s)`);
        actionPlan.push(`Inject N:+${fertReport.recipe.nitrogenDoseGrams}g P:+${fertReport.recipe.phosphorusDoseGrams}g K:+${fertReport.recipe.potassiumDoseGrams}g (Approval Required)`);
      } else {
        primaryAction = 'START_IRRIGATION';
        actionMeta = {
          durationSec: req.recommendedDurationSec,
          litersNeeded: req.litersNeeded,
          pulsedDelivery: irrigationReport.pulsedDelivery
        };
        if (cropHealthReport.heatStress) {
          conflictsResolved.push(`High heat (${telemetry.ambientTemp}°C) -> switched irrigation to pulsed delivery to curb evaporation.`);
        }
        reasoningSteps.push(`[Coordinator] ${irrigationReport.summary}`);
        actionPlan.push('Engage Solenoid Valve Zone A');
        actionPlan.push(`Run drip pump for ${req.recommendedDurationSec}s (${req.litersNeeded}L)`);
      }
    } else if (fertReport.needsFertigation) {
      primaryAction = 'START_FERTIGATION';
      actionMeta = { irrigateAlso: false, recipe: fertReport.recipe };
      reasoningSteps.push('[Coordinator] Soil moisture adequate; proposing standalone precision NPK fertigation (approval required).');
      actionPlan.push('Request operator approval for Zone C NPK injection');
      actionPlan.push(`Dose N:+${fertReport.recipe.nitrogenDoseGrams}g P:+${fertReport.recipe.phosphorusDoseGrams}g K:+${fertReport.recipe.potassiumDoseGrams}g`);
    } else if (irrigationReport.action === 'STOP_IRRIGATION') {
      primaryAction = 'STOP_IRRIGATION';
      reasoningSteps.push(`[Coordinator] ${irrigationReport.summary}`);
      actionPlan.push('Deactivate Drip Irrigation Pump & close Zone A valve');
    } else if (telemetry.fertigationPump === 'ON' && !fertReport.needsFertigation) {
      primaryAction = 'STOP_FERTIGATION';
      reasoningSteps.push('[Coordinator] Soil NPK restored within target range; stopping fertigation injector.');
      actionPlan.push('Stop Fertigation Injector Pump');
    } else if (telemetry.bioShieldStatus === 'ACTIVE' && cropHealthReport.riskLevel === 'LOW') {
      primaryAction = 'STOP_BIOSHIELD';
      reasoningSteps.push('[Coordinator] Microclimate risk normalized; returning bio-shield to standby.');
      actionPlan.push('Set Bio-Fungicide Shield to Standby');
    } else {
      reasoningSteps.push(`[Coordinator] Field nominal for ${telemetry.cropType}. Maintaining passive OODA telemetry monitoring.`);
      actionPlan.push('Continue passive monitoring');
    }

    // Safety Validator Gate
    const validation = decisionValidator.validateDecision({
      primaryAction,
      actionMeta,
      telemetry,
      mode: this.mode,
      bypassDuplicateCheck: Boolean(options.bypassDuplicateCheck)
    });

    const effectiveAction = validation.effectiveAction;
    actionMeta = validation.sanitizedMeta;

    let executionStatus = 'MONITORING';
    let approvalStatus = 'NOT_REQUIRED';
    if (validation.blocked) {
      executionStatus = validation.blockReason;
      approvalStatus = 'BLOCKED_BY_SAFETY';
      reasoningSteps.push(`[Safety Validator] Blocked (${validation.blockReason}). Effective action: ${effectiveAction}.`);
    } else if (validation.requiresHumanApproval) {
      executionStatus = 'AWAITING_APPROVAL';
      approvalStatus = 'PENDING';
      reasoningSteps.push(`[Safety Validator] Queued ${effectiveAction} for Human-in-the-Loop approval.`);
    } else if (effectiveAction !== 'IDLE') {
      executionStatus = 'EXECUTED';
      approvalStatus = 'AUTO_APPROVED';
    }

    const riskScores = this._computeRiskScores(telemetry, profile, cropHealthReport, fertReport);
    const signalClarity = Math.max(riskScores.droughtRisk, riskScores.pestRisk, riskScores.nutrientRisk, riskScores.rainConflictScore);
    const confidenceScore = soilReport.sensorAnomaly
      ? 0.42
      : parseFloat(Math.min(0.98, Math.max(0.82, 0.84 + (signalClarity / 100) * 0.13)).toFixed(2));

    const coordinatorReport = {
      agent: 'Decision Coordinator Agent',
      status: validation.blocked ? 'BLOCKED' : validation.requiresHumanApproval ? 'PENDING_APPROVAL' : effectiveAction === 'IDLE' ? 'NOMINAL' : 'EXECUTED',
      conflictsResolved,
      primaryAction: effectiveAction,
      executionStatus,
      approvalStatus,
      summary: reasoningSteps[reasoningSteps.length - 1]
    };

    const agentDecision = {
      id: `dec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp,
      agentId: 'AgriAgent-v3.0-MultiAgent',
      simulationMode: true,
      source: options.source || 'node-red',
      cropType: telemetry.cropType,
      primaryAction: effectiveAction,
      executionStatus,
      approvalStatus,
      mode: this.mode,
      confidenceScore,
      riskScores,
      conflictsResolved,
      agentReports: { ...agentReports, decisionCoordinator: coordinatorReport },
      validation,
      actionMeta,
      reasoningSteps,
      toolExecutions,
      actionPlan,
      telemetrySnapshot: {
        soilMoisture: telemetry.soilMoisture,
        soilTemp: telemetry.soilTemp,
        ambientTemp: telemetry.ambientTemp,
        humidity: telemetry.humidity,
        npk: telemetry.npk,
        weatherForecast: telemetry.weatherForecast,
        waterReservoirLevel: telemetry.waterReservoirLevel
      },
      summary: reasoningSteps[reasoningSteps.length - 1]
    };

    if (validation.requiresHumanApproval) {
      this.pendingApproval = {
        decisionId: agentDecision.id,
        timestamp,
        primaryAction: effectiveAction,
        cropType: telemetry.cropType,
        confidenceScore,
        summary: fertReport.needsFertigation && effectiveAction === 'START_FERTIGATION' ? fertReport.summary : agentDecision.summary,
        actionPlan,
        actionMeta
      };
    } else if (executionStatus === 'EXECUTED') {
      this.pendingApproval = null;
      decisionValidator.markExecuted(effectiveAction);
    }

    memoryManager.saveDecision(agentDecision, telemetry, null);
    memoryManager.recordAudit({
      actor: 'DecisionCoordinator',
      eventType: 'OODA_CYCLE',
      action: effectiveAction,
      status: executionStatus,
      details: { decisionId: agentDecision.id, conflictsResolved }
    });

    this.emit('change', {
      type: 'decision',
      decision: agentDecision,
      pendingApproval: this.pendingApproval
    });

    return agentDecision;
  }

  /**
   * Processes an externally orchestrated AI decision sent from n8n (POST /api/n8n/decision)
   * and still routes it through Safety Validator + MemoryManager before Node-RED executes it.
   */
  ingestExternalN8nDecision(payload = {}, telemetry) {
    const requestedAction = payload.primaryAction || 'IDLE';
    const profile = getCropProfile(telemetry.cropType);
    const sensorValidation = decisionValidator.validateTelemetry(telemetry);
    const validation = decisionValidator.validateDecision({
      primaryAction: requestedAction,
      actionMeta: payload.actionMeta || {},
      telemetry,
      mode: this.mode,
      bypassDuplicateCheck: Boolean(payload.bypassDuplicateCheck)
    });

    let executionStatus = 'MONITORING';
    let approvalStatus = 'NOT_REQUIRED';
    if (validation.blocked) {
      executionStatus = validation.blockReason;
      approvalStatus = 'BLOCKED_BY_SAFETY';
    } else if (validation.requiresHumanApproval) {
      executionStatus = 'AWAITING_APPROVAL';
      approvalStatus = 'PENDING';
    } else if (validation.effectiveAction !== 'IDLE') {
      executionStatus = 'EXECUTED';
      approvalStatus = 'N8N_VALIDATED';
      decisionValidator.markExecuted(validation.effectiveAction);
    }

    // Ensure 6-agent panels remain populated even if n8n sends a compact decision payload
    const soilReport = payload.agentReports?.soilMonitoring || this.agents.soilMonitoring.analyze(telemetry, profile, sensorValidation);
    const weatherReport = payload.agentReports?.weatherIntelligence || this.agents.weatherIntelligence.analyze(telemetry);
    const irrigationReport = payload.agentReports?.irrigationOptimization || this.agents.irrigationOptimization.analyze(telemetry, profile, soilReport, weatherReport);
    const cropHealthReport = payload.agentReports?.cropHealth || this.agents.cropHealth.analyze(telemetry, profile, sensorValidation);
    const fertReport = payload.agentReports?.fertilizerRecommendation || this.agents.fertilizerRecommendation.analyze(telemetry, profile, sensorValidation);

    const riskScores = payload.riskScores || this._computeRiskScores(telemetry, profile, cropHealthReport, fertReport);
    const decisionSummary = payload.summary || `n8n Orchestrator proposed ${requestedAction} -> ${executionStatus}`;

    const coordinatorReport = payload.agentReports?.decisionCoordinator || {
      agent: 'Decision Coordinator Agent',
      status: validation.blocked ? 'BLOCKED' : validation.requiresHumanApproval ? 'PENDING_APPROVAL' : validation.effectiveAction === 'IDLE' ? 'NOMINAL' : 'EXECUTED',
      conflictsResolved: payload.conflictsResolved || [],
      primaryAction: validation.effectiveAction,
      executionStatus,
      approvalStatus,
      summary: decisionSummary
    };

    const decision = {
      id: payload.id || `n8n_dec_${Date.now()}`,
      timestamp: new Date().toISOString(),
      agentId: payload.agentId || 'n8n-AI-Orchestrator',
      simulationMode: true,
      source: 'n8n',
      cropType: telemetry.cropType,
      primaryAction: validation.effectiveAction,
      executionStatus,
      approvalStatus,
      mode: this.mode,
      confidenceScore: Number(payload.confidenceScore || 0.91),
      riskScores,
      conflictsResolved: payload.conflictsResolved || [],
      agentReports: {
        soilMonitoring: soilReport,
        weatherIntelligence: weatherReport,
        irrigationOptimization: irrigationReport,
        cropHealth: cropHealthReport,
        fertilizerRecommendation: fertReport,
        decisionCoordinator: coordinatorReport
      },
      validation,
      actionMeta: validation.sanitizedMeta,
      reasoningSteps: Array.isArray(payload.reasoningSteps) ? payload.reasoningSteps : [decisionSummary],
      toolExecutions: payload.toolExecutions || [],
      actionPlan: payload.actionPlan || [validation.effectiveAction],
      telemetrySnapshot: {
        soilMoisture: telemetry.soilMoisture,
        soilTemp: telemetry.soilTemp,
        ambientTemp: telemetry.ambientTemp,
        humidity: telemetry.humidity,
        npk: telemetry.npk,
        weatherForecast: telemetry.weatherForecast,
        waterReservoirLevel: telemetry.waterReservoirLevel
      },
      summary: decisionSummary
    };

    if (validation.requiresHumanApproval) {
      this.pendingApproval = {
        decisionId: decision.id,
        timestamp: decision.timestamp,
        primaryAction: validation.effectiveAction,
        cropType: telemetry.cropType,
        confidenceScore: decision.confidenceScore,
        summary: decision.summary,
        actionPlan: decision.actionPlan,
        actionMeta: validation.sanitizedMeta
      };
    }

    memoryManager.saveDecision(decision, telemetry, null);
    memoryManager.recordAudit({
      actor: 'n8nOrchestrator',
      eventType: 'N8N_DECISION',
      action: validation.effectiveAction,
      status: executionStatus,
      details: { decisionId: decision.id, requestedAction }
    });
    memoryManager.recordN8nExecution({
      workflowName: payload.workflowName || 'smartagri_ai_orchestrator',
      triggerSource: 'n8n-webhook-callback',
      status: validation.blocked ? 'BLOCKED_BY_SAFETY' : 'SUCCESS',
      httpStatus: 200,
      summary: decision.summary
    });

    this.emit('change', { type: 'n8n_decision', decision, pendingApproval: this.pendingApproval });
    return decision;
  }

  resolveApproval(approved, simulator, operatorNote = '') {
    if (!this.pendingApproval) {
      return { success: false, message: 'No pending approval request.' };
    }
    const pending = this.pendingApproval;
    this.pendingApproval = null;

    const history = memoryManager.getDecisions(100);
    const logItem = history.find((m) => m.id === pending.decisionId);
    const beforeMoisture = simulator.getTelemetry({ record: false }).soilMoisture;
    let telemetry = simulator.getTelemetry({ record: false });

    if (approved) {
      telemetry = simulator.applyActuation(
        pending.primaryAction,
        pending.actionMeta?.durationSec || 10,
        pending.actionMeta || {}
      );
      decisionValidator.markExecuted(pending.primaryAction);
      if (logItem) {
        logItem.executionStatus = 'APPROVED_AND_EXECUTED';
        logItem.approvalStatus = 'APPROVED';
        logItem.actuatorResult = {
          simulationMode: true,
          pumpStatus: telemetry.pumpStatus,
          fertigationPump: telemetry.fertigationPump,
          bioShieldStatus: telemetry.bioShieldStatus
        };
        logItem.reasoningSteps.push(`[Human-in-the-Loop] Operator APPROVED ${pending.primaryAction}${operatorNote ? ` (${operatorNote})` : ''}. Simulated actuator executed.`);
        memoryManager.updateDecision(logItem);
      }
      if (pending.primaryAction === 'START_IRRIGATION' || pending.actionMeta?.irrigateAlso) {
        const profile = getCropProfile(telemetry.cropType);
        memoryManager.recordOutcomeFeedback({
          cropType: telemetry.cropType,
          action: pending.primaryAction,
          moistureBefore: beforeMoisture,
          moistureAfter: telemetry.soilMoisture,
          targetMoisture: profile.targetMoisture
        });
      }
    } else if (logItem) {
      logItem.executionStatus = 'REJECTED_BY_OPERATOR';
      logItem.approvalStatus = 'REJECTED';
      logItem.reasoningSteps.push(`[Human-in-the-Loop] Operator REJECTED ${pending.primaryAction}${operatorNote ? ` (${operatorNote})` : ''}. Field left in safe standby.`);
      memoryManager.updateDecision(logItem);
    }

    memoryManager.recordAudit({
      actor: 'Operator',
      eventType: 'HITL_APPROVAL',
      action: pending.primaryAction,
      status: approved ? 'APPROVED' : 'REJECTED',
      details: { decisionId: pending.decisionId, operatorNote }
    });

    this.emit('change', {
      type: 'approval',
      approved,
      decisionId: pending.decisionId,
      pendingApproval: null
    });

    return { success: true, approved, decision: logItem, telemetry };
  }

  async answerQuery(question, telemetry) {
    const q = (question || '').trim();
    if (!q) {
      return { answer: 'Ask me about specialized agent findings, rain overrides, water savings, pest risk, or NPK dosing.', source: 'system' };
    }

    const logs = memoryManager.getDecisions(5);
    const latest = logs[0] || null;
    const profile = getCropProfile(telemetry.cropType);

    if (process.env.GEMINI_API_KEY) {
      try {
        const prompt = [
          'You are AgriAgent-v3.0, coordinating 6 specialized SmartAgri agents (Soil, Weather, Irrigation, Crop Health, Fertilizer, Decision Coordinator).',
          `Simulation Mode: ${telemetry.simulationMode}`,
          `Active Crop: ${telemetry.cropType} (Min Moisture ${profile.minMoisture}%, Target ${profile.targetMoisture}%)`,
          `Telemetry: Moisture=${telemetry.soilMoisture}%, Temp=${telemetry.ambientTemp}C, Humidity=${telemetry.humidity}%, NPK=${JSON.stringify(telemetry.npk)}, Rain=${telemetry.weatherForecast.rainProbability}% in ${telemetry.weatherForecast.hoursToRain}h`,
          `Actuators (Simulated): Pump=${telemetry.pumpStatus}, Valve=${telemetry.valveStatus}, Fertigation=${telemetry.fertigationPump}, BioShield=${telemetry.bioShieldStatus}`,
          latest ? `Latest Coordinator Decision: ${latest.primaryAction} (${latest.executionStatus}) - ${latest.summary}` : 'No decisions yet.',
          `User question: ${q}`,
          'Answer concisely in 2-4 grounded sentences citing exact numbers. Never claim sensor readings alone confirm a plant disease.'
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
        // Fallback to deterministic grounded engine
      }
    }

    const lower = q.toLowerCase();
    let answer = '';

    if (lower.includes('why') || lower.includes('decision') || lower.includes('action') || lower.includes('pump') || lower.includes('irrigate')) {
      answer = latest
        ? `Coordinator chose ${latest.primaryAction} [${latest.executionStatus}, ${(latest.confidenceScore * 100).toFixed(0)}% confidence]. ${latest.summary}${latest.conflictsResolved?.length ? ' Conflicts resolved: ' + latest.conflictsResolved.join(' ') : ''}`
        : `No OODA cycle has run yet. Current moisture is ${telemetry.soilMoisture}% vs. ${profile.targetMoisture}% target.`;
    } else if (lower.includes('water') || lower.includes('save') || lower.includes('reservoir')) {
      answer = `Rain-conflict intelligence saved ${telemetry.totalWaterSavedLiters.toLocaleString()}L total (${telemetry.todayWaterUsedLiters}L used today across ${telemetry.totalIrrigationCycles} simulated cycles). Reservoir is at ${telemetry.waterReservoirLevel}% (${Math.round(telemetry.waterReservoirLevel * 50)}L / 5,000L).`;
    } else if (lower.includes('pest') || lower.includes('fung') || lower.includes('blight') || lower.includes('disease') || lower.includes('health')) {
      const pest = this.tools.check_pest_spore_risk(telemetry.ambientTemp, telemetry.humidity, telemetry.cropType);
      answer = `Crop Health Agent reports ${pest.suspectedCondition} (${pest.riskLevel}, score ${pest.sporeIndex}/100). ${pest.diagnosticDisclaimer}`;
    } else if (lower.includes('npk') || lower.includes('nutrient') || lower.includes('fertil')) {
      const npk = this.tools.calculate_npk_dosing(telemetry.npk, telemetry.cropType);
      answer = `Fertilizer Agent reads N:${telemetry.npk.nitrogen} / P:${telemetry.npk.phosphorus} / K:${telemetry.npk.potassium} vs. targets (${npk.target.nitrogen}/${npk.target.phosphorus}/${npk.target.potassium}). ${npk.needsFertigation ? `Recommended (approval-gated) dose: +${npk.recipe.nitrogenDoseGrams}g N, +${npk.recipe.phosphorusDoseGrams}g P, +${npk.recipe.potassiumDoseGrams}g K.` : 'Nutrients are balanced.'}`;
    } else {
      answer = `Field summary (${telemetry.cropType}): Moisture ${telemetry.soilMoisture}%, Temp ${telemetry.ambientTemp}°C, Humidity ${telemetry.humidity}%, Pest Index ${telemetry.pestRiskIndex}. ${latest ? `Latest Coordinator output: ${latest.primaryAction} (${latest.executionStatus}).` : ''}`;
    }

    return { answer, source: 'grounded-multi-agent-engine' };
  }

  getRecommendations() {
    const latest = memoryManager.getDecisions(1)[0] || null;
    return {
      simulationMode: true,
      latestDecision: latest,
      agentReports: latest?.agentReports || {},
      pendingApproval: this.pendingApproval,
      safety: decisionValidator.getSafetyStatus(),
      feedback: memoryManager.getFeedbackSummary()
    };
  }

  getMemoryHistory() {
    return memoryManager.getDecisions(50);
  }

  getStatus() {
    return {
      mode: this.mode,
      simulationMode: true,
      pendingApproval: this.pendingApproval,
      logCount: memoryManager.getDecisions(100).length,
      storageBackend: memoryManager.backend,
      safety: decisionValidator.getSafetyStatus(),
      feedback: memoryManager.getFeedbackSummary()
    };
  }

  clearMemory() {
    memoryManager.clearDecisions();
    this.pendingApproval = null;
    this.emit('change', { type: 'clear', pendingApproval: null });
    return { success: true, count: 0 };
  }
}

module.exports = new AgenticEngine();
