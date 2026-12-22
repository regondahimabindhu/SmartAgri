const EventEmitter = require('events');
const { CROP_PROFILES, getCropProfile } = require('./crop-profiles');

/**
 * IoT Field Simulator for Agentic AI Smart Agriculture
 * Explicitly flags all telemetry and relay actuations as SIMULATION MODE (no physical hardware attached).
 */
class FieldSimulator extends EventEmitter {
  constructor() {
    super();
    this.history = [];
    this.state = {
      simulationMode: true,
      hardwareDisclaimer: 'SIMULATED_ACTUATOR_ONLY',
      cropType: 'Tomato (Flowering Stage)',
      activeScenario: 'normal',
      scenarioLocked: false,
      sensorFault: false,
      soilMoisture: 45.0,          // %
      soilTemp: 24.5,              // °C
      ambientTemp: 27.0,           // °C
      humidity: 64.0,              // %
      npk: { nitrogen: 45, phosphorus: 30, potassium: 50 }, // mg/kg
      weatherForecast: {
        condition: 'Partly Cloudy',
        rainProbability: 15,       // %
        expectedRainfallMm: 0,
        hoursToRain: 12,
        source: 'Simulated Weather Radar'
      },
      waterReservoirLevel: 85,     // %
      pumpStatus: 'OFF',
      valveStatus: 'CLOSED',
      fertigationPump: 'OFF',
      bioShieldStatus: 'STANDBY',
      emergencyStopActive: false,
      pestRiskIndex: 'LOW',
      totalWaterSavedLiters: 1420,
      totalWaterUsedLiters: 4860,
      todayWaterUsedLiters: 210,
      lastCycleLiters: 0,
      totalIrrigationCycles: 34,
      lastAgentAction: 'Monitoring field condition',
      lastReasoning: 'Soil moisture is within acceptable threshold. Rain risk low.',
      timestamp: new Date().toISOString()
    };
    this._recordHistory('INIT');
  }

  _buildZonesSnapshot() {
    const baseMoisture = typeof this.state.soilMoisture === 'number' ? this.state.soilMoisture : 0;
    const zoneAMoisture = parseFloat(baseMoisture.toFixed(1));
    const zoneBMoisture = parseFloat(Math.min(100, Math.max(10, baseMoisture + 2.4)).toFixed(1));
    const zoneCMoisture = parseFloat(Math.min(100, Math.max(10, baseMoisture - 1.8)).toFixed(1));

    return [
      {
        id: 'Zone A',
        name: 'North Drip Plot',
        moisture: zoneAMoisture,
        valve: this.state.valveStatus.includes('OPEN') ? 'OPEN' : 'CLOSED',
        irrigating: this.state.pumpStatus === 'ON'
      },
      {
        id: 'Zone B',
        name: 'Canopy & Biosecurity',
        moisture: zoneBMoisture,
        valve: this.state.bioShieldStatus === 'ACTIVE' ? 'MISTING' : 'STANDBY',
        bioShieldActive: this.state.bioShieldStatus === 'ACTIVE'
      },
      {
        id: 'Zone C',
        name: 'Fertigation Sector',
        moisture: zoneCMoisture,
        valve: this.state.fertigationPump === 'ON' ? 'DOSING' : 'CLOSED',
        fertigating: this.state.fertigationPump === 'ON'
      }
    ];
  }

  _recordHistory(eventMarker = null) {
    this.history.push({
      timestamp: this.state.timestamp,
      soilMoisture: typeof this.state.soilMoisture === 'number' ? this.state.soilMoisture : 0,
      ambientTemp: typeof this.state.ambientTemp === 'number' ? this.state.ambientTemp : 0,
      humidity: typeof this.state.humidity === 'number' ? this.state.humidity : 0,
      rainProbability: this.state.weatherForecast.rainProbability,
      nitrogen: typeof this.state.npk.nitrogen === 'number' ? this.state.npk.nitrogen : 0,
      eventMarker
    });
    if (this.history.length > 40) {
      this.history.shift();
    }
  }

