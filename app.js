// =========================================================================
// 1. BLE CONFIGURATION & APPLICATION STATE
// =========================================================================
const BLE_CONFIG = {
  deviceName: 'KOSHAN',
  serviceUUID: '19b10000-e8f2-537e-4f6c-d104768a1214',
  commandCharUUID: '19b10001-e8f2-537e-4f6c-d104768a1214',
};
const MAX_BPM = 200;

const state = {
  device: null,
  server: null,
  service: null,
  commandChar: null,
  isConnected: false,
  isDemoMode: false,
  bpm: 60,
  playUpstrum: false, // false = 0, true = 1
  sheetSections: [
    { bpm: '90', upstrum: true, beats: '4', pause: '0', pauseUnit: 'beats' },
    { bpm: '120', upstrum: false, beats: '8', pause: '0', pauseUnit: 'beats' },
    { bpm: '90', upstrum: true, beats: '4', pause: '0', pauseUnit: 'beats' },
  ],
  mainAngle: 0,       // 0 - 130 deg (firmware MAIN range)
  microAngle: 144,    // 0 - 180 deg (firmware PICK_UP ~144°)
  currentMode: 'IDLE', // 'IDLE' | 'STANDARD' | 'SHEET' | 'DEBUG'
  metronomeTimer: null,
  beatIsDown: true,
  liveUpdateDebounce: null,
  debugAngleThrottle: null,
  lastSentDebugPayload: '',
  notificationHandler: null,
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

// DOM Elements
const el = {
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  connectBtn: document.getElementById('connectBtn'),
  connectBtnText: document.getElementById('connectBtnText'),
  demoModeBtn: document.getElementById('demoModeBtn'),
  envNoticeText: document.getElementById('envNoticeText'),
  activeModeBadge: document.getElementById('activeModeBadge'),
  bpmSlider: document.getElementById('bpmSlider'),
  bpmInput: document.getElementById('bpmInput'),
  halfBeatMsLabel: document.getElementById('halfBeatMsLabel'),
  upstrumToggle: document.getElementById('upstrumToggle'),
  upstrumKnob: document.getElementById('upstrumKnob'),
  upstrumFlagBadge: document.getElementById('upstrumFlagBadge'),
  upstrumDesc: document.getElementById('upstrumDesc'),
  startStandardBtn: document.getElementById('startStandardBtn'),
  startStandardBtnText: document.getElementById('startStandardBtnText'),
  debugBtnText: document.getElementById('debugBtnText'),
  debugControlsPanel: document.getElementById('debugControlsPanel'),
  mainAngleSlider: document.getElementById('mainAngleSlider'),
  mainAngleInput: document.getElementById('mainAngleInput'),
  mainPulseLabel: document.getElementById('mainPulseLabel'),
  microAngleSlider: document.getElementById('microAngleSlider'),
  microAngleInput: document.getElementById('microAngleInput'),
  microPulseLabel: document.getElementById('microPulseLabel'),
  mainServoArmSvg: document.getElementById('mainServoArmSvg'),
  microServoArmSvg: document.getElementById('microServoArmSvg'),
  beatRing: document.getElementById('beatRing'),
  beatCore: document.getElementById('beatCore'),
  beatDirectionLabel: document.getElementById('beatDirectionLabel'),
  bleConsole: document.getElementById('bleConsole'),
  sheetSections: document.getElementById('sheetSections'),
  sheetScore: document.getElementById('sheetScore'),
  sheetSectionCount: document.getElementById('sheetSectionCount'),
  addSheetSectionBtn: document.getElementById('addSheetSectionBtn'),
  sheetCommandPreview: document.getElementById('sheetCommandPreview'),
  sheetCommandLength: document.getElementById('sheetCommandLength'),
  startSheetBtn: document.getElementById('startSheetBtn'),
  sheetModeHint: document.getElementById('sheetModeHint'),
};

// =========================================================================
// 2. INITIALIZATION & ENVIRONMENT CHECK
// =========================================================================
window.addEventListener('DOMContentLoaded', () => {
  if (!('bluetooth' in navigator)) {
    el.envNoticeText.innerHTML =
      '<span class="text-amber-300 font-semibold">Web Bluetooth API not detected</span> in this browser/context. Use <strong class="text-white">Chrome or Edge</strong> standalone, or click <strong class="text-amber-300">Demo Mode</strong> to simulate hardware.';
    logMessage('SYS', 'Web Bluetooth unavailable in this environment. Demo Mode ready.');
  } else {
    logMessage('SYS', 'Web Bluetooth API ready. Power on KOSHAN_EDD and click "Connect BLE".');
  }

  updateBpmUI(60, false);
  updateDebugServoUI(0, 144, null);
  renderSheetEditor();
  refreshSheetPreview();
  el.sheetSections.addEventListener('input', handleSheetSectionInput);
  el.sheetSections.addEventListener('change', handleSheetSectionInput);
});

// =========================================================================
// 3. LOGGING UTILITY
// =========================================================================
function logMessage(type, message) {
  const now = new Date();
  const timestamp = now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0');

  const row = document.createElement('div');
  row.className = 'flex items-start gap-2 leading-relaxed border-b border-slate-900/80 pb-1';

  let badgeClass = 'text-slate-400';
  let msgClass = 'text-slate-300';

  if (type === 'TX') {
    badgeClass = 'text-sky-400 font-bold';
    msgClass = 'text-sky-200';
  } else if (type === 'RX') {
    badgeClass = 'text-emerald-400 font-bold';
    msgClass = 'text-emerald-200';
  } else if (type === 'ERR') {
    badgeClass = 'text-rose-400 font-bold';
    msgClass = 'text-rose-300';
  } else if (type === 'SYS') {
    badgeClass = 'text-amber-400 font-bold';
    msgClass = 'text-slate-300';
  }

  row.innerHTML = `
    <span class="text-slate-500 shrink-0">[${timestamp}]</span>
    <span class="${badgeClass} shrink-0 w-7">${type}</span>
    <span class="${msgClass} break-all">${escapeHtml(message)}</span>
  `;

  el.bleConsole.appendChild(row);
  el.bleConsole.scrollTop = el.bleConsole.scrollHeight;
}

function clearConsole() {
  el.bleConsole.innerHTML = '';
  logMessage('SYS', 'Console cleared.');
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// =========================================================================
// 4. WEB BLUETOOTH CONNECTION & DEMO MODE
// =========================================================================
function setConnectionStatus(status) {
  if (status === 'connected') {
    state.isConnected = true;
    el.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]';
    el.statusText.textContent = state.isDemoMode ? 'Connected (Demo)' : 'Connected';
    el.statusText.className = 'text-emerald-300';
    el.connectBtnText.textContent = 'Disconnect';
    el.connectBtn.className =
      'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-slate-800 hover:bg-slate-700 text-rose-300 border border-rose-500/40 active:scale-95 transition cursor-pointer';
  } else if (status === 'connecting') {
    el.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping';
    el.statusText.textContent = 'Connecting...';
    el.statusText.className = 'text-amber-300';
    el.connectBtnText.textContent = 'Connecting...';
  } else {
    state.isConnected = false;
    el.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]';
    el.statusText.textContent = 'Disconnected';
    el.statusText.className = 'text-slate-300';
    el.connectBtnText.textContent = 'Connect BLE';
    el.connectBtn.className =
      'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-sky-500 hover:bg-sky-400 text-slate-950 shadow-[0_0_20px_rgba(56,189,248,0.35)] active:scale-95 transition cursor-pointer';

    setOperatingMode('IDLE');
  }
}

