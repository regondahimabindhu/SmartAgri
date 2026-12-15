/**
 * Shared Crop Profile Baselines & Safety Limits for Smart Agriculture Framework
 * Single source of truth for Simulator, Specialized AI Agents, Decision Validator, Node-RED, and UI.
 */

const CROP_PROFILES = {
  'Tomato (Flowering Stage)': {
    minMoisture: 35,
    targetMoisture: 50,
    maxMoisture: 75,
    npkTarget: { nitrogen: 40, phosphorus: 25, potassium: 45 },
    optimalTempRange: [20, 30],
    heatStressTemp: 34,
    litersPerPct: 18.5,
    maxIrrigationDurationSec: 90,
    maxFertilizerGrams: { nitrogen: 150, phosphorus: 90, potassium: 120 },
    icon: '🍅'
  },
  'Paddy Rice (Submerged)': {
    minMoisture: 60,
    targetMoisture: 75,
    maxMoisture: 92,
    npkTarget: { nitrogen: 50, phosphorus: 30, potassium: 45 },
    optimalTempRange: [22, 34],
    heatStressTemp: 36,
    litersPerPct: 26.0,
    maxIrrigationDurationSec: 120,
    maxFertilizerGrams: { nitrogen: 180, phosphorus: 100, potassium: 130 },
    icon: '🌾'
  },
  'Wheat (Tillering Stage)': {
    minMoisture: 25,
    targetMoisture: 40,
    maxMoisture: 65,
    npkTarget: { nitrogen: 38, phosphorus: 22, potassium: 40 },
    optimalTempRange: [15, 26],
    heatStressTemp: 31,
    litersPerPct: 14.0,
    maxIrrigationDurationSec: 75,
    maxFertilizerGrams: { nitrogen: 140, phosphorus: 80, potassium: 110 },
    icon: '🍞'
  },
  'Lettuce (Vegetative)': {
    minMoisture: 45,
    targetMoisture: 60,
    maxMoisture: 80,
    npkTarget: { nitrogen: 42, phosphorus: 24, potassium: 42 },
    optimalTempRange: [14, 24],
    heatStressTemp: 28,
    litersPerPct: 16.0,
    maxIrrigationDurationSec: 70,
    maxFertilizerGrams: { nitrogen: 130, phosphorus: 75, potassium: 105 },
    icon: '🥬'
  }
};

function getCropProfile(cropName) {
  return CROP_PROFILES[cropName] || CROP_PROFILES['Tomato (Flowering Stage)'];
}

module.exports = {
  CROP_PROFILES,
  getCropProfile
};