  _clampState() {
    if (!this.state.sensorFault) {
      this.state.soilMoisture = Math.min(100, Math.max(10, parseFloat(Number(this.state.soilMoisture).toFixed(1))));
      this.state.soilTemp = parseFloat(Number(this.state.soilTemp).toFixed(1));
      this.state.ambientTemp = Math.min(50, Math.max(5, parseFloat(Number(this.state.ambientTemp).toFixed(1))));
      this.state.humidity = Math.min(100, Math.max(15, parseFloat(Number(this.state.humidity).toFixed(1))));
      this.state.npk.nitrogen = Math.min(100, Math.max(5, Math.round(this.state.npk.nitrogen)));
      this.state.npk.phosphorus = Math.min(100, Math.max(5, Math.round(this.state.npk.phosphorus)));
      this.state.npk.potassium = Math.min(100, Math.max(5, Math.round(this.state.npk.potassium)));
    }
    this.state.waterReservoirLevel = Math.min(100, Math.max(5, parseFloat(Number(this.state.waterReservoirLevel).toFixed(1))));
    this.state.weatherForecast.rainProbability = Math.min(100, Math.max(0, Math.round(this.state.weatherForecast.rainProbability)));
    this.state.weatherForecast.hoursToRain = Math.min(72, Math.max(0, Number(this.state.weatherForecast.hoursToRain)));
    this.state.timestamp = new Date().toISOString();
  }

  _snapshot() {
    const profile = getCropProfile(this.state.cropType);
    return {
      ...this.state,
      npk: { ...this.state.npk },
      weatherForecast: { ...this.state.weatherForecast },
      cropProfile: profile,
      zones: this._buildZonesSnapshot(),
      history: [...this.history]
    };
  }

  _emitChange(eventType = 'telemetry') {
    const snap = this._snapshot();
    this.emit('change', { type: eventType, telemetry: snap });
    return snap;
  }

  getTelemetry({ record = true } = {}) {
    if (!this.state.sensorFault) {
      if (!this.state.scenarioLocked) {
        this.state.soilTemp += (Math.random() - 0.5) * 0.2;
        this.state.ambientTemp += (Math.random() - 0.5) * 0.3;
        this.state.humidity += (Math.random() - 0.5) * 0.5;

        if (this.state.pumpStatus === 'OFF' && this.state.soilMoisture > 15) {
          const evapLoss = this.state.ambientTemp > 33 ? 0.25 : 0.1;
          this.state.soilMoisture -= evapLoss;
        }
      }

      // Active simulated pump always hydrates soil gradually until stopped
      if (this.state.pumpStatus === 'ON') {
        this.state.soilMoisture = Math.min(90, this.state.soilMoisture + 2.0);
        this.state.waterReservoirLevel = Math.max(5, this.state.waterReservoirLevel - 0.3);
      }
    }

    if (this.state.sensorFault) {
      this.state.pestRiskIndex = 'SENSOR_FAULT';
    } else if (this.state.humidity > 80 && this.state.ambientTemp >= 24 && this.state.ambientTemp <= 33) {
      this.state.pestRiskIndex = 'HIGH (Fungal Spore Risk)';
    } else if (this.state.humidity > 72 && this.state.ambientTemp >= 22) {
      this.state.pestRiskIndex = 'ELEVATED';
    } else {
      this.state.pestRiskIndex = 'LOW';
    }

    this._clampState();
    if (record) {
      this._recordHistory();
    }
    return this._snapshot();
  }

  updateWeatherForecast(forecastPatch = {}) {
    this.state.weatherForecast = { ...this.state.weatherForecast, ...forecastPatch };
    return this._emitChange('weather');
  }

