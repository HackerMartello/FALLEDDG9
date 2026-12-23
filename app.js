/*
  EDD 2026 - 2027
  Team #9 — KOSHAN Web Bluetooth Controller
  Members: Ethan Wellner, Kiersten Cygal, Joshua Reyes

  Improvements:
  - Adds `optionalServices` to requestDevice() to fix the post-connect SecurityError in Edge/Chrome.
  - Serializes all GATT writes/reads through a queue to prevent "GATT operation already in progress" errors.
  - Reads back firmware acknowledgments (OK:/ERR:) after writes when notifications are not enabled.
  - Supports automatic reconnection with backoff when the Arduino restarts BLE advertising.
  - Cancels pending debounced/throttled commands before STOP and completes Sheet/Metronome UI helpers.
*/

// =========================================================================
// 1. CONFIGURATION, STATE & DOM REFERENCES
// =========================================================================

const BLE_CONFIG = {
  deviceName: 'KOSHAN',
  serviceUUID: '19b10000-e8f2-537e-4f6c-d104768a1214',
  commandCharUUID: '19b10001-e8f2-537e-4f6c-d104768a1214',
  maxPayloadBytes: 256,
  readAfterWriteDelayMs: 45,
  reconnectDelaysMs: [800, 1500, 2500],
};

const MAX_BPM = 200;

const state = {
  device: null,
  server: null,
  service: null,
  commandChar: null,
  isConnected: false,
  isConnecting: false,
  isDemoMode: false,
  userInitiatedDisconnect: false,
  reconnectAttempt: 0,
  reconnectTimer: null,

  // Strumming & sheet state
  bpm: 60,
  playUpstrum: false, // false = 0, true = 1
  sheetSections: [
    { bpm: '90', upstrum: true, beats: '4', pause: '0', pauseUnit: 'beats' },
    { bpm: '120', upstrum: false, beats: '8', pause: '0', pauseUnit: 'beats' },
    { bpm: '90', upstrum: true, beats: '4', pause: '0', pauseUnit: 'beats' },
  ],

  // Debug servo state
  mainAngle: 10,   // Firmware MAIN_TOP
  microAngle: 120, // Micro-servo center

  // Operating mode & UI timers
  currentMode: 'IDLE', // 'IDLE' | 'STANDARD' | 'SHEET' | 'DEBUG'
  metronomeTimer: null,
  beatIsDown: true,
  liveUpdateDebounce: null,
  debugAngleThrottle: null,
  pendingDebugTargets: new Set(),
  lastSentDebugPayload: { main: '', micro: '' },

  // BLE event listeners & serialized GATT operation chain
  notificationHandler: null,
  gattChain: Promise.resolve(),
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
  exportSheetBtn: document.getElementById('exportSheetBtn'),
  sheetModeHint: document.getElementById('sheetModeHint'),
};

// =========================================================================
// 2. INITIALIZATION & ENVIRONMENT CHECK
// =========================================================================

window.addEventListener('DOMContentLoaded', () => {
  if (!('bluetooth' in navigator)) {
    if (el.envNoticeText) {
      el.envNoticeText.innerHTML =
        '<span class="text-amber-300 font-semibold">Web Bluetooth API not detected</span> in this browser/context. Use <strong class="text-white">Chrome or Edge</strong> standalone, or click <strong class="text-amber-300">Demo Mode</strong> to simulate hardware.';
    }
    logMessage('SYS', 'Web Bluetooth unavailable in this environment. Demo Mode ready.');
  } else if (!window.isSecureContext) {
    if (el.envNoticeText) {
      el.envNoticeText.innerHTML =
        '<span class="text-amber-300 font-semibold">Insecure context detected.</span> Serve this page over <strong class="text-white">HTTPS or localhost</strong> to use Web Bluetooth.';
    }
    logMessage('ERR', 'Page is not in a secure context (HTTPS or localhost required for Web Bluetooth).');
  } else {
    logMessage('SYS', `Web Bluetooth API ready. Power on ${BLE_CONFIG.deviceName} and click "Connect BLE".`);
  }

  updateBpmUI(60, false);
  updateDebugServoUI(10, 120, null);
  renderSheetEditor();
  refreshSheetPreview();

  if (el.sheetSections) {
    el.sheetSections.addEventListener('input', handleSheetSectionInput);
    el.sheetSections.addEventListener('change', handleSheetSectionInput);
  }
});