function toggleDemoMode() {
  if (state.isConnected && !state.isDemoMode) {
    disconnectBLE();
  }

  state.isDemoMode = !state.isDemoMode;

  if (state.isDemoMode) {
    el.demoModeBtn.textContent = 'Demo Mode: ON';
    el.demoModeBtn.className =
      'px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold border border-amber-400 bg-amber-500/25 text-amber-200 shadow-[0_0_15px_rgba(245,158,11,0.3)] active:scale-95 transition';
    setConnectionStatus('connected');
    logMessage('SYS', 'Simulated Demo Mode enabled. Virtual KOSHAN_EDD connected.');
    logMessage('RX', 'IDLE');
  } else {
    el.demoModeBtn.textContent = 'Demo Mode: OFF';
    el.demoModeBtn.className =
      'px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 active:scale-95 transition';
    setConnectionStatus('disconnected');
    logMessage('SYS', 'Simulated Demo Mode disabled.');
  }
}

async function handleConnectionClick() {
  if (state.isDemoMode) {
    toggleDemoMode();
    return;
  }

  if (state.isConnected) {
    disconnectBLE();
  } else {
    await connectBLE();
  }
}

async function connectBLE() {
  if (!('bluetooth' in navigator)) {
    logMessage('ERR', 'Web Bluetooth is not supported in this browser. Enable Demo Mode instead.');
    return;
  }

  try {
    setConnectionStatus('connecting');
    logMessage('SYS', `Scanning for BLE peripheral "${BLE_CONFIG.deviceName}"...`);

    state.device = await navigator.bluetooth.requestDevice({
      filters: [{ name: 'KOSHAN' }],
    });

    state.device.addEventListener('gattserverdisconnected', onDisconnected);

    logMessage('SYS', `Connecting to GATT server on ${state.device.name}...`);
    state.server = await state.device.gatt.connect();

    logMessage('SYS', 'Discovering Guitar Strummer Service...');
    state.service = await state.server.getPrimaryService(BLE_CONFIG.serviceUUID);

    logMessage('SYS', 'Binding Command Characteristic...');
    state.commandChar = await state.service.getCharacteristic(BLE_CONFIG.commandCharUUID);

    if (state.commandChar.properties.notify) {
      state.notificationHandler = (event) => {
        const responseText = textDecoder.decode(event.target.value);
        if (responseText) {
          logMessage('RX', responseText);
        }
      };
      await state.commandChar.startNotifications();
      state.commandChar.addEventListener('characteristicvaluechanged', state.notificationHandler);
      logMessage('SYS', 'Subscribed to command notifications.');
    }

    setConnectionStatus('connected');
    logMessage('SYS', 'Connected to KOSHAN_EDD successfully!');

    try {
      const initialVal = await state.commandChar.readValue();
      const decoded = textDecoder.decode(initialVal);
      if (decoded) {
        logMessage('RX', decoded);
      }
    } catch (readErr) {
      // Non-fatal if initial read isn't ready
    }
  } catch (error) {
    setConnectionStatus('disconnected');
    if (error.name === 'NotFoundError') {
      logMessage('SYS', 'Device selection cancelled by user.');
    } else if (error.name === 'SecurityError') {
      logMessage('ERR', 'Blocked by browser/iframe permissions policy. Open standalone over HTTPS or use Demo Mode.');
    } else {
      logMessage('ERR', `Connection failed: ${error.message}`);
    }
  }
}