  updateTelemetryPatch(patch = {}) {
    this.state.scenarioLocked = true;
    this.state.sensorFault = false;
    this.state.activeScenario = 'custom';

    if (patch.soilMoisture !== undefined) this.state.soilMoisture = Number(patch.soilMoisture);
    if (patch.soilTemp !== undefined) this.state.soilTemp = Number(patch.soilTemp);
    if (patch.ambientTemp !== undefined) this.state.ambientTemp = Number(patch.ambientTemp);
    if (patch.humidity !== undefined) this.state.humidity = Number(patch.humidity);
    if (patch.rainProbability !== undefined) {
      this.state.weatherForecast.rainProbability = Number(patch.rainProbability);
      this.state.weatherForecast.condition = this.state.weatherForecast.rainProbability >= 70
        ? 'Thunderstorm Approaching'
        : this.state.weatherForecast.rainProbability >= 40
          ? 'Humid & Overcast'
          : 'Partly Cloudy';
      this.state.weatherForecast.expectedRainfallMm = this.state.weatherForecast.rainProbability >= 70 ? 25 : 0;
    }
    if (patch.hoursToRain !== undefined) this.state.weatherForecast.hoursToRain = Number(patch.hoursToRain);
    if (patch.waterReservoirLevel !== undefined) this.state.waterReservoirLevel = Number(patch.waterReservoirLevel);
    if (patch.nitrogen !== undefined) this.state.npk.nitrogen = Number(patch.nitrogen);
    if (patch.phosphorus !== undefined) this.state.npk.phosphorus = Number(patch.phosphorus);
    if (patch.potassium !== undefined) this.state.npk.potassium = Number(patch.potassium);

    this.state.lastAgentAction = 'Live simulated sensor telemetry adjusted via What-If controls';
    this.getTelemetry({ record: false });
    this._recordHistory('SLIDER_ADJUST');
    return this._emitChange('telemetry');
  }

  applyActuation(action, durationSec = 10, meta = {}) {
    let marker = action;

    if (action === 'EMERGENCY_STOP') {
      this.state.emergencyStopActive = true;
      this.state.pumpStatus = 'OFF';
      this.state.valveStatus = 'CLOSED';
      this.state.fertigationPump = 'OFF';
      this.state.bioShieldStatus = 'STANDBY';
      this.state.lastAgentAction = '[SIMULATED] EMERGENCY PUMP SHUTDOWN executed';
    } else if (action === 'CLEAR_EMERGENCY_STOP') {
      this.state.emergencyStopActive = false;
      this.state.lastAgentAction = 'Emergency lock cleared by operator';
    } else if (action === 'START_IRRIGATION') {
      const litersApplied = Math.max(40, Math.round(Number(meta.litersNeeded || durationSec * 4)));
      this.state.pumpStatus = 'ON';
      this.state.valveStatus = 'OPEN (Zone A)';
      this.state.bioShieldStatus = 'STANDBY';
      this.state.soilMoisture = Math.min(85, parseFloat(((this.state.soilMoisture || 20) + 12).toFixed(1)));
      this.state.waterReservoirLevel = Math.max(10, parseFloat((this.state.waterReservoirLevel - litersApplied / 50).toFixed(1)));
      this.state.lastCycleLiters = litersApplied;
      this.state.todayWaterUsedLiters += litersApplied;
      this.state.totalWaterUsedLiters += litersApplied;
      this.state.totalIrrigationCycles += 1;
      this.state.lastAgentAction = `[SIMULATED] Irrigation executed for ${durationSec}s (${litersApplied}L)`;
    } else if (action === 'STOP_IRRIGATION') {
      this.state.pumpStatus = 'OFF';
      this.state.valveStatus = 'CLOSED';
      this.state.lastAgentAction = '[SIMULATED] Irrigation pump deactivated';
    } else if (action === 'START_FERTIGATION') {
      this.state.fertigationPump = 'ON';
      if (meta.irrigateAlso) {
        const litersApplied = Math.max(30, Math.round(Number(meta.litersNeeded || 80)));
        this.state.pumpStatus = 'ON';
        this.state.valveStatus = 'OPEN (Zone A+C)';
        this.state.soilMoisture = Math.min(85, parseFloat(((this.state.soilMoisture || 25) + 10).toFixed(1)));
        this.state.waterReservoirLevel = Math.max(10, parseFloat((this.state.waterReservoirLevel - litersApplied / 50).toFixed(1)));
        this.state.lastCycleLiters = litersApplied;
        this.state.todayWaterUsedLiters += litersApplied;
        this.state.totalWaterUsedLiters += litersApplied;
      }
      this.state.npk.nitrogen = Math.min(90, this.state.npk.nitrogen + 18);
      this.state.npk.phosphorus = Math.min(80, this.state.npk.phosphorus + 12);
      this.state.npk.potassium = Math.min(90, this.state.npk.potassium + 16);
      this.state.totalIrrigationCycles += 1;
      this.state.lastAgentAction = '[SIMULATED] Approved NPK fertigation dosing applied';
    } else if (action === 'STOP_FERTIGATION') {
      this.state.fertigationPump = 'OFF';
      this.state.lastAgentAction = '[SIMULATED] Fertigation dosing completed';
    } else if (action === 'DELAY_IRRIGATION_RAIN') {
      this.state.pumpStatus = 'OFF';
      this.state.valveStatus = 'CLOSED';
      const litersSaved = meta.litersSaved || 250;
      this.state.totalWaterSavedLiters += litersSaved;
      this.state.lastAgentAction = `[SIMULATED] Irrigation deferred due to rain forecast (Saved ${litersSaved}L)`;
    } else if (action === 'TRIGGER_BIOSHIELD') {
      this.state.bioShieldStatus = 'ACTIVE';
      this.state.pumpStatus = 'OFF';
      this.state.valveStatus = 'CLOSED';
      this.state.lastAgentAction = '[SIMULATED] Bio-fungicide mist shield activated & irrigation suspended';
    } else if (action === 'STOP_BIOSHIELD') {
      this.state.bioShieldStatus = 'STANDBY';
      this.state.lastAgentAction = '[SIMULATED] Bio-fungicide shield returned to standby';
    } else {
      marker = null;
    }

    this.getTelemetry({ record: false });
    this._recordHistory(marker);
    return this._emitChange('actuation');
  }