// =========================================================================
// 3. LOGGING & SMALL UTILITIES
// =========================================================================

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logMessage(type, message) {
  if (!el.bleConsole) return;

  const now = new Date();
  const timestamp =
    now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0');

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
    <span class="${msgClass} break-all">${escapeHtml(String(message))}</span>
  `;

  el.bleConsole.appendChild(row);
  el.bleConsole.scrollTop = el.bleConsole.scrollHeight;
}

function clearConsole() {
  if (!el.bleConsole) return;
  el.bleConsole.innerHTML = '';
  logMessage('SYS', 'Console cleared.');
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clearPendingControlTimers() {
  clearTimeout(state.liveUpdateDebounce);
  state.liveUpdateDebounce = null;

  clearTimeout(state.debugAngleThrottle);
  state.debugAngleThrottle = null;
  state.pendingDebugTargets.clear();
}

function cancelPendingReconnect() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  state.reconnectAttempt = 0;
}

// =========================================================================
// 4. WEB BLUETOOTH CONNECTION, AUTO-RECONNECT & DEMO MODE
// =========================================================================

function setConnectionStatus(status) {
  if (status === 'connected') {
    state.isConnected = true;
    state.isConnecting = false;
    el.statusDot.className =
      'w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]';
    el.statusText.textContent = state.isDemoMode ? 'Connected (Demo)' : 'Connected';
    el.statusText.className = 'text-emerald-300';
    el.connectBtnText.textContent = 'Disconnect';
    el.connectBtn.className =
      'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-slate-800 hover:bg-slate-700 text-rose-300 border border-rose-500/40 active:scale-95 transition cursor-pointer';
  } else if (status === 'connecting' || status === 'reconnecting') {
    state.isConnected = false;
    state.isConnecting = true;
    el.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping';
    el.statusText.textContent = status === 'reconnecting' ? 'Reconnecting...' : 'Connecting...';
    el.statusText.className = 'text-amber-300';
    el.connectBtnText.textContent = status === 'reconnecting' ? 'Cancel' : 'Connecting...';
    el.connectBtn.className =
      'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/40 active:scale-95 transition cursor-pointer';
  } else {
    state.isConnected = false;
    state.isConnecting = false;
    el.statusDot.className =
      'w-2.5 h-2.5 rounded-full bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]';
    el.statusText.textContent = 'Disconnected';
    el.statusText.className = 'text-slate-300';
    el.connectBtnText.textContent = 'Connect BLE';
    el.connectBtn.className =
      'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-sky-500 hover:bg-sky-400 text-slate-950 shadow-[0_0_20px_rgba(56,189,248,0.35)] active:scale-95 transition cursor-pointer';

    setOperatingMode('IDLE');
  }
}

function toggleDemoMode() {
  if ((state.isConnected || state.isConnecting) && !state.isDemoMode) {
    disconnectBLE();
  }

  state.isDemoMode = !state.isDemoMode;

  if (state.isDemoMode) {
    el.demoModeBtn.textContent = 'Demo Mode: ON';
    el.demoModeBtn.className =
      'px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold border border-amber-400 bg-amber-500/25 text-amber-200 shadow-[0_0_15px_rgba(245,158,11,0.3)] active:scale-95 transition';
    setConnectionStatus('connected');
    logMessage('SYS', `Simulated Demo Mode enabled. Virtual ${BLE_CONFIG.deviceName} connected.`);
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

  if (state.isConnected || state.isConnecting || state.reconnectTimer) {
    disconnectBLE();
  } else {
    await connectBLE();
  }
}

function cleanupCharacteristicListener() {
  if (state.commandChar && state.notificationHandler) {
    try {
      state.commandChar.removeEventListener(
        'characteristicvaluechanged',
        state.notificationHandler
      );
    } catch (_) {
      // Ignore cleanup errors on already-dropped GATT sessions
    }
  }
  state.commandChar = null;
  state.service = null;
  state.server = null;
  state.notificationHandler = null;
}

/**
 * Connects to a BluetoothDevice's GATT server, discovers the KOSHAN service
 * and command characteristic, and reads the initial characteristic value.
 */
async function connectToDeviceGatt(device, isReconnect = false) {
  logMessage(
    'SYS',
    `${isReconnect ? 'Reconnecting' : 'Connecting'} to GATT server on ${device.name || BLE_CONFIG.deviceName}...`
  );

  const server = await device.gatt.connect();
  state.server = server;

  logMessage('SYS', 'Discovering Guitar Strummer Service...');
  const service = await server.getPrimaryService(BLE_CONFIG.serviceUUID);
  state.service = service;

  logMessage('SYS', 'Binding Command Characteristic...');
  const commandChar = await service.getCharacteristic(BLE_CONFIG.commandCharUUID);
  state.commandChar = commandChar;

  // Subscribe to notifications if the firmware exposes BLENotify
  if (commandChar.properties.notify) {
    state.notificationHandler = (event) => {
      const responseText = textDecoder.decode(event.target.value).trim();
      if (responseText) {
        logMessage('RX', responseText);
      }
    };
    await commandChar.startNotifications();
    commandChar.addEventListener('characteristicvaluechanged', state.notificationHandler);
    logMessage('SYS', 'Subscribed to command notifications.');
  }

  // Reset the GATT queue for the fresh connection
  state.gattChain = Promise.resolve();
  state.reconnectAttempt = 0;

  setConnectionStatus('connected');
  logMessage(
    'SYS',
    `${isReconnect ? 'Reconnected to' : 'Connected to'} ${device.name || BLE_CONFIG.deviceName} successfully!`
  );

  // Read initial firmware state ("IDLE") if readable
  if (commandChar.properties.read) {
    try {
      const initialVal = await enqueueGattOperation(() => commandChar.readValue());
      const decoded = textDecoder.decode(initialVal).trim();
      if (decoded) {
        logMessage('RX', decoded);
      }
    } catch (_) {
      // Non-fatal if initial read is not immediately ready
    }
  }
}

async function connectBLE() {
  if (!('bluetooth' in navigator)) {
    logMessage('ERR', 'Web Bluetooth is not supported in this browser. Enable Demo Mode instead.');
    return;
  }

  if (!window.isSecureContext) {
    logMessage('ERR', 'Web Bluetooth requires HTTPS or http://localhost.');
    return;
  }

  cancelPendingReconnect();
  state.userInitiatedDisconnect = false;

  try {
    setConnectionStatus('connecting');
    logMessage('SYS', `Scanning for BLE peripheral "${BLE_CONFIG.deviceName}"...`);

    // CRITICAL FIX: Include `optionalServices: [BLE_CONFIG.serviceUUID]` so Edge/Chrome
    // authorizes access to guitarService after matching the device by name.
    const selectedDevice = await navigator.bluetooth.requestDevice({
      filters: [
        { name: BLE_CONFIG.deviceName, services: [BLE_CONFIG.serviceUUID] },
        { name: BLE_CONFIG.deviceName },
      ],
      optionalServices: [BLE_CONFIG.serviceUUID],
    });

    // Avoid duplicate disconnect listeners if re-selecting the same device
    if (state.device) {
      state.device.removeEventListener('gattserverdisconnected', onDisconnected);
    }

    state.device = selectedDevice;
    state.device.addEventListener('gattserverdisconnected', onDisconnected);

    await connectToDeviceGatt(state.device, false);
  } catch (error) {
    cleanupCharacteristicListener();
    setConnectionStatus('disconnected');

    if (error.name === 'NotFoundError') {
      logMessage('SYS', 'Device selection cancelled by user.');
    } else if (error.name === 'SecurityError') {
      // Always display the real browser error message so GATT permission issues aren't masked
      logMessage('ERR', `SecurityError: ${error.message}`);
    } else {
      logMessage('ERR', `Connection failed (${error.name}): ${error.message}`);
    }
  }
}

function disconnectBLE() {
  state.userInitiatedDisconnect = true;
  cancelPendingReconnect();
  clearPendingControlTimers();
  cleanupCharacteristicListener();

  if (state.device) {
    state.device.removeEventListener('gattserverdisconnected', onDisconnected);
    if (state.device.gatt && state.device.gatt.connected) {
      state.device.gatt.disconnect();
    }
  }

  setConnectionStatus('disconnected');
  logMessage('SYS', `Disconnected from ${BLE_CONFIG.deviceName}.`);
}

function onDisconnected() {
  clearPendingControlTimers();
  cleanupCharacteristicListener();

  if (state.userInitiatedDisconnect || state.isDemoMode) {
    setConnectionStatus('disconnected');
    return;
  }

  setOperatingMode('IDLE');
  logMessage('ERR', `Bluetooth connection lost (${BLE_CONFIG.deviceName} disconnected).`);

  // Attempt automatic reconnection while the Arduino finishes its 300 ms re-advertise cycle
  scheduleAutoReconnect();
}

function scheduleAutoReconnect() {
  if (!state.device || state.userInitiatedDisconnect || state.isDemoMode) {
    setConnectionStatus('disconnected');
    return;
  }

  if (state.reconnectAttempt >= BLE_CONFIG.reconnectDelaysMs.length) {
    cancelPendingReconnect();
    setConnectionStatus('disconnected');
    logMessage('ERR', 'Auto-reconnect failed. Click "Connect BLE" once KOSHAN is advertising.');
    return;
  }

  const delayMs = BLE_CONFIG.reconnectDelaysMs[state.reconnectAttempt];
  const attemptNum = state.reconnectAttempt + 1;
  state.reconnectAttempt += 1;

  setConnectionStatus('reconnecting');
  logMessage(
    'SYS',
    `Waiting ${delayMs} ms for ${BLE_CONFIG.deviceName} to re-advertise (reconnect attempt ${attemptNum}/${BLE_CONFIG.reconnectDelaysMs.length})...`
  );

  state.reconnectTimer = setTimeout(async () => {
    state.reconnectTimer = null;

    if (state.userInitiatedDisconnect || !state.device) {
      setConnectionStatus('disconnected');
      return;
    }

    try {
      await connectToDeviceGatt(state.device, true);
    } catch (err) {
      logMessage('ERR', `Reconnect attempt ${attemptNum} failed: ${err.message}`);
      scheduleAutoReconnect();
    }
  }, delayMs);
}

// =========================================================================
// 5. SERIALIZED BLE COMMAND QUEUE & RESPONSE READBACK
// =========================================================================

/**
 * Ensures only one Web Bluetooth GATT operation executes at a time.
 * Windows/Edge throws "GATT operation already in progress" if calls overlap.
 */
function enqueueGattOperation(operationFn) {
  const resultPromise = state.gattChain.then(() => operationFn());
  // Keep the queue alive even if one operation rejects
  state.gattChain = resultPromise.catch(() => {});
  return resultPromise;
}

async function sendBleCommand(commandString) {
  if (!state.isConnected) {
    logMessage('ERR', `Cannot send "${commandString}" — not connected. Connect BLE or enable Demo Mode.`);
    return false;
  }

  const payload = textEncoder.encode(commandString);
  if (payload.length > BLE_CONFIG.maxPayloadBytes) {
    logMessage('ERR', `Command exceeds ${BLE_CONFIG.maxPayloadBytes}-byte BLE limit (${payload.length} bytes).`);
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

  // Real Web Bluetooth Write (serialized)
  try {
    const responseText = await enqueueGattOperation(async () => {
      if (!state.commandChar || !state.device || !state.device.gatt.connected) {
        throw new Error('Command characteristic unavailable (device not connected).');
      }

      if (typeof state.commandChar.writeValueWithResponse === 'function') {
        await state.commandChar.writeValueWithResponse(payload);
      } else {
        await state.commandChar.writeValue(payload);
      }

      // Firmware uses BLERead | BLEWrite and writes OK:/ERR: back to commandChar.
      // Read back the acknowledgment if notifications are not supported.
      if (!state.commandChar.properties.notify && state.commandChar.properties.read) {
        await sleep(BLE_CONFIG.readAfterWriteDelayMs);
        if (state.commandChar && state.device && state.device.gatt.connected) {
          const ackVal = await state.commandChar.readValue();
          return textDecoder.decode(ackVal).trim();
        }
      }

      return '';
    });

    if (responseText && responseText !== commandString) {
      logMessage(responseText.startsWith('ERR:') ? 'ERR' : 'RX', responseText);
      if (responseText.startsWith('ERR:')) {
        return false;
      }
    }

    return true;
  } catch (err) {
    logMessage('ERR', `Write failed: ${err.message}`);
    return false;
  }
}

// =========================================================================
// 6. STANDARD MODE, DEBUG MODE, SHEET MODE & STOP HANDLERS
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

async function startOrUpdateStandardMode() {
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
  clearPendingControlTimers();
  const success = await sendBleCommand('DBG');
  if (success) {
    state.lastSentDebugPayload = { main: '', micro: '' };
    setOperatingMode('DEBUG');
  }
}

async function sendStopCommand() {
  // Cancel any pending debounced BPM or debug slider writes before stopping
  clearPendingControlTimers();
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
  if (textEncoder.encode(command).length > BLE_CONFIG.maxPayloadBytes) {
    el.sheetModeHint.textContent = `This score exceeds the controller’s ${BLE_CONFIG.maxPayloadBytes}-byte BLE command limit.`;
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    return;
  }

  clearPendingControlTimers();
  const success = await sendBleCommand(command);
  if (success) {
    state.bpm = Number(state.sheetSections[0].bpm);
    state.playUpstrum = state.sheetSections[0].upstrum;
    setOperatingMode('SHEET');
    el.sheetModeHint.textContent =
      'Sheet sent. The controller will advance through each section automatically.';
    el.sheetModeHint.className = 'text-center text-[11px] text-emerald-300';
  }
}

// =========================================================================
// 6B. DEBUG MODE MANUAL SERVO ANGLE CONTROLS
// =========================================================================

function clampAngle(val, fallback = 90, maximum = 180) {
  const parsed = parseInt(val, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(maximum, Math.max(0, parsed));
}

// Maps 0-180° to the Arduino GuitarServo range (540 - 2560 µs)
function angleToMicroseconds(angle) {
  return Math.round(540 + (angle / 180) * (2560 - 540));
}

function updateDebugServoUI(newMainAngle, newMicroAngle, changedServo = null) {
  state.mainAngle = clampAngle(newMainAngle, state.mainAngle, 130);
  state.microAngle = clampAngle(newMicroAngle, state.microAngle, 180);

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
  if (el.mainServoArmSvg) {
    el.mainServoArmSvg.setAttribute('transform', `rotate(${mainSvgRot} 34 46)`);
  }
  if (el.microServoArmSvg) {
    el.microServoArmSvg.setAttribute('transform', `rotate(${microSvgRot} 88 46)`);
  }

  if (changedServo && state.currentMode === 'DEBUG' && state.isConnected) {
    scheduleThrottledDebugSend(changedServo);
  }
}

function scheduleThrottledDebugSend(servoTarget) {
  state.pendingDebugTargets.add(servoTarget);
  if (state.debugAngleThrottle) return;

  state.debugAngleThrottle = setTimeout(async () => {
    state.debugAngleThrottle = null;
    const targetsToSend = Array.from(state.pendingDebugTargets);
    state.pendingDebugTargets.clear();

    for (const target of targetsToSend) {
      await sendSingleServoAngle(target, false);
    }
  }, 110);
}

async function sendSingleServoAngle(servoTarget, forceSend = false) {
  const payload =
    servoTarget === 'main' ? `MAIN,${state.mainAngle}` : `PICK,${state.microAngle}`;

  if (!forceSend && payload === state.lastSentDebugPayload[servoTarget]) {
    return;
  }

  state.lastSentDebugPayload[servoTarget] = payload;
  await sendBleCommand(payload);
}

async function sendAllDebugAngles() {
  // Serialized by the GATT queue—no overlapping writes
  await sendSingleServoAngle('main', true);
  await sendSingleServoAngle('micro', true);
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
if (el.mainAngleSlider) {
  el.mainAngleSlider.addEventListener('input', (e) => {
    updateDebugServoUI(e.target.value, state.microAngle, 'main');
  });
}

if (el.mainAngleInput) {
  el.mainAngleInput.addEventListener('change', (e) => {
    updateDebugServoUI(e.target.value, state.microAngle, 'main');
  });
}

if (el.microAngleSlider) {
  el.microAngleSlider.addEventListener('input', (e) => {
    updateDebugServoUI(state.mainAngle, e.target.value, 'micro');
  });
}

if (el.microAngleInput) {
  el.microAngleInput.addEventListener('change', (e) => {
    updateDebugServoUI(state.mainAngle, e.target.value, 'micro');
  });
}

// =========================================================================
// 7. BPM, UPSTRUM & METRONOME VISUAL CONTROLS
// =========================================================================

function clampBpm(val) {
  const parsed = parseInt(val, 10);
  if (Number.isNaN(parsed)) return 60;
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
        state.liveUpdateDebounce = null;
        if (state.currentMode === 'STANDARD' && state.isConnected) {
          startOrUpdateStandardMode();
        }
      }, 200);
    }
  }
}

function setBpmPreset(bpmVal) {
  updateBpmUI(clampBpm(bpmVal), true);
}

if (el.bpmSlider) {
  el.bpmSlider.addEventListener('input', (e) => {
    updateBpmUI(clampBpm(e.target.value), true);
  });
}

if (el.bpmInput) {
  el.bpmInput.addEventListener('change', (e) => {
    updateBpmUI(clampBpm(e.target.value), true);
  });
}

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
    startOrUpdateStandardMode();
  }
}

function startMetronomeVisual() {
  stopMetronomeVisual();

  const halfBeatMs = Math.max(100, Math.round(60000 / state.bpm / 2));
  state.beatIsDown = true;

  const pulseTick = () => {
    if (!el.beatRing || !el.beatCore || !el.beatDirectionLabel) return;

    if (state.beatIsDown) {
      el.beatRing.classList.add('scale-110', 'border-sky-400');
      el.beatRing.classList.remove('border-emerald-400', 'border-slate-700');
      el.beatCore.classList.add('bg-sky-400');
      el.beatCore.classList.remove('bg-emerald-400', 'bg-slate-600');
      el.beatDirectionLabel.textContent = 'DOWNSTRUM ↓';
    } else if (state.playUpstrum) {
      el.beatRing.classList.add('scale-105', 'border-emerald-400');
      el.beatRing.classList.remove('scale-110', 'border-sky-400', 'border-slate-700');
      el.beatCore.classList.add('bg-emerald-400');
      el.beatCore.classList.remove('bg-sky-400', 'bg-slate-600');
      el.beatDirectionLabel.textContent = 'UPSTRUM ↑';
    } else {
      el.beatRing.classList.remove('scale-110', 'scale-105', 'border-sky-400', 'border-emerald-400');
      el.beatRing.classList.add('border-slate-700');
      el.beatCore.classList.remove('bg-sky-400', 'bg-emerald-400');
      el.beatCore.classList.add('bg-slate-600');
      el.beatDirectionLabel.textContent = 'RETURN (SILENT) ↑';
    }

    state.beatIsDown = !state.beatIsDown;
  };

  pulseTick();
  state.metronomeTimer = setInterval(pulseTick, halfBeatMs);
}

function stopMetronomeVisual() {
  if (state.metronomeTimer) {
    clearInterval(state.metronomeTimer);
    state.metronomeTimer = null;
  }

  if (el.beatRing) {
    el.beatRing.classList.remove('scale-110', 'scale-105', 'border-sky-400', 'border-emerald-400');
    el.beatRing.classList.add('border-slate-700');
  }
  if (el.beatCore) {
    el.beatCore.classList.remove('bg-sky-400', 'bg-emerald-400');
    el.beatCore.classList.add('bg-slate-600');
  }
  if (el.beatDirectionLabel) {
    el.beatDirectionLabel.textContent = 'IDLE';
  }
}

// =========================================================================
// 7B. SHEET MODE EDITOR & SCORE PREVIEW
// =========================================================================

function renderSheetEditor() {
  if (!el.sheetSections) return;

  el.sheetSections.innerHTML = state.sheetSections
    .map((section, index) => {
      const hasNextSection = index < state.sheetSections.length - 1;
      const pauseControl = hasNextSection
        ? `
          <label class="sheet-pause-control block text-[10px] uppercase tracking-wider text-slate-400">
            Pause before next
            <span class="mt-1 flex items-center rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 focus-within:border-sky-400">
              <input type="number" min="0" max="32767" step="${section.pauseUnit === 'seconds' ? '0.1' : '1'}" value="${escapeHtml(String(section.pause))}" data-section-index="${index}" data-field="pause" class="w-full min-w-0 bg-transparent font-mono text-sm font-bold text-white focus:outline-none" aria-label="Section ${index + 1} pause duration">
              <select data-section-index="${index}" data-field="pauseUnit" class="ml-1 shrink-0 bg-transparent text-[11px] font-semibold text-slate-400 focus:outline-none" aria-label="Section ${index + 1} pause unit">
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
    })
    .join('');

  el.sheetSectionCount.textContent = `${state.sheetSections.length} / 10 sections`;
  el.addSheetSectionBtn.disabled = state.sheetSections.length >= 10;
  el.addSheetSectionBtn.classList.toggle('opacity-40', el.addSheetSectionBtn.disabled);
  el.addSheetSectionBtn.classList.toggle('cursor-not-allowed', el.addSheetSectionBtn.disabled);
}