function disconnectBLE() {
  if (state.commandChar && state.notificationHandler) {
    state.commandChar.removeEventListener('characteristicvaluechanged', state.notificationHandler);
  }
  if (state.device && state.device.gatt.connected) {
    state.device.gatt.disconnect();
  }
  state.commandChar = null;
  state.notificationHandler = null;
  setConnectionStatus('disconnected');
  logMessage('SYS', 'Disconnected from KOSHAN_EDD.');
}

function onDisconnected() {
  if (state.commandChar && state.notificationHandler) {
    state.commandChar.removeEventListener('characteristicvaluechanged', state.notificationHandler);
  }
  state.commandChar = null;
  state.notificationHandler = null;
  setConnectionStatus('disconnected');
  logMessage('ERR', 'Bluetooth connection lost (KOSHAN_EDD disconnected).');
}

// =========================================================================
// 5. BLE COMMAND TRANSMISSION & SIMULATED RESPONSE
// =========================================================================
async function sendBleCommand(commandString) {
  if (!state.isConnected) {
    logMessage('ERR', `Cannot send "${commandString}" — not connected. Connect BLE or enable Demo Mode.`);
    return false;
  }

  logMessage('TX', commandString);

  // Handle Simulated Demo Mode
  if (state.isDemoMode) {
    setTimeout(() => {
      if (commandString.startsWith('STD,')) {
        logMessage('RX', 'OK:STD');
      } else if (commandString.startsWith('SHEET,')) {
        logMessage('RX', 'OK:SHEET');
      } else if (commandString === 'DBG') {
        logMessage('RX', 'OK:DBG_MODE');
      } else if (commandString.startsWith('MAIN,')) {
        logMessage('RX', `OK:MAIN_${commandString.split(',')[1]}`);
      } else if (commandString.startsWith('PICK,')) {
        logMessage('RX', `OK:PICK_${commandString.split(',')[1]}`);
      } else if (commandString === 'STOP') {
        logMessage('RX', 'OK:STOPPED');
      }
    }, 70);
    return true;
  }

  // Real Web Bluetooth Write
  try {
    if (!state.commandChar) {
      throw new Error('Command characteristic unavailable.');
    }
    const payload = textEncoder.encode(commandString);
    if (typeof state.commandChar.writeValueWithResponse === 'function') {
      await state.commandChar.writeValueWithResponse(payload);
    } else {
      await state.commandChar.writeValue(payload);
    }

    return true;
  } catch (err) {
    logMessage('ERR', `Write failed: ${err.message}`);
    return false;
  }
}

// =========================================================================
// 6. STANDARD MODE, DEBUG MODE & STOP HANDLERS
// =========================================================================
function setOperatingMode(mode) {
  state.currentMode = mode;

  if (mode === 'STANDARD') {
    el.activeModeBadge.textContent = 'MODE: STANDARD';
    el.activeModeBadge.className =
      'px-3 py-1 rounded-full text-xs font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40';
    el.startStandardBtnText.textContent = 'Update Running Settings';
    el.debugBtnText.textContent = 'Enter Debug Mode';
    el.debugControlsPanel.classList.add('hidden');
    startMetronomeVisual();
  } else if (mode === 'SHEET') {
    el.activeModeBadge.textContent = 'MODE: SHEET';
    el.activeModeBadge.className =
      'px-3 py-1 rounded-full text-xs font-mono font-bold bg-sky-500/20 text-sky-300 border border-sky-500/40';
    el.startStandardBtnText.textContent = 'Start Standard Mode';
    el.debugBtnText.textContent = 'Enter Debug Mode';
    el.debugControlsPanel.classList.add('hidden');
    stopMetronomeVisual();
  } else if (mode === 'DEBUG') {
    el.activeModeBadge.textContent = 'MODE: DEBUG';
    el.activeModeBadge.className =
      'px-3 py-1 rounded-full text-xs font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40';
    el.startStandardBtnText.textContent = 'Start Standard Mode';
    el.debugBtnText.textContent = 'Debug Mode Active (Re-init)';
    el.debugControlsPanel.classList.remove('hidden');
    stopMetronomeVisual();
  } else {
    el.activeModeBadge.textContent = 'MODE: IDLE';
    el.activeModeBadge.className =
      'px-3 py-1 rounded-full text-xs font-mono font-semibold bg-slate-800 text-slate-400 border border-slate-700';
    el.startStandardBtnText.textContent = 'Start Standard Mode';
    el.debugBtnText.textContent = 'Enter Debug Mode';
    el.debugControlsPanel.classList.add('hidden');
    stopMetronomeVisual();
  }
}

