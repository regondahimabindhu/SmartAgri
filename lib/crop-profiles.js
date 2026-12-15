/**
 * Shared Crop Profile Baselines for Smart Agriculture Framework
 * Single source of truth for Simulator, Agentic Engine, Node-RED, and UI defaults.
 */

const CROP_PROFILES = {
  'Tomato (Flowering Stage)': {
    minMoisture: 35,
    targetMoisture: 50,
    maxMoisture: 75,
    npkTarget: { nitrogen: 40, phosphorus: 25, potassium: 45 },
    optimalTempRange: [20, 30],
    litersPerPct: 18.5,
    icon: '🍅'
  },
  'Paddy Rice (Submerged)': {
    minMoisture: 60,
    targetMoisture: 75,
    maxMoisture: 92,
    npkTarget: { nitrogen: 50, phosphorus: 30, potassium: 45 },
    optimalTempRange: [22, 34],
    litersPerPct: 26.0,
    icon: '🌾'
  },
  'Wheat (Tillering Stage)': {
    minMoisture: 25,
    targetMoisture: 40,
    maxMoisture: 65,
    npkTarget: { nitrogen: 38, phosphorus: 22, potassium: 40 },
    optimalTempRange: [15, 26],
    litersPerPct: 14.0,
    icon: '🍞'
  },
  'Lettuce (Vegetative)': {
    minMoisture: 45,
    targetMoisture: 60,
    maxMoisture: 80,
    npkTarget: { nitrogen: 42, phosphorus: 24, potassium: 42 },
    optimalTempRange: [14, 24],
    litersPerPct: 16.0,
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