function addSheetSection() {
  if (state.sheetSections.length >= 10) return;
  const previous = state.sheetSections[state.sheetSections.length - 1];
  state.sheetSections.push({
    bpm: previous.bpm,
    upstrum: previous.upstrum,
    beats: '4',
    pause: '0',
    pauseUnit: 'beats',
  });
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
  if (
    !Number.isInteger(index) ||
    !state.sheetSections[index] ||
    !['bpm', 'beats', 'pause', 'pauseUnit'].includes(field)
  ) {
    return;
  }

  state.sheetSections[index][field] = input.value;

  // Keep pause input step attribute synced when unit changes without full re-render
  if (field === 'pauseUnit') {
    const pauseInput = el.sheetSections.querySelector(
      `input[data-section-index="${index}"][data-field="pause"]`
    );
    if (pauseInput) {
      pauseInput.step = input.value === 'seconds' ? '0.1' : '1';
    }
  }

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
      return {
        valid: false,
        message: `Section ${index + 1}: BPM must be a whole number from 20 to ${MAX_BPM}.`,
      };
    }
    if (!Number.isInteger(beats) || beats < 1 || beats > 32767) {
      return {
        valid: false,
        message: `Section ${index + 1}: beats must be a whole number from 1 to 32767.`,
      };
    }
    if (!Number.isFinite(pause) || pause < 0 || pause > 32767) {
      return {
        valid: false,
        message: `Section ${index + 1}: pause must be between 0 and 32767.`,
      };
    }
    if (section.pauseUnit === 'beats' && !Number.isInteger(pause)) {
      return {
        valid: false,
        message: `Section ${index + 1}: pause in beats must be a whole number.`,
      };
    }
    if (
      section.pauseUnit === 'seconds' &&
      Math.abs(pause * 10 - Math.round(pause * 10)) > 0.000001
    ) {
      return {
        valid: false,
        message: `Section ${index + 1}: pause in seconds supports tenths of a second.`,
      };
    }
    if (section.pauseUnit !== 'beats' && section.pauseUnit !== 'seconds') {
      return {
        valid: false,
        message: `Section ${index + 1}: choose beats or seconds for the pause.`,
      };
    }
  }

  return { valid: true, message: '' };
}