async function startOrUpdateStandardMode(explicitStart = true) {
  const clampedBpm = clampBpm(state.bpm);
  updateBpmUI(clampedBpm, false);

  const upstrumFlag = state.playUpstrum ? 1 : 0;
  const cmd = `STD,${clampedBpm},${upstrumFlag}`;

  const success = await sendBleCommand(cmd);
  if (success) {
    setOperatingMode('STANDARD');
  }
}

async function sendDebugCommand() {
  const success = await sendBleCommand('DBG');
  if (success) {
    state.lastSentDebugPayload = '';
    setOperatingMode('DEBUG');
  }
}

async function sendStopCommand() {
  const success = await sendBleCommand('STOP');
  if (success) {
    setOperatingMode('IDLE');
  }
}

async function startSheetMode() {
  const validation = validateSheetSections();
  if (!validation.valid) {
    el.sheetModeHint.textContent = validation.message;
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    return;
  }

  const command = buildSheetCommand();
  if (textEncoder.encode(command).length > 256) {
    el.sheetModeHint.textContent = 'This score exceeds the controller’s 256-byte BLE command limit.';
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    return;
  }

  const success = await sendBleCommand(command);
  if (success) {
    state.bpm = Number(state.sheetSections[0].bpm);
    state.playUpstrum = state.sheetSections[0].upstrum;
    setOperatingMode('SHEET');
    el.sheetModeHint.textContent = 'Sheet sent. The controller will advance through each section automatically.';
    el.sheetModeHint.className = 'text-center text-[11px] text-emerald-300';
  }
}

// =========================================================================
// 6B. DEBUG MODE MANUAL SERVO ANGLE CONTROLS
// =========================================================================
function clampAngle(val, fallback = 90, maximum = 180) {
  const parsed = parseInt(val, 10);
  if (isNaN(parsed)) return fallback;
  return Math.min(maximum, Math.max(0, parsed));
}

// Maps 0-180° to the Arduino GuitarServo range (540 - 2560 µs)
function angleToMicroseconds(angle) {
  return Math.round(540 + (angle / 180) * (2560 - 540));
}

function updateDebugServoUI(newMainAngle, newMicroAngle, changedServo = null) {
  state.mainAngle = clampAngle(newMainAngle, state.mainAngle, 130);
  state.microAngle = clampAngle(newMicroAngle, state.microAngle);

  // Sync sliders and numeric inputs
  el.mainAngleSlider.value = state.mainAngle;
  el.mainAngleInput.value = state.mainAngle;
  el.mainPulseLabel.textContent = `${angleToMicroseconds(state.mainAngle)} µs`;

  el.microAngleSlider.value = state.microAngle;
  el.microAngleInput.value = state.microAngle;
  el.microPulseLabel.textContent = `${angleToMicroseconds(state.microAngle)} µs`;

  // Rotate 2D SVG preview arms (-90° at 0° to +90° at 180°)
  const mainSvgRot = state.mainAngle - 90;
  const microSvgRot = state.microAngle - 90;
  el.mainServoArmSvg.setAttribute('transform', `rotate(${mainSvgRot} 34 46)`);
  el.microServoArmSvg.setAttribute('transform', `rotate(${microSvgRot} 88 46)`);

  if (changedServo && state.currentMode === 'DEBUG' && state.isConnected) {
    scheduleThrottledDebugSend(changedServo);
  }
}

function scheduleThrottledDebugSend(servoTarget) {
  if (state.debugAngleThrottle) return;

  state.debugAngleThrottle = setTimeout(() => {
    state.debugAngleThrottle = null;
    sendSingleServoAngle(servoTarget, false);
  }, 90);
}

async function sendSingleServoAngle(servoTarget, forceSend = false) {
  const payload =
    servoTarget === 'main' ? `MAIN,${state.mainAngle}` : `PICK,${state.microAngle}`;

  if (!forceSend && payload === state.lastSentDebugPayload) {
    return;
  }
  state.lastSentDebugPayload = payload;
  await sendBleCommand(payload);
}

async function sendAllDebugAngles() {
  await sendSingleServoAngle('main', true);
  setTimeout(() => {
    sendSingleServoAngle('micro', true);
  }, 110);
}

function setDebugServoPreset(servoTarget, targetAngle) {
  if (servoTarget === 'main') {
    updateDebugServoUI(targetAngle, state.microAngle, null);
  } else {
    updateDebugServoUI(state.mainAngle, targetAngle, null);
  }
  if (state.currentMode === 'DEBUG') {
    sendSingleServoAngle(servoTarget, true);
  }
}

// Event listeners for Main & Micro Servo Sliders and Inputs
el.mainAngleSlider.addEventListener('input', (e) => {
  updateDebugServoUI(e.target.value, state.microAngle, 'main');
});

el.mainAngleInput.addEventListener('change', (e) => {
  updateDebugServoUI(e.target.value, state.microAngle, 'main');
});