  setCrop(cropName) {
    if (CROP_PROFILES[cropName]) {
      this.state.cropType = cropName;
      this.state.lastAgentAction = `Crop profile updated to ${cropName}`;
    }
    this.getTelemetry({ record: false });
    this._recordHistory('CROP_SWITCH');
    return this._emitChange('crop');
  }

  injectScenario(scenarioType) {
    this.state.scenarioLocked = true;
    this.state.sensorFault = false;
    this.state.activeScenario = scenarioType || 'normal';
    this.state.pumpStatus = 'OFF';
    this.state.valveStatus = 'CLOSED';
    this.state.fertigationPump = 'OFF';
    this.state.bioShieldStatus = 'STANDBY';

    switch (scenarioType) {
      case 'drought':
        this.state.soilMoisture = 22.0;
        this.state.soilTemp = 29.0;
        this.state.ambientTemp = 36.0;
        this.state.humidity = 75.0;
        this.state.npk = { nitrogen: 45, phosphorus: 30, potassium: 50 };
        this.state.weatherForecast = {
          condition: 'Heatwave / Clear Sky',
          rainProbability: 10,
          expectedRainfallMm: 0,
          hoursToRain: 48,
          source: 'Simulated Weather Radar'
        };
        this.state.lastAgentAction = 'Scenario Injected: Severe Drought & Heat Stress (22% Moisture, 36°C)';
        break;

      case 'rain_approaching':
        this.state.soilMoisture = 26.0;
        this.state.soilTemp = 22.5;
        this.state.ambientTemp = 23.0;
        this.state.humidity = 78.0;
        this.state.npk = { nitrogen: 45, phosphorus: 30, potassium: 50 };
        this.state.weatherForecast = {
          condition: 'Thunderstorm Approaching',
          rainProbability: 92,
          expectedRainfallMm: 28,
          hoursToRain: 2,
          source: 'Simulated Weather Radar'
        };
        this.state.lastAgentAction = 'Scenario Injected: Low Moisture + Incoming Heavy Rain in 2h';
        break;

      case 'pest_outbreak':
        this.state.soilMoisture = 55.0;
        this.state.soilTemp = 26.0;
        this.state.ambientTemp = 31.0;
        this.state.humidity = 91.0;
        this.state.npk = { nitrogen: 45, phosphorus: 30, potassium: 50 };
        this.state.weatherForecast = {
          condition: 'Humid & Overcast',
          rainProbability: 40,
          expectedRainfallMm: 5,
          hoursToRain: 6,
          source: 'Simulated Weather Radar'
        };
        this.state.lastAgentAction = 'Scenario Injected: High Humidity Fungal Disease Risk';
        break;

      case 'npk_deficiency':
        this.state.soilMoisture = 48.0;
        this.state.soilTemp = 24.0;
        this.state.ambientTemp = 26.5;
        this.state.humidity = 62.0;
        this.state.npk = { nitrogen: 18, phosphorus: 12, potassium: 22 };
        this.state.weatherForecast = {
          condition: 'Partly Cloudy',
          rainProbability: 15,
          expectedRainfallMm: 0,
          hoursToRain: 12,
          source: 'Simulated Weather Radar'
        };
        this.state.lastAgentAction = 'Scenario Injected: Combined NPK Critical Deficiency';
        break;

      case 'nitrogen_deficiency':
        this.state.soilMoisture = 48.0;
        this.state.ambientTemp = 26.0;
        this.state.humidity = 60.0;
        this.state.npk = { nitrogen: 14, phosphorus: 30, potassium: 48 };
        this.state.weatherForecast = { condition: 'Partly Cloudy', rainProbability: 15, expectedRainfallMm: 0, hoursToRain: 12, source: 'Simulated Weather Radar' };
        this.state.lastAgentAction = 'Scenario Injected: Nitrogen (N) Deficiency';
        break;

      case 'phosphorus_deficiency':
        this.state.soilMoisture = 48.0;
        this.state.ambientTemp = 26.0;
        this.state.humidity = 60.0;
        this.state.npk = { nitrogen: 45, phosphorus: 9, potassium: 48 };
        this.state.weatherForecast = { condition: 'Partly Cloudy', rainProbability: 15, expectedRainfallMm: 0, hoursToRain: 12, source: 'Simulated Weather Radar' };
        this.state.lastAgentAction = 'Scenario Injected: Phosphorus (P) Deficiency';
        break;

      case 'potassium_deficiency':
        this.state.soilMoisture = 48.0;
        this.state.ambientTemp = 26.0;
        this.state.humidity = 60.0;
        this.state.npk = { nitrogen: 45, phosphorus: 30, potassium: 16 };
        this.state.weatherForecast = { condition: 'Partly Cloudy', rainProbability: 15, expectedRainfallMm: 0, hoursToRain: 12, source: 'Simulated Weather Radar' };
        this.state.lastAgentAction = 'Scenario Injected: Potassium (K) Deficiency';
        break;

      case 'heat_stress':
        this.state.soilMoisture = 40.0;
        this.state.soilTemp = 33.5;
        this.state.ambientTemp = 39.5;
        this.state.humidity = 34.0;
        this.state.npk = { nitrogen: 45, phosphorus: 30, potassium: 50 };
        this.state.weatherForecast = { condition: 'Extreme Heat Advisory', rainProbability: 5, expectedRainfallMm: 0, hoursToRain: 48, source: 'Simulated Weather Radar' };
        this.state.lastAgentAction = 'Scenario Injected: High-Temperature Crop Stress (39.5°C)';
        break;

      case 'sensor_failure':
        this.state.sensorFault = true;
        this.state.soilMoisture = null;
        this.state.ambientTemp = -99;
        this.state.humidity = 140;
        this.state.lastAgentAction = 'Scenario Injected: Sensor Failure / Corrupt Telemetry';
        break;

      case 'normal':
      default:
        this.state.activeScenario = 'normal';
        this.state.scenarioLocked = false;
        this.state.soilMoisture = 45.0;
        this.state.soilTemp = 24.5;
        this.state.ambientTemp = 26.0;
        this.state.humidity = 60.0;
        this.state.npk = { nitrogen: 45, phosphorus: 30, potassium: 50 };
        this.state.weatherForecast = {
          condition: 'Partly Cloudy',
          rainProbability: 15,
          expectedRainfallMm: 0,
          hoursToRain: 12,
          source: 'Simulated Weather Radar'
        };
        this.state.lastAgentAction = 'Scenario Reset: Normal Optimal Field Conditions';
        break;
    }

    this.getTelemetry({ record: false });
    this._recordHistory(`SCENARIO:${scenarioType}`);
    return this._emitChange('scenario');
  }
}

module.exports = new FieldSimulator();