function buildSheetCommand() {
  return `SHEET,${state.sheetSections
    .map(
      (section, index) =>
        `${Number(section.bpm)}:${section.upstrum ? 1 : 0}:${Number(section.beats)}:${pauseDurationMs(section, index)}`
    )
    .join('|')}`;
}

function pauseDurationMs(section, index) {
  if (index >= state.sheetSections.length - 1) return 0;
  const pause = Number(section.pause);
  return section.pauseUnit === 'beats'
    ? Math.round((pause * 60000) / Number(section.bpm))
    : Math.round(pause * 1000);
}

function renderSheetScore() {
  if (!el.sheetScore) return;

  const sectionHeight = 126;
  const svgHeight = 42 + state.sheetSections.length * sectionHeight;
  const sectionsSvg = state.sheetSections
    .map((section, index) => {
      const y = 42 + index * sectionHeight;
      const parsedBeats = Number.parseInt(section.beats, 10);
      const beats = Number.isFinite(parsedBeats) ? Math.min(32767, Math.max(1, parsedBeats)) : 1;
      const fullBars = Math.floor(beats / 4);
      const remainder = beats % 4;
      const firstBarBeats = Math.min(beats, 4);
      const staffTop = y + 34;
      const staffLines = Array.from({ length: 5 }, (_, line) => {
        const lineY = staffTop + line * 8;
        return `<line x1="24" y1="${lineY}" x2="736" y2="${lineY}" stroke="#b8aa96" stroke-width="1"/>`;
      }).join('');
      const drawBeat = (beatIndex, x, label) => {
        const downX = x;
        const upX = x + 17;
        const downTop = staffTop + 4;
        const downBottom = staffTop + 27;
        const upTop = staffTop + 4;
        const upBottom = staffTop + 27;
        const upColor = section.upstrum ? '#945443' : '#a9a092';
        const upDash = section.upstrum ? '' : ' stroke-dasharray="2 2"';
        return `
          <g aria-label="Beat ${label}: downstroke and ${section.upstrum ? 'upstroke' : 'muted return'}">
            <line x1="${downX}" y1="${downTop}" x2="${downX}" y2="${downBottom - 4}" stroke="#383229" stroke-width="2"/>
            <path d="M ${downX - 4} ${downBottom - 7} L ${downX} ${downBottom} L ${downX + 4} ${downBottom - 7} Z" fill="#383229"/>
            <line x1="${upX}" y1="${upBottom}" x2="${upX}" y2="${upTop + 4}" stroke="${upColor}" stroke-width="2"${upDash}/>
            <path d="M ${upX - 4} ${upTop + 7} L ${upX} ${upTop} L ${upX + 4} ${upTop + 7} Z" fill="${upColor}"/>
            <text x="${downX + 8}" y="${staffTop + 46}" text-anchor="middle" fill="#74695c" font-size="9" font-family="sans-serif">${label}</text>
          </g>
        `;
      };
      const firstBar = Array.from({ length: firstBarBeats }, (_, beat) =>
        drawBeat(beat, 48 + beat * 42, beat + 1)
      ).join('');
      const remainderBar =
        remainder > 0
          ? `
            <line x1="268" y1="${staffTop}" x2="268" y2="${staffTop + 32}" stroke="#74695c" stroke-width="1.5"/>
            ${Array.from({ length: remainder }, (_, beat) =>
              drawBeat(beat + 4, 292 + beat * 42, beat + 5)
            ).join('')}
          `
          : '';
      const repeatLabel =
        fullBars > 1
          ? `<text x="238" y="${staffTop + 19}" text-anchor="middle" fill="#74695c" font-size="11" font-weight="600" font-family="sans-serif">× ${fullBars} bars</text>`
          : '';
      const pauseMs = pauseDurationMs(section, index);
      const pauseLabel =
        index < state.sheetSections.length - 1 && pauseMs > 0
          ? ` · pause ${pauseMs} ms`
          : '';

      return `
        <g class="sheet-section-score">
          <text x="24" y="${y + 16}" fill="#383229" font-size="13" font-weight="700" font-family="sans-serif">
            Section ${index + 1} · ${escapeHtml(String(section.bpm))} BPM · ${escapeHtml(String(section.beats))} beats · ${section.upstrum ? 'down + audible up' : 'down + muted return'}${pauseLabel}
          </text>
          ${staffLines}
          ${firstBar}
          ${remainderBar}
          ${repeatLabel}
          <line x1="24" y1="${y + 112}" x2="736" y2="${y + 112}" stroke="#ded2bf" stroke-width="1"/>
        </g>
      `;
    })
    .join('');

  el.sheetScore.innerHTML = `
    <svg class="sheet-staff" xmlns="http://www.w3.org/2000/svg" width="760" height="${svgHeight}" viewBox="0 0 760 ${svgHeight}" role="img" aria-label="Rendered strumming sheet music">
      <rect x="0" y="0" width="760" height="${svgHeight}" fill="#fffdf8"/>
      <text x="24" y="24" fill="#383229" font-size="17" font-weight="700" font-family="Georgia, serif">KOSHAN · STRUM SCORE</text>
      <text x="736" y="24" text-anchor="end" fill="#74695c" font-size="10" font-family="sans-serif">↓ downstroke · ↑ audible upstroke · dashed ↑ muted return</text>
      ${sectionsSvg}
    </svg>
  `;
}