el.microAngleSlider.addEventListener('input', (e) => {
  updateDebugServoUI(state.mainAngle, e.target.value, 'micro');
});

el.microAngleInput.addEventListener('change', (e) => {
  updateDebugServoUI(state.mainAngle, e.target.value, 'micro');
});

// =========================================================================
// 7. BPM & UPSTRUM CONTROLS (WITH LIVE AUTO-UPDATE)
// =========================================================================
function clampBpm(val) {
  const parsed = parseInt(val, 10);
  if (isNaN(parsed)) return 60;
  return Math.min(MAX_BPM, Math.max(20, parsed));
}

function updateBpmUI(newBpm, triggerLiveUpdate = true) {
  state.bpm = newBpm;
  el.bpmSlider.value = newBpm;
  el.bpmInput.value = newBpm;

  // Match firmware formula: halfBeat = 60000UL / bpm / 2
  const halfBeatMs = Math.round(60000 / newBpm / 2);
  el.halfBeatMsLabel.textContent = `Half-beat: ${halfBeatMs} ms`;

  // Highlight active preset button if it matches
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    const presetVal = parseInt(btn.textContent, 10);
    if (presetVal === newBpm) {
      btn.classList.add('border-sky-400', 'text-sky-300', 'bg-sky-500/15');
    } else {
      btn.classList.remove('border-sky-400', 'text-sky-300', 'bg-sky-500/15');
    }
  });

  // Restart metronome timing if currently running
  if (state.currentMode === 'STANDARD') {
    startMetronomeVisual();

    if (triggerLiveUpdate && state.isConnected) {
      clearTimeout(state.liveUpdateDebounce);
      state.liveUpdateDebounce = setTimeout(() => {
        startOrUpdateStandardMode(false);
      }, 180);
    }
  }
}

function setBpmPreset(bpmVal) {
  updateBpmUI(bpmVal, true);
}

el.bpmSlider.addEventListener('input', (e) => {
  updateBpmUI(clampBpm(e.target.value), true);
});

el.bpmInput.addEventListener('change', (e) => {
  updateBpmUI(clampBpm(e.target.value), true);
});

function toggleUpstrum() {
  state.playUpstrum = !state.playUpstrum;

  if (state.playUpstrum) {
    el.upstrumToggle.setAttribute('aria-checked', 'true');
    el.upstrumToggle.classList.remove('bg-slate-700');
    el.upstrumToggle.classList.add('bg-sky-500');
    el.upstrumKnob.classList.remove('translate-x-0');
    el.upstrumKnob.classList.add('translate-x-8');
    el.upstrumFlagBadge.textContent = 'FLAG: 1';
    el.upstrumFlagBadge.className =
      'px-2 py-0.5 text-[11px] font-mono rounded bg-sky-500/20 text-sky-300 border border-sky-500/40';
    el.upstrumDesc.textContent = 'ON (1): Audible Downstrums + Upstrums enabled';
  } else {
    el.upstrumToggle.setAttribute('aria-checked', 'false');
    el.upstrumToggle.classList.remove('bg-sky-500');
    el.upstrumToggle.classList.add('bg-slate-700');
    el.upstrumKnob.classList.remove('translate-x-8');
    el.upstrumKnob.classList.add('translate-x-0');
    el.upstrumFlagBadge.textContent = 'FLAG: 0';
    el.upstrumFlagBadge.className =
      'px-2 py-0.5 text-[11px] font-mono rounded bg-slate-800 text-slate-300 border border-slate-700';
    el.upstrumDesc.textContent = 'OFF (0): Downstrums only — pick lifts during return stroke';
  }

  // Immediately push updated STD command if Standard Mode is actively running
  if (state.currentMode === 'STANDARD' && state.isConnected) {
    startOrUpdateStandardMode(false);
  }
}

