/**
 * MoDAR-1.7B Anonymous Double-Blind Dual-Mode Web Demo Frontend
 * - Offline / fallback: auto-plays pre-rendered 1280x720 Studio Clay Mannequin MP4 videos.
 * - Interactive 3D: real-time Three.js studio viewport with switchable open-source rigged characters.
 * - Live GPU backend: automatically discovers ./api_endpoint.json (fixed Cloudflare Worker gateway
 *   or direct endpoint URL) and polls every 12s; streams 16-frame causal NDJSON chunks directly into
 *   the active 3D character rig.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { SmplRetargeter } from './retarget.js';

const SEG_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4', '#f97316', '#84cc16'];

const BUILTIN_CHARS = [
  { id: 'white_clay', label: 'Studio Clay Mannequin (Default)', url: './assets/characters/Xbot.glb', style: 'white_clay', dot: '#f2f0eb' },
  { id: 'xbot', label: 'X-Bot Articulated Rig (Mixamo)', url: './assets/characters/Xbot.glb', style: 'original', dot: '#60a5fa' },
  { id: 'michelle', label: 'Michelle Character (MIT)', url: './assets/characters/Michelle.glb', style: 'original', dot: '#f472b6' },
  { id: 'soldier', label: 'Vanguard Character (MIT)', url: './assets/characters/Soldier.glb', style: 'original', dot: '#4ade80' },
  { id: 'bronze_clay', label: 'Bronze Sculpture Clay', url: './assets/characters/Xbot.glb', style: 'bronze_clay', dot: '#b89c72' },
];

const URL_PARAMS = new URLSearchParams(window.location.search);
const IS_CAPTURE_MODE = URL_PARAMS.get('capture') === '1';
const INITIAL_API_OVERRIDE = (URL_PARAMS.get('api') || '').trim().replace(/\/+$/, '');
const IS_LOCAL_HOST = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
const ASSET_VER = '20270128v3';
function withVer(u) {
  if (!u || u.startsWith('blob:') || u.startsWith('data:')) return u;
  return `${u}${u.includes('?') ? '&' : '?'}v=${ASSET_VER}`;
}

const state = {
  presets: [],
  activeCategory: 'switch',
  activePresetId: null,
  activeMotion: null,
  mode: 'video', // 'video' | '3d'
  apiOnline: false,
  apiUrl: INITIAL_API_OVERRIDE,
  manualApiUrl: Boolean(INITIAL_API_OVERRIDE),
  activeCharId: 'white_clay',
  customChars: [],
  retargeter: null,
  gltfCache: new Map(),
  playing: true,
  loop: true,
  speed: 1.0,
  followCam: true,
  frameFloat: 0,
  lastTickMs: 0,
  streamAbort: null,
  liveSegmentsDraft: [
    { prompt: 'a person walks forward briskly.', duration_s: 3.7 },
    { prompt: 'a person waves hello with their right hand.', duration_s: 3.2 },
    { prompt: 'a person turns around and does jumping jacks.', duration_s: 3.7 },
  ],
  streamingActive: false,
  liveTailRaw135: [],
};

// DOM refs
const $ = (id) => document.getElementById(id);
const el = {
  btnModeVideo: $('btnModeVideo'),
  btnMode3D: $('btnMode3D'),
  apiStatusPill: $('apiStatusPill'),
  apiUrlInput: $('apiUrlInput'),
  btnCheckApi: $('btnCheckApi'),
  charButtons: $('charButtons'),
  glbFileInput: $('glbFileInput'),
  retargetBadge: $('retargetBadge'),
  stage3d: $('stage3d'),
  offlineVideo: $('offlineVideo'),
  stageHud: $('stageHud'),
  hudTag: $('hudTag'),
  hudSwitchFlash: $('hudSwitchFlash'),
  hudPromptEn: $('hudPromptEn'),
  stageLoading: $('stageLoading'),
  stageLoadingText: $('stageLoadingText'),
  btnPlayPause: $('btnPlayPause'),
  btnLoop: $('btnLoop'),
  speedSelect: $('speedSelect'),
  btnFollowCam: $('btnFollowCam'),
  btnResetCam: $('btnResetCam'),
  timeReadout: $('timeReadout'),
  timelineBar: $('timelineBar'),
  timelineSegments: $('timelineSegments'),
  timelineHead: $('timelineHead'),
  timelineLegend: $('timelineLegend'),
  tabSingle: $('tabSingle'),
  tabSwitch: $('tabSwitch'),
  presetGrid: $('presetGrid'),
  consoleModeTag: $('consoleModeTag'),
  offlineNotice: $('offlineNotice'),
  liveConsoleBody: $('liveConsoleBody'),
  liveTabSingle: $('liveTabSingle'),
  liveTabSwitch: $('liveTabSwitch'),
  liveSinglePanel: $('liveSinglePanel'),
  liveSwitchPanel: $('liveSwitchPanel'),
  singlePromptInput: $('singlePromptInput'),
  autoLengthCheck: $('autoLengthCheck'),
  singleDurInput: $('singleDurInput'),
  btnRunSingle: $('btnRunSingle'),
  switchSegList: $('switchSegList'),
  btnAddSeg: $('btnAddSeg'),
  btnResetSegs: $('btnResetSegs'),
  btnRunSwitch: $('btnRunSwitch'),
  midstreamInput: $('midstreamInput'),
  btnMidstreamSwitch: $('btnMidstreamSwitch'),
  btnStopStream: $('btnStopStream'),
  telFirstChunk: $('telFirstChunk'),
  telSwitchLat: $('telSwitchLat'),
  telFps: $('telFps'),
  telChunks: $('telChunks'),
};

// --- Three.js Studio Scene Setup ---
let renderer, scene, camera, controls, keyLight, camTargetPrev;
const gltfLoader = new GLTFLoader();

function initThree() {
  const width = IS_CAPTURE_MODE ? 1280 : (el.stage3d.clientWidth || 960);
  const height = IS_CAPTURE_MODE ? 720 : (el.stage3d.clientHeight || 540);
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: IS_CAPTURE_MODE });
  renderer.setPixelRatio(IS_CAPTURE_MODE ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height, false);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  el.stage3d.innerHTML = '';
  el.stage3d.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x131822);
  scene.fog = new THREE.Fog(0x131822, 10, 28);

  camera = new THREE.PerspectiveCamera(36, width / height, 0.05, 80);
  camera.position.set(2.85, 1.65, 3.45);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, IS_CAPTURE_MODE ? 0.78 : 0.88, 0);
  controls.minDistance = 1.1;
  controls.maxDistance = 14;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.update();
  camTargetPrev = new THREE.Vector3(0, IS_CAPTURE_MODE ? 0.78 : 0.88, 0);

  // Academic Studio 3-Point Lighting
  const hemi = new THREE.HemisphereLight(0xf3f6fc, 0x263042, 0.95);
  scene.add(hemi);

  keyLight = new THREE.DirectionalLight(0xfff9f0, 1.85);
  keyLight.position.set(4.5, 7.5, 5.2);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 26;
  const d = 5.5;
  keyLight.shadow.camera.left = -d;
  keyLight.shadow.camera.right = d;
  keyLight.shadow.camera.top = d;
  keyLight.shadow.camera.bottom = -d;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const rimLight = new THREE.DirectionalLight(0x9ec5ff, 0.72);
  rimLight.position.set(-4.5, 4.0, -4.5);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.45);
  fillLight.position.set(-3.5, 2.2, 3.5);
  scene.add(fillLight);

  // Studio floor plane + subtle grid
  const floorGeo = new THREE.CircleGeometry(18, 64);
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x1e2532,
    roughness: 0.88,
    metalness: 0.05,
  });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const grid = new THREE.GridHelper(20, 20, 0x3b4861, 0x263042);
  grid.position.y = 0.002;
  scene.add(grid);

  if (!IS_CAPTURE_MODE) {
    window.addEventListener('resize', () => {
      if (!renderer || el.stage3d.classList.contains('hidden')) return;
      const w = el.stage3d.clientWidth || 960;
      const h = el.stage3d.clientHeight || 540;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
  }
}

function getAllChars() {
  return [...BUILTIN_CHARS, ...state.customChars];
}

function renderCharButtons() {
  el.charButtons.innerHTML = '';
  for (const ch of getAllChars()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'char-btn' + (ch.id === state.activeCharId ? ' active' : '');
    btn.innerHTML = `<span class="char-dot" style="background:${ch.dot}"></span><span>${ch.label}</span>`;
    btn.onclick = () => selectCharacter(ch.id, true);
    el.charButtons.appendChild(btn);
  }
}

function showLoading(text) {
  el.stageLoadingText.textContent = text;
  el.stageLoading.classList.remove('hidden');
}
function hideLoading() {
  el.stageLoading.classList.add('hidden');
}

async function loadGltfCached(url) {
  const vUrl = withVer(url);
  if (state.gltfCache.has(vUrl)) return state.gltfCache.get(vUrl);
  const gltf = await new Promise((resolve, reject) => {
    gltfLoader.load(vUrl, resolve, undefined, reject);
  });
  state.gltfCache.set(vUrl, gltf);
  return gltf;
}

async function selectCharacter(charId, autoSwitch3D = false) {
  const ch = getAllChars().find((x) => x.id === charId);
  if (!ch) return;
  state.activeCharId = charId;
  renderCharButtons();

  if (autoSwitch3D && state.mode !== '3d') {
    setStageMode('3d');
  }
  showLoading(`Loading ${ch.label}...`);
  try {
    const gltf = await loadGltfCached(ch.url);
    if (state.retargeter) {
      scene.remove(state.retargeter.wrapper);
    }
    const ret = new SmplRetargeter(gltf.scene, { style: ch.style });
    state.retargeter = ret;
    scene.add(ret.wrapper);
    const shortTag = ch.id === 'white_clay' ? 'Studio Clay' : ch.id;
    el.retargetBadge.textContent = `${shortTag} · ${ret.mappedCount}/22 Bones · s=${ret.debugInfo.scaleFactor}`;
    if (state.activeMotion && state.activeMotion.num_frames > 0) {
      applyMotionFrame(Math.min(Math.floor(state.frameFloat), state.activeMotion.num_frames - 1), true);
    }
  } catch (err) {
    console.error('Failed to load character:', err);
    el.retargetBadge.textContent = `Load failed: ${err.message}`;
    if (IS_CAPTURE_MODE) throw err;
  } finally {
    hideLoading();
  }
}

function setStageMode(mode) {
  state.mode = mode;
  el.btnModeVideo.classList.toggle('active', mode === 'video');
  el.btnMode3D.classList.toggle('active', mode === '3d');
  if (mode === 'video') {
    el.stage3d.classList.add('hidden');
    el.offlineVideo.classList.remove('hidden');
    el.stageHud.classList.add('hidden');
    el.hudTag.textContent = 'Pre-Rendered Showcase · Studio Clay Mannequin';
    if (state.activePresetId) {
      const pr = state.presets.find((p) => p.id === state.activePresetId);
      if (pr) {
        const vSrc = withVer(pr.video_url);
        if (!el.offlineVideo.src.endsWith(vSrc.replace('./', ''))) {
          el.offlineVideo.src = vSrc;
        }
        el.offlineVideo.playbackRate = state.speed;
        el.offlineVideo.loop = state.loop;
        if (state.playing) el.offlineVideo.play().catch(() => {});
      }
    }
  } else {
    el.offlineVideo.pause();
    el.offlineVideo.classList.add('hidden');
    el.stage3d.classList.remove('hidden');
    el.stageHud.classList.remove('hidden');
    const w = el.stage3d.clientWidth || 960;
    const h = el.stage3d.clientHeight || 540;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    const ch = getAllChars().find((x) => x.id === state.activeCharId);
    el.hudTag.textContent = state.streamingActive
      ? `🟢 Live Streaming · ${ch?.label || ''}`
      : `🧊 Interactive 3D Viewport · ${ch?.label || ''}`;
  }
}

function resetCamera() {
  const rp = state.retargeter ? state.retargeter.getRootWorldPosition() : new THREE.Vector3(0, 0.92, 0);
  const tgtY = IS_CAPTURE_MODE ? 0.78 : 0.88;
  controls.target.set(rp.x, tgtY, rp.z);
  camera.position.set(rp.x + 2.85, IS_CAPTURE_MODE ? 1.65 : 1.75, rp.z + (IS_CAPTURE_MODE ? 3.45 : 3.60));
  camTargetPrev.copy(controls.target);
  controls.update();
}

function getActiveSegment(motion, frameIdx) {
  if (!motion || !motion.segments || !motion.segments.length) return null;
  for (const s of motion.segments) {
    if (frameIdx >= s.start_frame && frameIdx < s.end_frame) return s;
  }
  return motion.segments[motion.segments.length - 1];
}

function updateTimelineUI(motion) {
  el.timelineSegments.innerHTML = '';
  el.timelineLegend.innerHTML = '';
  if (!motion || !motion.segments || !motion.segments.length) return;
  const total = Math.max(1, motion.num_frames);
  motion.segments.forEach((s, idx) => {
    const col = SEG_COLORS[idx % SEG_COLORS.length];
    const pct = (100 * (s.end_frame - s.start_frame)) / total;
    const segDiv = document.createElement('div');
    segDiv.className = 'tseg';
    segDiv.style.width = `${pct}%`;
    segDiv.style.background = col;
    segDiv.textContent = `P${idx + 1}`;
    segDiv.title = s.prompt;
    el.timelineSegments.appendChild(segDiv);

    const leg = document.createElement('span');
    leg.className = 'legend-item';
    const shortTxt = s.prompt.length > 34 ? s.prompt.slice(0, 34) + '...' : s.prompt;
    leg.innerHTML = `<span class="legend-dot" style="background:${col}"></span><b>P${idx + 1}</b> ${shortTxt}`;
    el.timelineLegend.appendChild(leg);
  });
}

function updatePromptHud(frameIdx) {
  const m = state.activeMotion;
  if (!m) return;
  const seg = getActiveSegment(m, frameIdx);
  if (seg) {
    el.hudPromptEn.textContent = `[P${seg.index + 1}/${m.segments.length}] ${seg.prompt}`;
    const nearSwitch = m.segments.some((s) => s.start_frame > 0 && frameIdx >= s.start_frame && frameIdx < s.start_frame + 22);
    el.hudSwitchFlash.classList.toggle('hidden', !nearSwitch);
  }
  const dur = Math.max(0.01, m.num_frames / (m.fps || 30));
  const cur = Math.min(dur, frameIdx / (m.fps || 30));
  el.timeReadout.textContent = `${cur.toFixed(1)}s / ${dur.toFixed(1)}s`;
  el.timelineHead.style.left = `${(100 * Math.min(m.num_frames - 1, Math.max(0, frameIdx))) / Math.max(1, m.num_frames - 1)}%`;
}

function applyMotionFrame(frameIdx, forceSnapCam = false) {
  const m = state.activeMotion;
  if (!m || !state.retargeter || m.num_frames === 0) return;
  const i = Math.max(0, Math.min(m.num_frames - 1, frameIdx));
  state.retargeter.applyFrame(m.root_pos[i], m.world_quats[i]);

  const rp = state.retargeter.getRootWorldPosition();
  if (keyLight) {
    keyLight.position.set(rp.x + 4.5, 7.5, rp.z + 5.2);
    keyLight.target.position.set(rp.x, 0.85, rp.z);
    keyLight.target.updateMatrixWorld();
  }
  if (state.followCam || forceSnapCam) {
    const desired = new THREE.Vector3(rp.x, IS_CAPTURE_MODE ? 0.78 : 0.88, rp.z);
    if (forceSnapCam) {
      const delta = desired.clone().sub(camTargetPrev);
      camera.position.add(delta);
      controls.target.copy(desired);
      camTargetPrev.copy(desired);
    } else {
      const delta = desired.clone().sub(camTargetPrev).multiplyScalar(0.12);
      camera.position.add(delta);
      controls.target.add(delta);
      camTargetPrev.add(delta);
    }
  }
  updatePromptHud(i);
}

// --- Presets ---
function renderPresetGrid() {
  el.presetGrid.innerHTML = '';
  const list = state.presets.filter((p) => p.category === state.activeCategory);
  for (const p of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-item' + (p.id === state.activePresetId ? ' active' : '');
    const badge = p.num_switches > 0 ? `${p.num_switches + 1} Stages` : 'Single Prompt';
    btn.innerHTML = `<div class="preset-title">${p.title}</div><div class="preset-meta">${badge} · ${p.duration_s.toFixed(1)}s</div>`;
    btn.onclick = () => selectPreset(p.id);
    el.presetGrid.appendChild(btn);
  }
}

async function selectPreset(presetId) {
  const p = state.presets.find((x) => x.id === presetId);
  if (!p) return;
  stopLiveStream();
  state.activePresetId = presetId;
  state.activeCategory = p.category;
  el.tabSingle.classList.toggle('active', p.category === 'single');
  el.tabSwitch.classList.toggle('active', p.category === 'switch');
  renderPresetGrid();

  const resp = await fetch(withVer(p.motion_url));
  const motion = await resp.json();
  state.activeMotion = motion;
  state.liveTailRaw135 = motion.tail_raw135 || [];
  state.frameFloat = 0;
  updateTimelineUI(motion);
  applyMotionFrame(0, true);

  if (state.mode === 'video') {
    el.offlineVideo.src = withVer(p.video_url);
    el.offlineVideo.loop = state.loop;
    el.offlineVideo.playbackRate = state.speed;
    if (state.playing) {
      el.offlineVideo.play().catch(() => {});
    }
  }
}

// --- Automatic Cloud Endpoint Discovery & Health Check ---
function setOfflineUI() {
  state.apiOnline = false;
  el.apiStatusPill.className = 'status-pill offline';
  el.apiStatusPill.textContent = '⚪ Live GPU Offline · Video Showcase';
  el.consoleModeTag.className = 'mini-tag offline';
  el.consoleModeTag.textContent = 'OFFLINE';
  el.offlineNotice.classList.remove('hidden');
  el.liveConsoleBody.classList.add('disabled');
}

function setOnlineUI(info) {
  state.apiOnline = true;
  const isSelftest = Boolean(info.selftest_replay);
  el.apiStatusPill.className = 'status-pill online';
  el.apiStatusPill.textContent = isSelftest
    ? `🟢 Protocol Check Online (${info.device || 'CPU'})`
    : `🟢 Live GPU Online · ${info.gpu || 'Cloud GPU'}`;
  el.consoleModeTag.className = 'mini-tag online';
  el.consoleModeTag.textContent = isSelftest ? 'TEST' : 'LIVE';
  el.offlineNotice.classList.add('hidden');
  el.liveConsoleBody.classList.remove('disabled');
}

async function discoverEndpoint() {
  if (state.manualApiUrl) return state.apiUrl;
  try {
    const resp = await fetch(`./api_endpoint.json?t=${Date.now()}`, { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      const gwUrl = String(data.gateway_url || '').trim().replace(/\/+$/, '');
      if (gwUrl.startsWith('https://') || gwUrl.startsWith('http://')) {
        try {
          const gwCtrl = new AbortController();
          const gwTimer = setTimeout(() => gwCtrl.abort(), 3500);
          const gwResp = await fetch(`${gwUrl}/endpoint?t=${Date.now()}`, { cache: 'no-store', signal: gwCtrl.signal });
          clearTimeout(gwTimer);
          if (gwResp.ok) {
            const gwData = await gwResp.json();
            const resolved = String(gwData.api_url || '').trim().replace(/\/+$/, '');
            state.apiUrl = (resolved.startsWith('https://') || resolved.startsWith('http://')) ? resolved : '';
            if (document.activeElement !== el.apiUrlInput) {
              el.apiUrlInput.value = state.apiUrl || gwUrl;
            }
            return state.apiUrl;
          }
        } catch (_) {
          // Gateway temporarily unreachable; stay offline cleanly
        }
        state.apiUrl = '';
        if (document.activeElement !== el.apiUrlInput) {
          el.apiUrlInput.value = gwUrl;
        }
        return '';
      }

      const cand = String(data.api_url || '').trim().replace(/\/+$/, '');
      if (cand.startsWith('https://') || cand.startsWith('http://')) {
        state.apiUrl = cand;
        if (document.activeElement !== el.apiUrlInput) {
          el.apiUrlInput.value = cand;
        }
        return cand;
      }
      if (cand === '' && !IS_LOCAL_HOST) {
        state.apiUrl = '';
        if (document.activeElement !== el.apiUrlInput) {
          el.apiUrlInput.value = '';
        }
        return '';
      }
    }
  } catch (_) {
    // Ignore transient discovery fetch errors
  }
  if (!state.apiUrl && IS_LOCAL_HOST) {
    state.apiUrl = 'http://127.0.0.1:8765';
    if (document.activeElement !== el.apiUrlInput) {
      el.apiUrlInput.value = state.apiUrl;
    }
  }
  return state.apiUrl;
}

async function syncEndpointAndHealth(forceInput = false) {
  if (forceInput) {
    const typed = (el.apiUrlInput.value || '').trim().replace(/\/+$/, '');
    state.apiUrl = typed;
    state.manualApiUrl = Boolean(typed);
  } else {
    await discoverEndpoint();
  }

  let url = state.apiUrl;
  if (!url) {
    setOfflineUI();
    return;
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(`${url}/api/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    let info = await resp.json();
    // If the user manually entered a Cloudflare Worker gateway URL, resolve the active backend tunnel
    if (info.status === 'gateway' && info.api_url) {
      url = String(info.api_url).trim().replace(/\/+$/, '');
      state.apiUrl = url;
      const ctrl2 = new AbortController();
      const timer2 = setTimeout(() => ctrl2.abort(), 3500);
      const resp2 = await fetch(`${url}/api/health`, { signal: ctrl2.signal });
      clearTimeout(timer2);
      if (!resp2.ok) throw new Error(`HTTP ${resp2.status}`);
      info = await resp2.json();
    }
    if (info.status !== 'online') throw new Error('not online');
    setOnlineUI(info);
  } catch (_) {
    setOfflineUI();
  }
}

function stopLiveStream() {
  if (state.streamAbort) {
    state.streamAbort.abort();
    state.streamAbort = null;
  }
  state.streamingActive = false;
  el.btnStopStream.classList.add('hidden');
}

function renderSwitchSegEditor() {
  el.switchSegList.innerHTML = '';
  state.liveSegmentsDraft.forEach((seg, idx) => {
    const row = document.createElement('div');
    row.className = 'seg-row';
    const col = SEG_COLORS[idx % SEG_COLORS.length];
    row.innerHTML = `
      <div class="seg-row-top">
        <span><b style="color:${col}">● Prompt ${idx + 1}</b></span>
        <span style="display:inline-flex;align-items:center;gap:4px;">
          <input type="number" min="2.1" max="8.0" step="0.5" value="${seg.duration_s}" data-idx="${idx}" class="seg-dur-input" />s
          ${state.liveSegmentsDraft.length > 2 ? `<button type="button" class="ghost-btn" data-del="${idx}" style="padding:1px 6px;">×</button>` : ''}
        </span>
      </div>
      <input type="text" class="seg-prompt-input" value="${seg.prompt.replace(/"/g, '&quot;')}" data-idx="${idx}" />
    `;
    el.switchSegList.appendChild(row);
  });
  el.switchSegList.querySelectorAll('.seg-prompt-input').forEach((inp) => {
    inp.oninput = (e) => {
      state.liveSegmentsDraft[Number(e.target.dataset.idx)].prompt = e.target.value;
    };
  });
  el.switchSegList.querySelectorAll('.seg-dur-input').forEach((inp) => {
    inp.onchange = (e) => {
      state.liveSegmentsDraft[Number(e.target.dataset.idx)].duration_s = Math.max(2.1, Math.min(8.0, Number(e.target.value) || 3.2));
    };
  });
  el.switchSegList.querySelectorAll('[data-del]').forEach((btn) => {
    btn.onclick = (e) => {
      state.liveSegmentsDraft.splice(Number(e.target.dataset.del), 1);
      renderSwitchSegEditor();
    };
  });
}

async function runLiveStream({ segments, autoLength = false, continueMidstream = false }) {
  if (!state.apiOnline || !state.apiUrl) return;
  stopLiveStream();
  setStageMode('3d');
  state.streamingActive = true;
  el.btnStopStream.classList.remove('hidden');
  el.hudTag.textContent = `🟢 Live Streaming (${segments.length} stage${segments.length > 1 ? 's' : ''})...`;
  el.telFirstChunk.textContent = '...';
  el.telSwitchLat.textContent = '-- ms';
  el.telFps.textContent = '-- FPS';
  el.telChunks.textContent = '0';

  const appendMode = continueMidstream && state.activeMotion && state.liveTailRaw135 && state.liveTailRaw135.length >= 16;
  const baseFrame = appendMode ? state.activeMotion.num_frames : 0;
  const baseSegCount = appendMode ? state.activeMotion.segments.length : 0;
  const prevLastRoot = (appendMode && state.activeMotion.root_pos.length > 0)
    ? state.activeMotion.root_pos[state.activeMotion.root_pos.length - 1]
    : [0, 0, 0];
  const anchorX = appendMode ? prevLastRoot[0] : 0;
  const anchorZ = appendMode ? prevLastRoot[2] : 0;
  const motion = appendMode
    ? state.activeMotion
    : {
        id: 'live_stream',
        fps: 30,
        num_frames: 0,
        segments: [],
        root_pos: [],
        world_quats: [],
      };
  state.activeMotion = motion;
  if (!appendMode) {
    state.frameFloat = 0;
    state.liveTailRaw135 = [];
  }

  const ctrl = new AbortController();
  state.streamAbort = ctrl;
  const payload = {
    segments,
    auto_length: Boolean(autoLength),
    prefix_raw135: appendMode ? state.liveTailRaw135.slice(-64) : null,
    seed: Math.floor(Math.random() * 1000000) + 1007,
  };

  let receivedChunks = 0;
  let receivedFrames = 0;
  const tStart = performance.now();

  try {
    const resp = await fetch(`${state.apiUrl}/api/stream_generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s) continue;
        const msg = JSON.parse(s);
        if (msg.type === 'chunk') {
          const prevSegIdx = msg.seg_index + baseSegCount;
          const localStart = baseFrame + msg.start_frame;
          const localEnd = localStart + msg.root_pos.length;
          for (let k = 0; k < msg.root_pos.length; k++) {
            const rp = msg.root_pos[k];
            motion.root_pos.push([rp[0] + anchorX, rp[1], rp[2] + anchorZ]);
            motion.world_quats.push(msg.world_quats[k]);
          }
          motion.num_frames = motion.root_pos.length;
          if (msg.raw135_tail) {
            state.liveTailRaw135 = state.liveTailRaw135.concat(msg.raw135_tail).slice(-64);
          }
          let segObj = motion.segments.find((x) => x.index === prevSegIdx);
          if (!segObj) {
            segObj = {
              index: prevSegIdx,
              start_frame: localStart,
              end_frame: localEnd,
              prompt: msg.prompt,
            };
            motion.segments.push(segObj);
          } else {
            segObj.end_frame = Math.max(segObj.end_frame, localEnd);
          }
          updateTimelineUI(motion);

          receivedChunks += 1;
          receivedFrames += msg.root_pos.length;
          const elapsedS = Math.max(0.01, (performance.now() - tStart) / 1000);
          el.telChunks.textContent = String(receivedChunks);
          el.telFps.textContent = `${(msg.stream_fps || (receivedFrames / elapsedS)).toFixed(1)} FPS`;
          if (msg.first_chunk_ms != null) el.telFirstChunk.textContent = `${msg.first_chunk_ms.toFixed(1)} ms`;
          if (msg.switch_ms != null) el.telSwitchLat.textContent = `${msg.switch_ms.toFixed(1)} ms`;

          if (receivedChunks === 1) {
            state.playing = true;
            if (appendMode) {
              state.frameFloat = Math.max(0, baseFrame - 4);
              applyMotionFrame(Math.floor(state.frameFloat), false);
            } else {
              state.frameFloat = 0;
              applyMotionFrame(0, true);
            }
          }
        } else if (msg.type === 'error') {
          throw new Error(msg.message || 'Server error');
        }
      }
    }
    el.hudTag.textContent = `✅ Stream Complete (${motion.num_frames}f · ${(motion.num_frames / 30).toFixed(1)}s)`;
  } catch (err) {
    if (err.name !== 'AbortError') {
      console.error('Live stream error:', err);
      el.hudTag.textContent = `⚠️ Stream Error: ${err.message}`;
    }
  } finally {
    state.streamingActive = false;
    state.streamAbort = null;
    el.btnStopStream.classList.add('hidden');
  }
}

// --- Animation Loop ---
function tick(nowMs) {
  requestAnimationFrame(tick);
  if (IS_CAPTURE_MODE) return;
  if (!state.lastTickMs) state.lastTickMs = nowMs;
  const dtS = Math.min(0.1, (nowMs - state.lastTickMs) / 1000);
  state.lastTickMs = nowMs;

  if (state.mode === '3d') {
    const m = state.activeMotion;
    if (m && m.num_frames > 0 && state.playing) {
      state.frameFloat += dtS * (m.fps || 30) * state.speed;
      if (state.frameFloat >= m.num_frames) {
        if (state.streamingActive) {
          state.frameFloat = m.num_frames - 1;
        } else if (state.loop) {
          state.frameFloat = state.frameFloat % m.num_frames;
        } else {
          state.frameFloat = m.num_frames - 1;
          state.playing = false;
          el.btnPlayPause.textContent = '▶ Play';
        }
      }
      applyMotionFrame(Math.floor(state.frameFloat), false);
    }
    controls.update();
    renderer.render(scene, camera);
  }
}

// --- Headless Offline Video Capture Hooks (pure English academic HUD) ---
function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 2) {
  const words = String(text || '').split(/\s+/);
  let line = '';
  let drawn = 0;
  for (let i = 0; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y + drawn * lineHeight);
      drawn += 1;
      if (drawn >= maxLines - 1) {
        const rest = words.slice(i).join(' ');
        const clipped = rest.length > 96 ? rest.slice(0, 93) + '...' : rest;
        ctx.fillText(clipped, x, y + drawn * lineHeight);
        return;
      }
      line = words[i];
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, y + drawn * lineHeight);
}

function setupCaptureHooks() {
  document.body.classList.add('capture-mode');
  const hudCanvas = document.createElement('canvas');
  hudCanvas.width = 1280;
  hudCanvas.height = 720;
  const hctx = hudCanvas.getContext('2d');

  window.__captureInit = async (presetId) => {
    setStageMode('3d');
    if (!state.retargeter || state.activeCharId !== 'white_clay') {
      await selectCharacter('white_clay', true);
    }
    await selectPreset(presetId);
    state.playing = false;
    state.followCam = true;
    applyMotionFrame(0, true);
    resetCamera();
    renderer.render(scene, camera);
    return {
      id: presetId,
      num_frames: state.activeMotion.num_frames,
      fps: state.activeMotion.fps,
    };
  };

  window.__captureGrabFrame = (frameIdx, mime = 'image/jpeg', quality = 0.92) => {
    const m = state.activeMotion;
    applyMotionFrame(frameIdx, false);
    controls.update();
    renderer.render(scene, camera);

    hctx.drawImage(renderer.domElement, 0, 0, 1280, 720);

    // Top-left academic pill
    const seg = getActiveSegment(m, frameIdx);
    const total = Math.max(1, m.num_frames);
    const isSwitch = m.segments.length > 1;
    hctx.fillStyle = 'rgba(12, 16, 23, 0.74)';
    hctx.beginPath();
    hctx.roundRect(22, 18, 560, 50, 10);
    hctx.fill();
    hctx.fillStyle = '#60a5fa';
    hctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
    hctx.fillText(`MoDAR-1.7B · ${isSwitch ? 'Prompt-Switching' : 'Single-Prompt'} · Studio Clay Mannequin`, 38, 39);
    hctx.fillStyle = '#e2e8f0';
    hctx.font = '13px "Segoe UI", Arial, sans-serif';
    hctx.fillText(`${m.title || ''}   (${(frameIdx / 30).toFixed(1)}s / ${(total / 30).toFixed(1)}s)`, 38, 58);

    // Prompt Switch Flash badge
    const nearSwitch = m.segments.some((s) => s.start_frame > 0 && frameIdx >= s.start_frame && frameIdx < s.start_frame + 24);
    if (nearSwitch) {
      hctx.fillStyle = 'rgba(245, 158, 11, 0.95)';
      hctx.beginPath();
      hctx.roundRect(1028, 22, 228, 36, 18);
      hctx.fill();
      hctx.fillStyle = '#ffffff';
      hctx.font = 'bold 15px "Segoe UI", Arial, sans-serif';
      hctx.fillText('⚡ PROMPT SWITCH', 1058, 46);
    }

    // Bottom prompt subtitle bar + color-coded progress strip
    hctx.fillStyle = 'rgba(10, 14, 21, 0.80)';
    hctx.beginPath();
    hctx.roundRect(22, 616, 1236, 82, 10);
    hctx.fill();
    if (seg) {
      const col = SEG_COLORS[seg.index % SEG_COLORS.length];
      hctx.fillStyle = col;
      hctx.beginPath();
      hctx.roundRect(38, 631, 48, 22, 5);
      hctx.fill();
      hctx.fillStyle = '#ffffff';
      hctx.font = 'bold 12px "Segoe UI", Arial, sans-serif';
      hctx.fillText(`P${seg.index + 1}/${m.segments.length}`, 47, 646);
      hctx.fillStyle = '#f8fafc';
      hctx.font = '600 17px "Segoe UI", Arial, sans-serif';
      drawWrappedText(hctx, seg.prompt, 98, 647, 1138, 22, 2);
    }

    const bx = 38, by = 682, bw = 1204, bh = 8;
    for (const s of m.segments) {
      const x0 = bx + (bw * s.start_frame) / total;
      const x1 = bx + (bw * s.end_frame) / total;
      hctx.fillStyle = SEG_COLORS[s.index % SEG_COLORS.length];
      hctx.globalAlpha = 0.42;
      hctx.fillRect(x0, by, Math.max(1, x1 - x0 - 2), bh);
      hctx.globalAlpha = 1.0;
    }
    const px = bx + (bw * (frameIdx + 1)) / total;
    hctx.fillStyle = '#ffffff';
    hctx.fillRect(bx, by, px - bx, bh);

    return hudCanvas.toDataURL(mime, quality);
  };
}

// --- Bind Events & Boot ---
function bindEvents() {
  el.btnModeVideo.onclick = () => setStageMode('video');
  el.btnMode3D.onclick = () => setStageMode('3d');
  el.btnCheckApi.onclick = () => syncEndpointAndHealth(true);
  el.apiUrlInput.onkeydown = (e) => { if (e.key === 'Enter') syncEndpointAndHealth(true); };

  el.glbFileInput.onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const id = `custom_${Date.now()}`;
    state.customChars.push({
      id,
      label: `Custom: ${file.name.replace(/\.(glb|gltf)$/i, '')}`,
      url,
      style: 'original',
      dot: '#a78bfa',
    });
    await selectCharacter(id, true);
  };

  el.btnPlayPause.onclick = () => {
    state.playing = !state.playing;
    el.btnPlayPause.textContent = state.playing ? '⏸ Pause' : '▶ Play';
    if (state.mode === 'video') {
      if (state.playing) el.offlineVideo.play().catch(() => {});
      else el.offlineVideo.pause();
    }
  };
  el.offlineVideo.onclick = () => el.btnPlayPause.click();
  el.btnLoop.onclick = () => {
    state.loop = !state.loop;
    el.btnLoop.classList.toggle('active', state.loop);
    el.offlineVideo.loop = state.loop;
  };
  el.speedSelect.onchange = () => {
    state.speed = Number(el.speedSelect.value) || 1;
    el.offlineVideo.playbackRate = state.speed;
  };
  el.btnFollowCam.onclick = () => {
    state.followCam = !state.followCam;
    el.btnFollowCam.classList.toggle('active', state.followCam);
  };
  el.btnResetCam.onclick = resetCamera;

  el.timelineBar.onclick = (e) => {
    const m = state.activeMotion;
    if (!m || m.num_frames === 0) return;
    const rect = el.timelineBar.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    state.frameFloat = frac * (m.num_frames - 1);
    if (state.mode === 'video' && Number.isFinite(el.offlineVideo.duration)) {
      el.offlineVideo.currentTime = frac * el.offlineVideo.duration;
    } else {
      applyMotionFrame(Math.floor(state.frameFloat), true);
    }
  };

  el.offlineVideo.ontimeupdate = () => {
    if (state.mode !== 'video' || !state.activeMotion) return;
    const d = el.offlineVideo.duration || 1;
    const fIdx = Math.min(state.activeMotion.num_frames - 1, Math.floor((el.offlineVideo.currentTime / d) * state.activeMotion.num_frames));
    updatePromptHud(fIdx);
  };

  el.tabSingle.onclick = () => {
    state.activeCategory = 'single';
    el.tabSingle.classList.add('active');
    el.tabSwitch.classList.remove('active');
    renderPresetGrid();
  };
  el.tabSwitch.onclick = () => {
    state.activeCategory = 'switch';
    el.tabSwitch.classList.add('active');
    el.tabSingle.classList.remove('active');
    renderPresetGrid();
  };

  el.liveTabSingle.onclick = () => {
    el.liveTabSingle.classList.add('active');
    el.liveTabSwitch.classList.remove('active');
    el.liveSinglePanel.classList.remove('hidden');
    el.liveSwitchPanel.classList.add('hidden');
  };
  el.liveTabSwitch.onclick = () => {
    el.liveTabSwitch.classList.add('active');
    el.liveTabSingle.classList.remove('active');
    el.liveSwitchPanel.classList.remove('hidden');
    el.liveSinglePanel.classList.add('hidden');
  };
  el.autoLengthCheck.onchange = () => {
    el.singleDurInput.disabled = el.autoLengthCheck.checked;
  };
  document.querySelectorAll('.chip').forEach((ch) => {
    ch.onclick = () => { el.singlePromptInput.value = ch.dataset.prompt; };
  });

  el.btnRunSingle.onclick = () => {
    const prompt = el.singlePromptInput.value.trim();
    if (!prompt) return;
    runLiveStream({
      segments: [{ prompt, duration_s: Number(el.singleDurInput.value) || 5.3 }],
      autoLength: el.autoLengthCheck.checked,
      continueMidstream: false,
    });
  };
  el.btnAddSeg.onclick = () => {
    if (state.liveSegmentsDraft.length >= 8) return;
    state.liveSegmentsDraft.push({ prompt: 'a person stops and bows politely.', duration_s: 3.2 });
    renderSwitchSegEditor();
  };
  el.btnResetSegs.onclick = () => {
    state.liveSegmentsDraft = [
      { prompt: 'a person walks forward briskly.', duration_s: 3.7 },
      { prompt: 'a person waves hello with their right hand.', duration_s: 3.2 },
      { prompt: 'a person turns around and does jumping jacks.', duration_s: 3.7 },
    ];
    renderSwitchSegEditor();
  };
  el.btnRunSwitch.onclick = () => {
    const segs = state.liveSegmentsDraft.filter((s) => s.prompt.trim().length > 0);
    if (!segs.length) return;
    runLiveStream({ segments: segs, autoLength: false, continueMidstream: false });
  };
  el.btnMidstreamSwitch.onclick = () => {
    const prompt = el.midstreamInput.value.trim();
    if (!prompt) return;
    el.midstreamInput.value = '';
    runLiveStream({ segments: [{ prompt, duration_s: 3.7 }], autoLength: false, continueMidstream: true });
  };
  el.btnStopStream.onclick = stopLiveStream;
}

async function boot() {
  if (INITIAL_API_OVERRIDE) {
    el.apiUrlInput.value = INITIAL_API_OVERRIDE;
  }
  initThree();
  renderCharButtons();
  renderSwitchSegEditor();
  bindEvents();

  const manResp = await fetch(withVer('./assets/motions/presets_manifest.json'));
  const man = await manResp.json();
  state.presets = man.presets || [];

  if (IS_CAPTURE_MODE) {
    setupCaptureHooks();
    window.__captureReady = true;
    const recUrl = URL_PARAMS.get('rec');
    if (recUrl) {
      (async () => {
        const only = URL_PARAMS.get('only');
        const onlySet = only ? new Set(only.split(',').map((s) => s.trim()).filter(Boolean)) : null;
        const list = onlySet ? state.presets.filter((p) => onlySet.has(p.id)) : state.presets;
        for (const p of list) {
          const meta = await window.__captureInit(p.id);
          await fetch(`${recUrl}/start?id=${encodeURIComponent(p.id)}&fps=${meta.fps}&n=${meta.num_frames}`, { method: 'POST' });
          for (let f = 0; f < meta.num_frames; f++) {
            const dataUrl = window.__captureGrabFrame(f, 'image/jpeg', 0.92);
            const blob = await (await fetch(dataUrl)).blob();
            await fetch(`${recUrl}/frame?id=${encodeURIComponent(p.id)}&f=${f}`, { method: 'POST', body: blob });
          }
          await fetch(`${recUrl}/end?id=${encodeURIComponent(p.id)}`, { method: 'POST' });
        }
        await fetch(`${recUrl}/all_done`, { method: 'POST' });
      })().catch(async (err) => {
        console.error('CAPTURE_ERR', err);
        await fetch(`${recUrl}/error`, { method: 'POST', body: String(err && err.stack || err) }).catch(() => {});
      });
    }
    return;
  }

  const firstSwitch = state.presets.find((p) => p.category === 'switch') || state.presets[0];
  setStageMode('video');
  if (firstSwitch) await selectPreset(firstSwitch.id);
  selectCharacter('white_clay', false).catch(() => {});
  renderPresetGrid();

  await syncEndpointAndHealth(false);
  setInterval(() => syncEndpointAndHealth(false), 12000);
  requestAnimationFrame(tick);
}

boot().catch((e) => console.error('Boot error:', e));