async function exportSheetImage() {
  const svg = el.sheetScore && el.sheetScore.querySelector('svg');
  if (!svg) {
    el.sheetModeHint.textContent = 'The sheet image is not available to export.';
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    return;
  }

  let svgUrl;
  try {
    const svgBlob = new Blob([new XMLSerializer().serializeToString(svg)], {
      type: 'image/svg+xml;charset=utf-8',
    });
    svgUrl = URL.createObjectURL(svgBlob);
    const image = await new Promise((resolve, reject) => {
      const renderedImage = new Image();
      renderedImage.onload = () => resolve(renderedImage);
      renderedImage.onerror = () => reject(new Error('The rendered score could not be loaded.'));
      renderedImage.src = svgUrl;
    });
    const viewBox = svg.viewBox.baseVal;
    const canvas = document.createElement('canvas');
    canvas.width = viewBox.width * 2;
    canvas.height = viewBox.height * 2;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas image export is unavailable in this browser.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('The browser could not create the PNG image.');

    const pngUrl = URL.createObjectURL(pngBlob);
    const downloadLink = document.createElement('a');
    downloadLink.href = pngUrl;
    downloadLink.download = 'koshan-strum-score.png';
    document.body.appendChild(downloadLink);
    downloadLink.click();
    setTimeout(() => {
      downloadLink.remove();
      URL.revokeObjectURL(pngUrl);
    }, 1000);
    el.sheetModeHint.textContent = 'Sheet image exported as PNG.';
    el.sheetModeHint.className = 'text-center text-[11px] text-emerald-300';
    logMessage('SYS', 'Sheet score exported as PNG.');
  } catch (err) {
    el.sheetModeHint.textContent = `Could not export sheet image: ${err.message}`;
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    logMessage('ERR', `Sheet image export failed: ${err.message}`);
  } finally {
    if (svgUrl) URL.revokeObjectURL(svgUrl);
  }
}