// =========================================================================
// 7B. SHEET MODE EDITOR & SCORE PREVIEW
// =========================================================================
function renderSheetEditor() {
  el.sheetSections.innerHTML = state.sheetSections.map((section, index) => {
    const hasNextSection = index < state.sheetSections.length - 1;
    const pauseControl = hasNextSection
      ? `
        <label class="sheet-pause-control block text-[10px] uppercase tracking-wider text-slate-400">
          Pause before next
          <span class="mt-1 flex items-center rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 focus-within:border-sky-400">
            <input type="number" min="0" max="32767" step="${section.pauseUnit === 'seconds' ? '0.1' : '1'}" value="${escapeHtml(String(section.pause))}" data-section-index="${index}" data-field="pause" class="w-full min-w-0 bg-transparent font-mono text-sm font-bold text-white focus:outline-none" aria-label="Section ${index + 1} pause duration">
            <select data-section-index="${index}" data-field="pauseUnit" class="ml-1 shrink-0 bg-transparent text-[11px] font-semibold text-slate-600 focus:outline-none" aria-label="Section ${index + 1} pause unit">
              <option value="beats" ${section.pauseUnit === 'beats' ? 'selected' : ''}>beats</option>
              <option value="seconds" ${section.pauseUnit === 'seconds' ? 'selected' : ''}>seconds</option>
            </select>
          </span>
        </label>
      `
      : `
        <div class="flex items-end">
          <span class="w-full rounded-lg border border-dashed border-slate-700 px-2 py-2 text-[10px] text-slate-500">Final section · no pause</span>
        </div>
      `;

    return `
      <div class="rounded-xl border border-slate-800 bg-slate-900/70 p-3 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-bold text-white">Section ${index + 1}</span>
          <button type="button" onclick="removeSheetSection(${index})" ${state.sheetSections.length === 1 ? 'disabled' : ''} class="text-[11px] text-slate-500 hover:text-rose-300 disabled:opacity-30 disabled:cursor-not-allowed transition" aria-label="Remove section ${index + 1}">Remove</button>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <label class="block text-[10px] uppercase tracking-wider text-slate-400">
            Tempo
            <span class="mt-1 flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 focus-within:border-sky-400">
              <input type="number" min="20" max="${MAX_BPM}" step="1" value="${escapeHtml(String(section.bpm))}" data-section-index="${index}" data-field="bpm" class="w-full min-w-0 bg-transparent font-mono text-sm font-bold text-sky-300 focus:outline-none" aria-label="Section ${index + 1} beats per minute">
              <span class="section-unit text-[10px] text-slate-500">BPM</span>
            </span>
          </label>
          <label class="block text-[10px] uppercase tracking-wider text-slate-400">
            Duration
            <span class="mt-1 flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 focus-within:border-sky-400">
              <input type="number" min="1" max="32767" step="1" value="${escapeHtml(String(section.beats))}" data-section-index="${index}" data-field="beats" class="w-full min-w-0 bg-transparent font-mono text-sm font-bold text-white focus:outline-none" aria-label="Section ${index + 1} beat count">
              <span class="section-unit text-[10px] text-slate-500">beats</span>
            </span>
          </label>
          ${pauseControl}
        </div>
        <button type="button" onclick="toggleSheetUpstrum(${index})" aria-pressed="${section.upstrum}" class="w-full flex items-center justify-between rounded-lg border ${section.upstrum ? 'border-sky-500/40 bg-sky-500/10' : 'border-slate-700 bg-slate-950'} px-2.5 py-2 text-xs transition">
          <span class="font-medium text-slate-200">Audible upstrums</span>
          <span class="font-mono font-bold ${section.upstrum ? 'text-sky-300' : 'text-slate-400'}">${section.upstrum ? 'ON · 1' : 'OFF · 0'}</span>
        </button>
      </div>
    `;
  }).join('');

  el.sheetSectionCount.textContent = `${state.sheetSections.length} / 10 sections`;
  el.addSheetSectionBtn.disabled = state.sheetSections.length >= 10;
  el.addSheetSectionBtn.classList.toggle('opacity-40', el.addSheetSectionBtn.disabled);
  el.addSheetSectionBtn.classList.toggle('cursor-not-allowed', el.addSheetSectionBtn.disabled);
}

function addSheetSection() {
  if (state.sheetSections.length >= 10) return;
  const previous = state.sheetSections[state.sheetSections.length - 1];
  state.sheetSections.push({ bpm: previous.bpm, upstrum: previous.upstrum, beats: '4', pause: '0', pauseUnit: 'beats' });
  renderSheetEditor();
  refreshSheetPreview();
}

function removeSheetSection(index) {
  if (state.sheetSections.length <= 1) return;
  state.sheetSections.splice(index, 1);
  state.sheetSections[state.sheetSections.length - 1].pause = '0';
  renderSheetEditor();
  refreshSheetPreview();
}

function toggleSheetUpstrum(index) {
  state.sheetSections[index].upstrum = !state.sheetSections[index].upstrum;
  renderSheetEditor();
  refreshSheetPreview();
}

function handleSheetSectionInput(event) {
  const input = event.target;
  const index = Number(input.dataset.sectionIndex);
  const field = input.dataset.field;
  if (!Number.isInteger(index) || !state.sheetSections[index] || !['bpm', 'beats', 'pause', 'pauseUnit'].includes(field)) return;
  state.sheetSections[index][field] = input.value;
  refreshSheetPreview();
}

function validateSheetSections() {
  if (state.sheetSections.length < 1 || state.sheetSections.length > 10) {
    return { valid: false, message: 'A score must contain between 1 and 10 sections.' };
  }

  for (let index = 0; index < state.sheetSections.length; index += 1) {
    const section = state.sheetSections[index];
    const bpm = Number(section.bpm);
    const beats = Number(section.beats);
    const pause = Number(section.pause);
    if (!Number.isInteger(bpm) || bpm < 20 || bpm > MAX_BPM) {
      return { valid: false, message: `Section ${index + 1}: BPM must be a whole number from 20 to ${MAX_BPM}.` };
    }
    if (!Number.isInteger(beats) || beats < 1 || beats > 32767) {
      return { valid: false, message: `Section ${index + 1}: beats must be a whole number from 1 to 32767.` };
    }
    if (!Number.isFinite(pause) || pause < 0 || pause > 32767) {
      return { valid: false, message: `Section ${index + 1}: pause must be between 0 and 32767.` };
    }
    if (section.pauseUnit === 'beats' && !Number.isInteger(pause)) {
      return { valid: false, message: `Section ${index + 1}: pause in beats must be a whole number.` };
    }
    if (section.pauseUnit === 'seconds' && Math.abs(pause * 10 - Math.round(pause * 10)) > 0.000001) {
      return { valid: false, message: `Section ${index + 1}: pause in seconds supports tenths of a second.` };
    }
    if (section.pauseUnit !== 'beats' && section.pauseUnit !== 'seconds') {
      return { valid: false, message: `Section ${index + 1}: choose beats or seconds for the pause.` };
    }
  }

  return { valid: true, message: '' };
}