function refreshSheetPreview() {
  const validation = validateSheetSections();
  renderSheetScore();

  if (validation.valid) {
    const command = buildSheetCommand();
    const byteLength = textEncoder.encode(command).length;
    el.sheetCommandPreview.textContent = command;
    el.sheetCommandLength.textContent = `${byteLength} / ${BLE_CONFIG.maxPayloadBytes} bytes`;
    el.sheetCommandLength.className = `text-[10px] font-mono ${
      byteLength <= BLE_CONFIG.maxPayloadBytes ? 'text-slate-500' : 'text-rose-300'
    }`;
    el.startSheetBtn.disabled = byteLength > BLE_CONFIG.maxPayloadBytes;

    if (byteLength > BLE_CONFIG.maxPayloadBytes) {
      el.sheetModeHint.textContent = `This score exceeds the controller’s ${BLE_CONFIG.maxPayloadBytes}-byte BLE command limit.`;
      el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
    } else {
      el.sheetModeHint.textContent = 'Ready to transmit sheet sequence to KOSHAN.';
      el.sheetModeHint.className = 'text-center text-[11px] text-slate-400';
    }
  } else {
    el.sheetCommandPreview.textContent = '—';
    el.sheetCommandLength.textContent = `0 / ${BLE_CONFIG.maxPayloadBytes} bytes`;
    el.sheetCommandLength.className = 'text-[10px] font-mono text-rose-300';
    el.startSheetBtn.disabled = true;
    el.sheetModeHint.textContent = validation.message;
    el.sheetModeHint.className = 'text-center text-[11px] text-rose-300';
  }
}