function buildSheetCommand() {
  return `SHEET,${state.sheetSections.map((section, index) =>
    `${Number(section.bpm)}:${section.upstrum ? 1 : 0}:${Number(section.beats)}:${pauseDurationMs(section, index)}`
  ).join('|')}`;
}

function pauseDurationMs(section, index) {
  if (index >= state.sheetSections.length - 1) return 0;
  const pause = Number(section.pause);
  return section.pauseUnit === 'beats'
    ? Math.round((pause * 60000) / Number(section.bpm))
    : Math.round(pause * 1000);
}

function refreshSheetPreview() {
  const validation = validateSheetSections();
  renderSheetScore();

  if (validation.valid) {
    const command = buildSheetCommand();
    const byteLength = textEncoder.encode(command).length;
    el.sheetCommandPreview.textContent = command;
    el.sheetCommandLength.textContent = `${byteLength} / 256 bytes`;
    el.sheetCommandLength.className = `text-[10px] font-mono ${byteLength <= 256 ? 'text-slate-500' : 'text-rose-300'}`;
    el.startSheetBtn.disabled = byteLength > 256;
    if (byteLength > 256) {
      el.sheetModeHint.textContent = 'This score exceeds the controller’s 256-byte BLE command limit.';
      el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    } else if (state.currentMode === 'SHEET') {
      el.sheetModeHint.textContent = 'Score changed—start Sheet Mode again to send the updated score.';
      el.sheetModeHint.className = 'text-center text-[11px] text-amber-300';
    } else {
      el.sheetModeHint.textContent = state.isConnected
        ? 'Score ready. Start Sheet Mode to send it to the controller.'
        : 'Connect BLE or enable Demo Mode before sending the score.';
      el.sheetModeHint.className = 'text-center text-[11px] text-slate-400';
    }
  } else {
    el.sheetCommandPreview.textContent = validation.message;
    el.sheetCommandLength.textContent = '— / 256 bytes';
    el.sheetCommandLength.className = 'text-[10px] font-mono text-rose-300';
    el.startSheetBtn.disabled = true;
    el.sheetModeHint.textContent = validation.message;
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
  }
}

function renderSheetScore() {
  el.sheetScore.innerHTML = state.sheetSections.map((section, sectionIndex) => {
    const beats = Number(section.beats);
    const shownBeats = Number.isInteger(beats) && beats > 0 ? Math.min(beats, 8) : 0;
    const scoreWidth = Math.max(560, 80 + shownBeats * 70);
    const noteMarkup = Array.from({ length: shownBeats }, (_, beatIndex) => {
      const downX = 82 + beatIndex * 70;
      const upX = downX + 25;
      const upFill = section.upstrum ? '#78846a' : '#d7cdbb';
      const upStroke = section.upstrum ? '#59664d' : '#8b7f6d';
      return `
        <g>
          <line x1="${downX + 4}" y1="53" x2="${downX + 4}" y2="30" stroke="#40382f" stroke-width="2"/>
          <line x1="${upX + 4}" y1="53" x2="${upX + 4}" y2="30" stroke="${upStroke}" stroke-width="2"/>
          <line x1="${downX + 4}" y1="30" x2="${upX + 4}" y2="30" stroke="#40382f" stroke-width="3"/>
          <ellipse cx="${downX}" cy="54" rx="6" ry="4" transform="rotate(-25 ${downX} 54)" fill="#40382f"/>
          <ellipse cx="${upX}" cy="54" rx="6" ry="4" transform="rotate(-25 ${upX} 54)" fill="${upFill}" stroke="${upStroke}" stroke-width="1.5"/>
          ${section.upstrum ? '' : `<path d="M${upX - 4} 48l8 12m0-12-8 12" stroke="#8b7f6d" stroke-width="1.5"/>`}
          <text x="${downX}" y="96" text-anchor="middle" fill="#574b3e" font-size="12" font-family="Source Sans 3, sans-serif">↓</text>
          <text x="${upX}" y="96" text-anchor="middle" fill="${section.upstrum ? '#59664d' : '#8b7f6d'}" font-size="12" font-family="Source Sans 3, sans-serif">${section.upstrum ? '↑' : '×'}</text>
          <text x="${downX + 12}" y="96" text-anchor="middle" fill="#8b7f6d" font-size="9" font-family="monospace">${beatIndex + 1}</text>
        </g>
      `;
    }).join('');
    const sectionBpm = Number(section.bpm);
    const tempoLabel = Number.isInteger(sectionBpm) && sectionBpm >= 20 && sectionBpm <= MAX_BPM ? `${sectionBpm} BPM` : 'BPM —';
    const beatsLabel = Number.isInteger(beats) && beats >= 1 ? `${beats} beats` : 'beats —';
    const pauseValue = Number(section.pause);
    const pauseLabel = sectionIndex === state.sheetSections.length - 1
      ? 'End'
      : !Number.isFinite(pauseValue)
        ? 'Pause —'
      : pauseValue === 0
        ? 'No rest'
        : `${pauseValue} ${section.pauseUnit} rest`;
    const overflowLabel = Number.isInteger(beats) && beats > shownBeats
      ? `<span class="ml-1 text-slate-500">+ ${beats - shownBeats} more beats</span>`
      : '';

    return `
      <div class="sheet-section-score rounded-lg border border-slate-300/80 bg-white/70 p-2.5">
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 pb-1.5">
          <span class="text-[11px] font-bold text-slate-700">SECTION ${sectionIndex + 1}</span>
          <span class="text-[10px] font-mono text-slate-600">${tempoLabel} · ${beatsLabel} · Upstrums ${section.upstrum ? 'ON' : 'OFF'} · ${pauseLabel}${overflowLabel}</span>
        </div>
        <svg class="sheet-staff" viewBox="0 0 ${scoreWidth} 106" role="img" aria-label="Section ${sectionIndex + 1}: ${tempoLabel}, ${beatsLabel}, upstrums ${section.upstrum ? 'enabled' : 'muted'}">
          <text x="8" y="73" font-size="48" fill="#40382f" font-family="serif">𝄞</text>
          ${[34, 44, 54, 64, 74].map((y) => `<line x1="52" y1="${y}" x2="${scoreWidth - 12}" y2="${y}" stroke="#b3a58f" stroke-width="1"/>`).join('')}
          ${noteMarkup}
        </svg>
      </div>
    `;
  }).join('');
}

// =========================================================================
// 8. VISUAL METRONOME / BEAT INDICATOR
// =========================================================================
function startMetronomeVisual() {
  stopMetronomeVisual();
  state.beatIsDown = true;

  const halfBeatIntervalMs = 60000 / state.bpm / 2;

  const triggerPulse = () => {
    if (state.beatIsDown) {
      // Downstrum stroke
      el.beatCore.className =
        'w-8 h-8 rounded-full bg-emerald-400 shadow-[0_0_20px_rgba(52,211,153,0.95)] scale-110 transition-all duration-75';
      el.beatRing.className =
        'absolute inset-1 rounded-xl bg-emerald-500/25 border border-emerald-400/60 transition-all duration-75';
      el.beatDirectionLabel.textContent = 'DOWNSTRUM ▼';
      el.beatDirectionLabel.className = 'text-sm font-mono font-bold text-emerald-400 mt-0.5';
    } else {
      // Upstrum / Return stroke
      if (state.playUpstrum) {
        el.beatCore.className =
          'w-7 h-7 rounded-full bg-sky-400 shadow-[0_0_18px_rgba(56,189,248,0.9)] scale-105 transition-all duration-75';
        el.beatRing.className =
          'absolute inset-1.5 rounded-xl bg-sky-500/20 border border-sky-400/50 transition-all duration-75';
        el.beatDirectionLabel.textContent = 'UPSTRUM ▲';
        el.beatDirectionLabel.className = 'text-sm font-mono font-bold text-sky-400 mt-0.5';
      } else {
        el.beatCore.className =
          'w-5 h-5 rounded-full bg-slate-600 scale-90 transition-all duration-75';
        el.beatRing.className =
          'absolute inset-2 rounded-xl bg-slate-800/40 border border-slate-700/40 transition-all duration-75';
        el.beatDirectionLabel.textContent = 'RETURN (PICK UP)';
        el.beatDirectionLabel.className = 'text-sm font-mono font-semibold text-slate-400 mt-0.5';
      }
    }

    state.beatIsDown = !state.beatIsDown;
  };

  triggerPulse();
  state.metronomeTimer = setInterval(triggerPulse, halfBeatIntervalMs);
}

function stopMetronomeVisual() {
  if (state.metronomeTimer) {
    clearInterval(state.metronomeTimer);
    state.metronomeTimer = null;
  }
  el.beatCore.className = 'w-6 h-6 rounded-full bg-slate-700 transition-all duration-150';
  el.beatRing.className = 'absolute inset-1.5 rounded-xl bg-sky-500/10 border border-sky-500/20 transition-all duration-150';
  el.beatDirectionLabel.textContent =
    state.currentMode === 'DEBUG' ? 'DEBUG MODE' : state.currentMode === 'SHEET' ? 'SHEET MODE' : 'STANDBY';
  el.beatDirectionLabel.className =
    state.currentMode === 'DEBUG'
      ? 'text-sm font-mono font-bold text-amber-400 mt-0.5'
      : state.currentMode === 'SHEET'
        ? 'text-sm font-mono font-bold text-sky-400 mt-0.5'
        : 'text-sm font-mono font-bold text-slate-300 mt-0.5';
}
