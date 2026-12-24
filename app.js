import * as THREE from 'three';
import { PLYLoader } from './vendor/three/PLYLoader.js';

const canvas = document.querySelector('#sceneCanvas');
const stage = document.querySelector('#viewerStage');
const toast = document.querySelector('#toast');
const overlay = document.querySelector('#processingOverlay');
const processingTitle = document.querySelector('#processingTitle');
const processingDetail = document.querySelector('#processingDetail');
const processingStages = document.querySelector('#processingStages');
const stageItems = [...processingStages.children];
const uploadProgress = document.querySelector('#uploadProgress');
const sceneScale = document.querySelector('#sceneScale');
const sceneScaleLabel = document.querySelector('#sceneScaleLabel');
const sceneScaleLine = document.querySelector('#sceneScaleLine');

const processingElapsed = document.querySelector('#processingElapsed');
let processingStartedAt = null;
let processingTimer = null;

document.querySelector('#processingCancel')?.addEventListener('click', () => {
  stopProcessingOverlay();
  if (reconstructionRunning) {
    reconstructionRunning = false;
    updateReconstructionButton({ resetStatus: false });
    showToast('Processing overlay dismissed. Active GPU jobs can be reconnected.');
  }
});

function stopProcessingOverlay() {
  overlay.classList.remove('show');
  clearInterval(processingTimer);
  processingTimer = null;
  processingStartedAt = null;
  if (processingElapsed) processingElapsed.textContent = '';
}

function showProcessing(title, detail, stageName = null, uploadFraction = null) {
  if (processingTitle.textContent !== title) processingTitle.textContent = title;
  if (processingDetail.textContent !== detail) processingDetail.textContent = detail;
  processingStages.hidden = stageName === null;
  const current = stageItems.findIndex(item => item.dataset.stage === stageName);
  stageItems.forEach((item, index) => {
    item.classList.toggle('is-complete', index < current);
    if (index === current) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  uploadProgress.hidden = uploadFraction === null;
  if (uploadFraction !== null) uploadProgress.value = uploadFraction;
  if (!overlay.classList.contains('show')) {
    processingStartedAt = Date.now();
    if (processingElapsed) processingElapsed.textContent = 'Elapsed: 0s';
    clearInterval(processingTimer);
    processingTimer = setInterval(() => {
      if (!overlay.classList.contains('show') || !processingStartedAt || !processingElapsed) return;
      const secs = Math.floor((Date.now() - processingStartedAt) / 1000);
      const mins = Math.floor(secs / 60);
      processingElapsed.textContent = mins > 0 ? `Elapsed: ${mins}m ${secs % 60}s` : `Elapsed: ${secs}s`;
    }, 1000);
  }
  overlay.classList.add('show');
}
const mediaInput = document.querySelector('#mediaInput');
const videoInput = document.querySelector('#videoInput');
const resultInput = document.querySelector('#resultInput');
const bandFilter = document.querySelector('#bandFilter');
const pointSize = document.querySelector('#pointSize');
const clipSlider = document.querySelector('#clipSlider');
const geometryMode = document.querySelector('#geometryMode');
const dropzone = document.querySelector('#dropzone');
const files = [];
const MAX_FILE_BYTES = 150 * 1024 * 1024;
const MAX_POINTS = 500_000;
let colorMode = 'reliability';
let displayMode = 'points';
let pointObject = null;
let meshObject = null;
let currentCloud = null;
let drag = null;
let focusPointLocal = null;
let sceneFlipped = false;
const initialCloudRotation = new THREE.Euler(0, 0, 0);
let toastTimer;
let reconstructionRunning = false;
let previousResultVersion = null;
let latestResultVersion = null;
let calibratingScale = false;
let calibrationPoints = [];
let measuringDistance = false;
let measurementPoints = [];

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
camera.position.set(0, 0.15, 6.3);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x000000, 0);
const cloud = new THREE.Group();
scene.add(cloud);
const inspectionGroup = new THREE.Group();
cloud.add(inspectionGroup);
scene.add(new THREE.HemisphereLight(0xffffff, 0x405448, 1.65));
const surfaceLight = new THREE.DirectionalLight(0xffffff, 1.8);
surfaceLight.position.set(3, 5, 6);
scene.add(surfaceLight);

function resize() {
  const width = Math.max(stage.clientWidth, 1);
  const height = Math.max(stage.clientHeight, 1);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  updateScaleBar();
}

window.addEventListener('resize', resize);
new ResizeObserver(resize).observe(stage);
function animate() { requestAnimationFrame(animate); renderer.render(scene, camera); }
animate();

const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const titleTag = document.querySelector('#sceneTitle .demo-tag');

function reliabilityColor(value) {
  const v = clamp(value);
  const stops = [[0.88, 0.31, 0.25], [0.94, 0.69, 0.31], [0.36, 0.73, 0.48]];
  const p = v < 0.5 ? v * 2 : (v - 0.5) * 2;
  const left = v < 0.5 ? stops[0] : stops[1];
  const right = v < 0.5 ? stops[1] : stops[2];
  return new THREE.Color(
    left[0] + (right[0] - left[0]) * p,
    left[1] + (right[1] - left[1]) * p,
    left[2] + (right[2] - left[2]) * p,
  );
}

function disposeCloud() {
  if (pointObject) {
    cloud.remove(pointObject);
    pointObject.geometry.dispose();
    pointObject.material.dispose();
    pointObject = null;
  }
  if (meshObject) {
    cloud.remove(meshObject);
    meshObject.geometry.dispose();
    meshObject.material.dispose();
    meshObject = null;
  }
}

function basePointSize(radius) {
  return clamp(radius * 0.012, 0.018, 0.045);
}

pointSize.addEventListener('input', () => {
  if (!pointObject) return;
  const radius = Math.max(pointObject.geometry.boundingSphere?.radius || 1, 0.1);
  pointObject.material.size = basePointSize(radius) * Number(pointSize.value);
});

function drawCloud() {
  if (!currentCloud) return;
  disposeCloud();
  const { positions, scores } = currentCloud;
  const colors = new Float32Array((positions.length / 3) * 3);
  if (colorMode === 'reliability' && scores) {
    for (let i = 0; i < scores.length; i++) {
      const color = reliabilityColor(scores[i]);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
  } else if (colorMode === 'photo' && currentCloud.rgb) {
    colors.set(currentCloud.rgb);
  } else {
    const isLightBg = stage.dataset.bg === 'light';
    const r = isLightBg ? 0.16 : 0.66;
    const g = isLightBg ? 0.28 : 0.77;
    const b = isLightBg ? 0.23 : 0.7;
    for (let i = 0; i < positions.length / 3; i++) {
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const radius = Math.max(geometry.boundingSphere?.radius || 1, 0.1);
  const material = new THREE.PointsMaterial({
    size: basePointSize(radius) * Number(pointSize.value),
    vertexColors: true,
    transparent: true,
    opacity: 0.96,
    sizeAttenuation: true,
  });
  pointObject = new THREE.Points(geometry, material);
  cloud.add(pointObject);
  if (currentCloud.meshGeometry) {
    const surfaceGeometry = currentCloud.meshGeometry.clone();
    const vertexCount = surfaceGeometry.getAttribute('position').count;
    const surfaceColors = new Float32Array(vertexCount * 3);
    if (colorMode === 'reliability' && currentCloud.meshScores) {
      for (let i = 0; i < currentCloud.meshScores.length; i++) {
        const color = reliabilityColor(currentCloud.meshScores[i]);
        surfaceColors.set([color.r, color.g, color.b], i * 3);
      }
    } else if (colorMode === 'photo' && currentCloud.meshRgb) {
      surfaceColors.set(currentCloud.meshRgb);
    } else {
      for (let i = 0; i < vertexCount; i++) surfaceColors.set([0.66, 0.77, 0.7], i * 3);
    }
    surfaceGeometry.setAttribute('color', new THREE.BufferAttribute(surfaceColors, 3));
    if (!surfaceGeometry.getAttribute('normal')) surfaceGeometry.computeVertexNormals();
    meshObject = new THREE.Mesh(surfaceGeometry, new THREE.MeshStandardMaterial({
      vertexColors: true, side: THREE.DoubleSide, roughness: 0.92, metalness: 0,
    }));
    cloud.add(meshObject);
  }
  applyBandFilter();
}

// Frame the rotated points against both edges of the perspective frustum.
function fitScene() {
  if (!currentCloud) return;
  resize();
  const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const halfWidth = halfHeight * camera.aspect;
  const arrays = [currentCloud.positions];
  if (currentCloud.meshGeometry) arrays.push(currentCloud.meshGeometry.getAttribute('position').array);
  const v = new THREE.Vector3();
  let distance = 0.5;
  for (const xyz of arrays) {
    for (let i = 0; i < xyz.length; i += 3) {
      v.fromArray(xyz, i).applyQuaternion(cloud.quaternion).add(cloud.position);
      const clearance = Math.max(Math.abs(v.x) / halfWidth, Math.abs(v.y) / halfHeight);
      distance = Math.max(distance, v.z + 1.1 * clearance + 0.1);
    }
  }
  camera.position.set(0, 0, distance);
  camera.lookAt(0, 0, 0);
  camera.near = 0.01;
  camera.far = Math.max(100, distance + 10);
  camera.updateProjectionMatrix();
  updateScaleBar();
}

function updateScaleBar() {
  if (!sceneScale || !currentCloud || !canvas.clientHeight) {
    if (sceneScale) sceneScale.hidden = true;
    return;
  }
  cloud.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const origin = new THREE.Vector3().applyMatrix4(cloud.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
  const depth = Math.max(0.05, -origin.z);
  const pixelsPerFileUnit = (currentCloud.scale * canvas.clientHeight)
    / (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  if (!Number.isFinite(pixelsPerFileUnit) || pixelsPerFileUnit <= 0) {
    sceneScale.hidden = true;
    return;
  }
  const desired = 120 / pixelsPerFileUnit;
  const power = 10 ** Math.floor(Math.log10(desired));
  const candidates = [1, 2, 5, 10].map(value => value * power);
  const value = candidates.reduce((best, candidate) =>
    Math.abs(candidate * pixelsPerFileUnit - 120) < Math.abs(best * pixelsPerFileUnit - 120) ? candidate : best);
  const width = clamp(value * pixelsPerFileUnit, 64, 180);
  sceneScaleLine.style.width = `${width}px`;
  const label = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1).replace(/\.0$/, '')
    : value >= 1 ? value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
    : value.toPrecision(2).replace(/0+$/, '').replace(/\.$/, '');
  const units = currentCloud.scaleCalibration ? currentCloud.unit : 'units';
  sceneScaleLabel.textContent = `${label} ${units}`;
  document.querySelector('#sceneScaleNote').textContent = currentCloud.scaleCalibration
    ? `Calibrated from ${currentCloud.scaleCalibration.length} ${currentCloud.scaleCalibration.unit} reference`
    : 'Uncalibrated file coordinates';
  sceneScale.hidden = false;
}

function reliabilityBand(score) {
  return score < 1 / 3 ? 0 : score < 2 / 3 ? 1 : 2;
}

function applyBandFilter() {
  if (!pointObject) return;
  const { positions, scores } = currentCloud;
  const maxRadius = clipSlider ? Number(clipSlider.value) * 2.4 : 2.4;
  const useClip = clipSlider && Number(clipSlider.value) < 0.99;
  const useBand = Boolean(scores && bandFilter.value !== 'all');
  let visibleCount = positions.length / 3;
  if (useBand || useClip) {
    const indices = [];
    const selectedBand = Number(bandFilter.value);
    for (let i = 0; i < positions.length / 3; i++) {
      if (useBand && reliabilityBand(scores[i]) !== selectedBand) continue;
      if (useClip) {
        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
        if (Math.hypot(x, y, z) > maxRadius) continue;
      }
      indices.push(i);
    }
    pointObject.geometry.setIndex(indices);
    visibleCount = indices.length;
  } else {
    pointObject.geometry.setIndex(null);
  }
  pointObject.visible = displayMode === 'points' && visibleCount > 0;
  if (meshObject) meshObject.visible = displayMode === 'surface';
  document.querySelector('#mappedPoints').textContent = visibleCount.toLocaleString();
}

bandFilter.addEventListener('change', applyBandFilter);
clipSlider?.addEventListener('input', applyBandFilter);

function updateReliabilitySummary(scores, count) {
  const labels = ['lowerReliability', 'midReliability', 'higherReliability'];
  const fills = ['lowerFill', 'midFill', 'higherFill'];
  const values = [0, 0, 0];
  if (scores) {
    for (const score of scores) values[reliabilityBand(score)]++;
  }
  labels.forEach((id, index) => {
    const value = document.querySelector('#' + id);
    const fill = document.querySelector('#' + fills[index]);
    value.textContent = scores
      ? values[index].toLocaleString() + ' · ' + (count ? Math.round(values[index] / count * 100) : 0) + '%'
      : '—';
    fill.style.width = scores && count ? (values[index] / count * 100) + '%' : '0%';
  });
  document.querySelector('#qualityNote').textContent = scores
    ? 'Relative bands across ' + count.toLocaleString() + ' points in the loaded cloud. These are ranks from this file, not calibrated probabilities.'
    : 'Import a result with per-point confidence or error values to see its distribution.';
}
function updateResultUI(name, count, unit, scoreKind, errorMessage = '') {
  bandFilter.value = 'all';
  bandFilter.disabled = !currentCloud?.scores;
  applyBandFilter();
  document.querySelector('#emptyView').classList.toggle('hidden', Boolean(currentCloud));
  document.querySelector('#sceneTitle').firstChild.textContent = `${name} `;
  const noReliability = !scoreKind || Boolean(errorMessage);
  titleTag.textContent = noReliability ? 'NO SCORE' : 'IMPORTED';
  titleTag.classList.toggle('warning-tag', noReliability);
  document.querySelector('#resultFileText').textContent = `${count.toLocaleString()} points · ${unit} · ${name}`;
  document.querySelector('#resultFile').classList.add('loaded');
  document.querySelector('#clearResult').disabled = false;
  document.querySelector('#downloadReport').disabled = false;
  document.querySelector('#downloadCloud').disabled = false;
  document.querySelector('#stageNote').querySelector('span:last-child').textContent = errorMessage
    ? errorMessage
    : scoreKind === 'relative error'
      ? 'Colors rank the imported error values; they are not probabilities.'
      : scoreKind === 'confidence score'
        ? 'Colors show the confidence scores carried in this file; not calibrated probabilities.'
        : 'This file has no point reliability scores.';
}

function normalizePointData(inputPositions, inputScores, scoreKind, unit, name, rgb = null) {
  if (!inputPositions || inputPositions.length < 3 || inputPositions.length % 3 !== 0) {
    throw new Error('The file does not contain valid XYZ point coordinates.');
  }
  calibratingScale = false;
  calibrationPoints = [];
  const calibrationButton = document.querySelector('#calibrateScale');
  calibrationButton?.classList.remove('selected');
  calibrationButton?.setAttribute('aria-pressed', 'false');
  const sourceCount = inputPositions.length / 3;
  currentCloud?.meshGeometry?.dispose();
  displayMode = 'points';
  geometryMode.value = 'points';
  const stride = Math.max(1, Math.ceil(sourceCount / MAX_POINTS));
  const keptPositions = [];
  const keptRGB = rgb ? [] : null;
  const keptScores = inputScores ? [] : null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < sourceCount; i += stride) {
    const x = Number(inputPositions[i * 3]);
    const y = Number(inputPositions[i * 3 + 1]);
    const z = Number(inputPositions[i * 3 + 2]);
    if (![x, y, z].every(Number.isFinite)) continue;
    keptPositions.push(x, y, z);
    if (rgb) keptRGB.push(rgb.getX(i), rgb.getY(i), rgb.getZ(i));
    if (keptScores) keptScores.push(inputScores[i]);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  if (keptPositions.length < 3) throw new Error('No finite XYZ points were found in this file.');
  const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2, centerZ = (minZ + maxZ) / 2;
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);
  const scale = 3.8 / span;
  const positions = new Float32Array(keptPositions.length);
  for (let i = 0; i < keptPositions.length; i += 3) {
    positions[i] = (keptPositions[i] - centerX) * scale;
    positions[i + 1] = (keptPositions[i + 1] - centerY) * scale;
    positions[i + 2] = (keptPositions[i + 2] - centerZ) * scale;
  }
  currentCloud = { positions, rgb: keptRGB ? new Float32Array(keptRGB) : null, scores: keptScores ? new Float32Array(keptScores) : null, name, unit, baseUnit: unit, scoreKind, center: [centerX, centerY, centerZ], scale, baseScale: scale, scaleCalibration: null, inspection: { measurements: [], notes: '', snapshots: [] } };
  // The benchmarked Meadow export has its up direction close to negative Y.
  const savedMeadow = name === 'truvue_dense_confidence' && sourceCount === 58_280 && rgb && inputScores;
  camera.up.set(0, 1, 0);
  focusPointLocal = null;
  sceneFlipped = false;
  cloud.position.set(0, 0, 0);
  stage.dataset.focused = 'false';
  document.querySelector('#viewHint').textContent = 'Left-click to focus · right-drag to orbit · scroll to zoom';
  // New engine output is written Y-up. The saved Meadow benchmark predates
  // that conversion and needs a one-time half-turn to preserve its upright view.
  initialCloudRotation.set(0, 0, savedMeadow ? Math.PI : 0);
  cloud.rotation.copy(initialCloudRotation);
  colorMode = inputScores ? "reliability" : rgb ? "photo" : "neutral";
  syncModes();
  drawCloud();
  fitScene();
  updateResultUI(name, positions.length / 3, unit, scoreKind);
  updateReliabilitySummary(currentCloud.scores, positions.length / 3);
}

function percentile(values, q = 0.95) {
  const finite = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!finite.length) return 0;
  return finite[Math.min(finite.length - 1, Math.floor((finite.length - 1) * q))];
}

function normalizeScores(values, kind) {
  if (!values || !values.length) return { scores: null, kind: '' };
  const finite = values.map(Number);
  if (!finite.every(Number.isFinite)) throw new Error('Reliability values must all be finite numbers.');
  if (kind === 'confidence score') {
    const max = finite.reduce((value, current) => Math.max(value, current), -Infinity);
    const divisor = max > 1 && max <= 100 ? 100 : 1;
    return { scores: finite.map(value => clamp(value / divisor)), kind };
  }
  if (finite.some(value => value < 0)) throw new Error('Error values and error bounds must be zero or greater.');
  const upper = percentile(finite, 0.95);
  const scale = upper > 0 ? upper : finite.reduce((value, current) => Math.max(value, Math.abs(current)), 1);
  return { scores: finite.map(value => 1 - clamp(value / scale)), kind: 'relative error' };
}

function fromTruvueJson(data, name) {
  let positions;
  let rawScores = null;
  let scoreKind = '';
  let unit = typeof data.unit === 'string' ? data.unit : 'unit';
  if (Array.isArray(data.xyz)) {
    positions = data.xyz;
    if (Array.isArray(data.confidence)) { rawScores = data.confidence; scoreKind = 'confidence score'; }
    else if (Array.isArray(data.reliability)) { rawScores = data.reliability; scoreKind = 'confidence score'; }
    else if (Array.isArray(data.upper)) { rawScores = data.upper; scoreKind = 'error bound'; }
    else if (Array.isArray(data.err)) { rawScores = data.err; scoreKind = 'error'; }
  } else if (Array.isArray(data.points)) {
    positions = [];
    const scores = [];
    let scoreKey = '';
    let tupleScores = false;
    for (const point of data.points) {
      if (Array.isArray(point)) {
        positions.push(point[0], point[1], point[2]);
        if (point.length > 3) { scores.push(point[3]); tupleScores = true; }
      } else if (point && typeof point === 'object') {
        positions.push(point.x, point.y, point.z);
        const key = ['confidence', 'reliability', 'upper', 'error', 'err'].find(candidate => Number.isFinite(Number(point[candidate])));
        if (key) {
          if (scoreKey && key !== scoreKey) throw new Error('Point objects use mixed reliability fields.');
          scoreKey = key;
          scores.push(point[key]);
        }
      } else throw new Error('Each point must be an XYZ array or an object with x, y, z.');
    }
    if (scores.length && scores.length !== data.points.length) throw new Error('Reliability values must be present for every point.');
    if (scores.length) {
      rawScores = scores;
      scoreKind = tupleScores || ['confidence', 'reliability'].includes(scoreKey) ? 'confidence score' : scoreKey.includes('err') || scoreKey === 'error' ? 'error' : 'error bound';
    } else if (data.points.length && data.points.every(point => Array.isArray(point) && point.length > 3)) {
      rawScores = data.points.map(point => point[3]);
      scoreKind = 'confidence score';
    }
  } else throw new Error('Expected a Truvue JSON file with xyz coordinates or a points array.');
  if (rawScores && rawScores.length !== positions.length / 3) throw new Error('Coordinate and reliability counts do not match.');
  const normalized = normalizeScores(rawScores, scoreKind);
  normalizePointData(positions, normalized.scores, normalized.kind, unit, name);
}

function calibrationKey(file) {
  if (!file || !currentCloud) return '';
  return `truvue-scale-calibration:${file.name}:${file.size}:${currentCloud.positions.length}:${currentCloud.sourceIdentity || ''}`;
}

async function fingerprintFile(file) {
  const head = new Uint8Array(await file.slice(0, 32768).arrayBuffer());
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 32768)).arrayBuffer());
  let hash = 2166136261;
  for (const bytes of [head, tail]) for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return (hash >>> 0).toString(16);
}

function restoreScaleCalibration(file) {
  const key = calibrationKey(file);
  if (!key) return;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (!(saved?.length > 0) || !(saved?.normalizedDistance > 0) || !saved.unit) return;
    currentCloud.scale = saved.length / saved.normalizedDistance;
    currentCloud.unit = saved.unit;
    currentCloud.scaleCalibration = saved;
    syncModes();
    updateResultUI(currentCloud.name, currentCloud.positions.length / 3, currentCloud.unit, currentCloud.scoreKind);
    updateScaleBar();
  } catch { /* Ignore stale or unavailable browser storage. */ }
}

function readPlyScalar(buffer, candidates) {
  const bytes = new Uint8Array(buffer);
  const marker = new TextEncoder().encode('end_header');
  let markerStart = -1;
  outer: for (let i = 0; i <= Math.min(bytes.length - marker.length, 65536); i++) {
    for (let j = 0; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    markerStart = i;
    break;
  }
  if (markerStart < 0) return null;
  let bodyStart = markerStart + marker.length;
  if (bytes[bodyStart] === 13) bodyStart++;
  if (bytes[bodyStart] === 10) bodyStart++;

  const header = new TextDecoder().decode(bytes.subarray(0, bodyStart));
  const formatLine = header.split(/\r?\n/).find(line => line.startsWith('format ')) || '';
  const format = formatLine.split(/\s+/)[1];
  const vertexLine = header.split(/\r?\n/).find(line => line.startsWith('element vertex '));
  if (!vertexLine) return null;
  const vertexCount = Number(vertexLine.split(/\s+/)[2]);
  const properties = [];
  let inVertex = false;
  for (const line of header.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'element') inVertex = parts[1] === 'vertex';
    if (!inVertex || parts[0] !== 'property') continue;
    if (parts[1] === 'list') properties.push({ list: true, countType: parts[2], type: parts[3], name: parts[4] });
    else properties.push({ list: false, type: parts[1], name: parts[2] });
  }
  const scoreProperty = properties.find(property => !property.list && candidates.includes(property.name.toLowerCase()));
  if (!scoreProperty || !Number.isSafeInteger(vertexCount)) return null;

  if (format === 'ascii') {
    const body = new TextDecoder().decode(bytes.subarray(bodyStart));
    const rows = body.split(/\r?\n/).filter(line => line.trim()).slice(0, vertexCount);
    const values = [];
    for (const row of rows) {
      const tokens = row.trim().split(/\s+/);
      let cursor = 0;
      let score;
      for (const property of properties) {
        if (property.list) {
          const count = Number(tokens[cursor++]);
          if (!Number.isFinite(count) || count < 0) return null;
          cursor += count;
        } else {
          const value = Number(tokens[cursor++]);
          if (property === scoreProperty) score = value;
        }
      }
      if (!Number.isFinite(score)) return null;
      values.push(score);
    }
    return values.length === vertexCount ? { values, field: scoreProperty.name.toLowerCase() } : null;
  }

  const typeInfo = {
    char: ['getInt8', 1], int8: ['getInt8', 1], uchar: ['getUint8', 1], uint8: ['getUint8', 1],
    short: ['getInt16', 2], int16: ['getInt16', 2], ushort: ['getUint16', 2], uint16: ['getUint16', 2],
    int: ['getInt32', 4], int32: ['getInt32', 4], uint: ['getUint32', 4], uint32: ['getUint32', 4],
    float: ['getFloat32', 4], float32: ['getFloat32', 4], double: ['getFloat64', 8], float64: ['getFloat64', 8],
  };
  if (!['binary_little_endian', 'binary_big_endian'].includes(format)) return null;
  const littleEndian = format === 'binary_little_endian';
  const view = new DataView(buffer);
  let offset = bodyStart;
  const values = [];
  const read = type => {
    const info = typeInfo[type];
    if (!info || offset + info[1] > buffer.byteLength) throw new Error('Unsupported or incomplete PLY property type.');
    const value = view[info[0]](offset, info[1] > 1 ? littleEndian : undefined);
    offset += info[1];
    return value;
  };
  try {
    for (let row = 0; row < vertexCount; row++) {
      let score;
      for (const property of properties) {
        if (property.list) {
          const count = read(property.countType);
          if (!Number.isSafeInteger(count) || count < 0) return null;
          for (let i = 0; i < count; i++) read(property.type);
        } else {
          const value = read(property.type);
          if (property === scoreProperty) score = value;
        }
      }
      if (!Number.isFinite(score)) return null;
      values.push(score);
    }
  } catch (error) {
    console.warn('Could not read PLY reliability values:', error);
    return null;
  }
  return { values, field: scoreProperty.name.toLowerCase() };
}

function findPlyScore(geometry, buffer) {
  const attributes = geometry.attributes;
  const direct = ['confidence', 'reliability', 'score'].find(key => attributes[key]);
  if (direct) return { values: Array.from(attributes[direct].array), kind: 'confidence score' };
  const error = ['upper', 'error', 'err', 'uncertainty'].find(key => attributes[key]);
  if (error) return { values: Array.from(attributes[error].array), kind: error === 'upper' ? 'error bound' : 'error' };

  const candidates = ['confidence', 'reliability', 'score', 'upper', 'error', 'err', 'uncertainty'];
  const parsed = readPlyScalar(buffer, candidates);
  if (!parsed) return { values: null, kind: '' };
  const { values, field } = parsed;
  const kind = ['confidence', 'reliability', 'score'].includes(field)
    ? 'confidence score'
    : field === 'upper' ? 'error bound' : 'error';
  return { values, kind };
}
async function loadResult(file) {
  const extension = file.name.split('.').pop().toLowerCase();
  showProcessing('Loading point cloud', 'Validating coordinates and reliability data…',
    reconstructionRunning ? 'result' : null);
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error('The 3D result is over the 150 MB file limit.');
    if (extension === 'json') {
      const data = JSON.parse(await file.text());
      fromTruvueJson(data, file.name.replace(/\.json$/i, ''));
    } else if (extension === 'ply') {
      const buffer = await file.arrayBuffer();
      const geometry = new PLYLoader().parse(buffer);
      const position = geometry.getAttribute('position');
      if (!position) throw new Error('The PLY file has no vertex coordinates.');
      const includesSurface = Boolean(geometry.index?.count);
      const scalar = findPlyScore(geometry, buffer);
      const normalized = normalizeScores(scalar.values, scalar.kind);
      normalizePointData(position.array, normalized.scores, normalized.kind, 'file units', file.name.replace(/\.ply$/i, ''), geometry.getAttribute('color'));
      geometry.dispose();
      if (includesSurface) {
        await attachSurfaceMesh(file);
        displayMode = 'surface';
        geometryMode.value = 'surface';
        syncModes();
        applyBandFilter();
      }
    } else throw new Error('Choose a .json Truvue result or .ply point cloud.');
    currentCloud.sourceFile = file;
    currentCloud.sourceIdentity = await fingerprintFile(file);
    restoreScaleCalibration(file);
    if (calibratingScale) stopScaleCalibration();
    resetMeasurementSelection();
    renderInspection();
    navigateTo('review');
    requestAnimationFrame(() => { resize(); fitScene(); });
    if (!reconstructionRunning) showToast('Point cloud loaded from the selected file.');
    return true;
  } catch (error) {
    console.error(error);
    const message = error instanceof SyntaxError
      ? 'The JSON file could not be parsed.'
      : error.message || 'Could not load that point cloud.';
    if (reconstructionRunning) throw new Error(message, { cause: error });
    showToast(message, { error: true, title: 'Could not open result' });
    return false;
  } finally {
    stopProcessingOverlay();
    resultInput.value = '';
  }
}

async function attachSurfaceMesh(file) {
  if (!currentCloud) throw new Error('Load the original point cloud before the surface mesh.');
  if (file.size > MAX_FILE_BYTES) throw new Error('The generated surface mesh is over the 150 MB viewer limit.');
  const buffer = await file.arrayBuffer();
  const geometry = new PLYLoader().parse(buffer);
  const position = geometry.getAttribute('position');
  if (!position || !geometry.index?.count) {
    geometry.dispose();
    throw new Error('The generated PLY has no triangle faces to display as a surface.');
  }
  const [centerX, centerY, centerZ] = currentCloud.center;
  for (let i = 0; i < position.count; i++) {
    position.setXYZ(i,
      (position.getX(i) - centerX) * currentCloud.scale,
      (position.getY(i) - centerY) * currentCloud.scale,
      (position.getZ(i) - centerZ) * currentCloud.scale);
  }
  position.needsUpdate = true;
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const scalar = findPlyScore(geometry, buffer);
  const normalized = normalizeScores(scalar.values, scalar.kind);
  currentCloud.meshGeometry?.dispose();
  currentCloud.meshGeometry = geometry;
  currentCloud.meshScores = normalized.scores;
  currentCloud.meshRgb = geometry.getAttribute('color')?.array ?? null;
  currentCloud.meshFile = file;
  geometryMode.value = 'points';
  displayMode = 'points';
  syncModes();
  drawCloud();
  document.querySelector('#downloadMesh').disabled = false;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function formatSize(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

let photoViewMode = 'list';
let previewPhotoIndex = -1;
const photoPreviewDialog = document.querySelector('#photoPreviewDialog');
const cameraInput = document.querySelector('#cameraInput');

function openPhotoPreview(index) {
  if (index < 0 || index >= files.length) return;
  previewPhotoIndex = index;
  const item = files[index];
  document.querySelector('#photoPreviewTitle').textContent = item.name;
  document.querySelector('#photoPreviewImg').src = item.url;
  document.querySelector('#photoPreviewImg').alt = item.name;
  const kind = item.captureSource === 'video' && Number.isFinite(item.frameTimeSeconds)
    ? `Video frame · ${item.frameTimeSeconds.toFixed(1)}s`
    : 'Photo';
  document.querySelector('#photoPreviewMeta').textContent = `${index + 1} of ${files.length} · ${formatSize(item.size)} · ${kind}`;
  document.querySelector('#photoPreviewPrev').disabled = files.length <= 1;
  document.querySelector('#photoPreviewNext').disabled = files.length <= 1;
  if (!photoPreviewDialog.open) photoPreviewDialog.showModal();
}
document.querySelector('#photoPreviewClose')?.addEventListener('click', () => photoPreviewDialog.close());
document.querySelector('#photoPreviewPrev')?.addEventListener('click', () => openPhotoPreview((previewPhotoIndex - 1 + files.length) % files.length));
document.querySelector('#photoPreviewNext')?.addEventListener('click', () => openPhotoPreview((previewPhotoIndex + 1) % files.length));
document.querySelector('#photoPreviewRemove')?.addEventListener('click', () => {
  if (previewPhotoIndex < 0 || previewPhotoIndex >= files.length) return;
  const [removed] = files.splice(previewPhotoIndex, 1);
  URL.revokeObjectURL(removed.url);
  updateCaptureList();
  if (!files.length) photoPreviewDialog.close();
  else openPhotoPreview(Math.min(previewPhotoIndex, files.length - 1));
});
document.querySelector('#takePhoto')?.addEventListener('click', () => cameraInput?.click());
cameraInput?.addEventListener('change', event => { addCaptures(event.target.files); event.target.value = ''; });
document.querySelector('#viewListBtn')?.addEventListener('click', () => {
  photoViewMode = 'list';
  document.querySelector('#viewListBtn').classList.add('selected');
  document.querySelector('#viewListBtn').setAttribute('aria-pressed', 'true');
  document.querySelector('#viewGridBtn').classList.remove('selected');
  document.querySelector('#viewGridBtn').setAttribute('aria-pressed', 'false');
  updateCaptureList();
});
document.querySelector('#viewGridBtn')?.addEventListener('click', () => {
  photoViewMode = 'grid';
  document.querySelector('#viewGridBtn').classList.add('selected');
  document.querySelector('#viewGridBtn').setAttribute('aria-pressed', 'true');
  document.querySelector('#viewListBtn').classList.remove('selected');
  document.querySelector('#viewListBtn').setAttribute('aria-pressed', 'false');
  updateCaptureList();
});

function updateReadinessBar() {
  const photosReady = files.length >= 3;
  const engineReady = !engineInputIssue();
  document.querySelector('#readyPhotos')?.classList.toggle('is-done', photosReady);
  document.querySelector('#readyEngine')?.classList.toggle('is-done', engineReady);
  document.querySelector('#readyRun')?.classList.toggle('is-done', photosReady && engineReady && !reconstructionRunning);
}

function updateCaptureList() {
  const list = document.querySelector('#fileList');
  const count = files.length;
  const totalBytes = files.reduce((sum, item) => sum + item.size, 0);
  document.querySelector('#fileCount').textContent = count;
  const fill = document.querySelector('#capacityFill');
  if (fill) fill.style.width = `${Math.min(100, Math.round(count / MAX_PHOTOS * 100))}%`;
  const navCount = document.querySelector('#sceneNavCount');
  if (navCount) {
    navCount.textContent = String(count);
    navCount.hidden = count === 0;
  }
  document.querySelector('#clearFiles').disabled = count === 0;
  document.querySelector('#captureStatus').textContent = count
    ? `${count} / ${MAX_PHOTOS} photos · ${formatSize(totalBytes)} / 2 GB staged locally.`
    : 'No captures selected.';
  updateReconstructionButton();
  updateReadinessBar();
  if (!count) {
    list.className = 'file-list empty-files';
    list.innerHTML = '<span class="empty-icon" aria-hidden="true">▧</span><span>Your selected scene photos will appear here.</span>';
    return;
  }
  list.className = 'file-list' + (photoViewMode === 'grid' ? ' is-grid' : '');
  list.innerHTML = files.map((file, index) => {
    const kind = file.captureSource === 'video' && Number.isFinite(file.frameTimeSeconds)
      ? `Video · ${file.frameTimeSeconds.toFixed(1)}s`
      : 'Photo';
    const thumb = file.type.startsWith('image/') || /\.(jpe?g|png|webp|tiff?)$/i.test(file.name)
      ? `<img src="${file.url}" alt="" />`
      : '▧';
    return `<div class="file-row"><button type="button" class="file-thumb" data-preview="${index}" aria-label="Preview ${escapeHtml(file.name)}">${thumb}</button><span class="file-meta"><b>${escapeHtml(file.name)}</b><small>${formatSize(file.size)} · ${kind}</small></span><button type="button" class="file-remove" aria-label="Remove ${escapeHtml(file.name)}" data-remove="${index}">×</button></div>`;
  }).join('');
  list.querySelectorAll('[data-preview]').forEach(button => button.addEventListener('click', () => openPhotoPreview(Number(button.dataset.preview))));
  list.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => {
    const [removed] = files.splice(Number(button.dataset.remove), 1);
    URL.revokeObjectURL(removed.url);
    updateCaptureList();
  }));
}

let toastIsError = false;
function scheduleToastHide() {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), toastIsError ? 8000 : 3600);
}
function showToast(message, { error = false, title = 'Error' } = {}) {
  toastIsError = error;
  const heading = toast.querySelector('#toastTitle');
  heading.textContent = title;
  heading.hidden = !error;
  const body = toast.querySelector('#toastMessage');
  body.textContent = message;
  body.hidden = !message;
  toast.classList.toggle('toast-error', error);
  toast.classList.add('show');
  scheduleToastHide();
}
document.querySelector('#toastClose')?.addEventListener('click', () => {
  clearTimeout(toastTimer);
  toast.classList.remove('show');
});
toast.addEventListener('pointerenter', () => clearTimeout(toastTimer));
toast.addEventListener('pointerleave', () => {
  if (toast.classList.contains('show')) scheduleToastHide();
});

const captureExtensions = new Set(['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff']);
function isCapture(file) {
  const extension = file.name.split('.').pop().toLowerCase();
  return file.name.includes('.') && captureExtensions.has(extension);
}

function addCaptures(fileList) {
  const selected = [...fileList];
  mediaInput.value = '';
  if (!selected.length) return;
  const unsupported = selected.find(file => !isCapture(file));
  if (unsupported) {
    showToast(`${unsupported.name} is unsupported. Choose JPG, PNG, WEBP or TIFF photos.`, { error: true, title: 'Unsupported photo' });
    return;
  }
  const empty = selected.find(file => file.size === 0);
  if (empty) { showToast(`${empty.name} is empty. Choose another photo.`, { error: true, title: 'Empty photo' }); return; }
  const accepted = selected;
  const tooLarge = accepted.find(file => file.size > MAX_FILE_BYTES);
  if (tooLarge) { showToast(`${tooLarge.name} is over the 150 MB per-file limit.`, { error: true, title: 'Photo too large' }); return; }
  const existingNames = new Set(files.map(file => `${file.name}:${file.size}`));
  const unique = accepted.filter(file => !existingNames.has(`${file.name}:${file.size}`));
  if (!unique.length) { showToast(accepted.length ? 'Those photo files are already in this set.' : 'Choose JPG, PNG, WEBP or TIFF photo files.'); return; }
  unique.forEach(file => {
    const url = URL.createObjectURL(file);
    const entry = { file, name: file.name, type: file.type, size: file.size, url };
    files.push(entry);
    const img = new Image();
    img.onload = () => {
      entry.width = img.naturalWidth;
      entry.height = img.naturalHeight;
      if (Math.min(img.naturalWidth, img.naturalHeight) < 640) {
        showToast(`${file.name} is low resolution (${img.naturalWidth}×${img.naturalHeight}). Sharper photos give better 3D detail.`, { title: 'Low resolution photo' });
      }
    };
    img.src = url;
  });
  updateCaptureList();
  recordActivity(`Added ${unique.length} photo${unique.length === 1 ? '' : 's'} to capture set`);
  showToast(`${unique.length} capture${unique.length === 1 ? '' : 's'} staged locally. No reconstruction has run.`);
}

const MAX_PHOTOS = 60;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
let frameCandidates = [];
const frameReviewDialog = document.querySelector('#frameReviewDialog');

function waitForVideo(video, eventName) {
  return new Promise((resolve, reject) => {
    const onEvent = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('This video could not be opened by your browser. Try MP4, MOV, or WEBM.')); };
    const cleanup = () => { video.removeEventListener(eventName, onEvent); video.removeEventListener('error', onError); };
    video.addEventListener(eventName, onEvent, { once: true });
    video.addEventListener('error', onError, { once: true });
  });
}

function frameSharpness(canvas) {
  const small = document.createElement('canvas');
  small.width = 96;
  small.height = 64;
  const context = small.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, small.width, small.height);
  const rgba = context.getImageData(0, 0, small.width, small.height).data;
  const gray = new Float32Array(small.width * small.height);
  for (let i = 0; i < gray.length; i++) gray[i] = rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114;
  let sum = 0, sumSquares = 0, count = 0;
  for (let y = 1; y < small.height - 1; y++) for (let x = 1; x < small.width - 1; x++) {
    const i = y * small.width + x;
    const laplacian = gray[i - small.width] + gray[i - 1] - 4 * gray[i] + gray[i + 1] + gray[i + small.width];
    sum += laplacian;
    sumSquares += laplacian * laplacian;
    count++;
  }
  small.width = 1;
  small.height = 1;
  return Math.max(0, sumSquares / count - (sum / count) ** 2);
}

function frameDifference(first, second) {
  const a = first.thumbnailData;
  const b = second.thumbnailData;
  if (!a || !b || a.length !== b.length) return Infinity;
  let difference = 0;
  for (let i = 0; i < a.length; i += 4) {
    const left = a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114;
    const right = b[i] * 0.299 + b[i + 1] * 0.587 + b[i + 2] * 0.114;
    difference += Math.abs(left - right);
  }
  return difference / (a.length / 4);
}

async function extractVideoFrames(file) {
  if (file.size > MAX_VIDEO_BYTES) throw new Error('This video is over the 500 MB limit. Choose a shorter clip.');
  if (files.length >= MAX_PHOTOS) throw new Error('This scene already has 60 photos. Remove some before adding video frames.');
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;
  try {
    await waitForVideo(video, 'loadedmetadata');
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('The video duration could not be read.');
    if (duration > 120) throw new Error('Videos can be up to 2 minutes. Trim this clip and try again.');
    if (!video.videoWidth || !video.videoHeight) throw new Error('The video has no readable image frames.');
    const slots = MAX_PHOTOS - files.length;
    const sampleCount = Math.min(90, Math.max(12, Math.ceil(duration * 1.25)));
    const step = duration / sampleCount;
    const candidates = [];
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    for (let index = 0; index < sampleCount; index++) {
      const time = Math.min(Math.max(0.02, (index + 0.5) * step), Math.max(0, duration - 0.04));
      const seeked = waitForVideo(video, 'seeked');
      video.currentTime = time;
      await seeked;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const thumbnail = document.createElement('canvas');
      thumbnail.width = 96;
      thumbnail.height = 64;
      const thumbContext = thumbnail.getContext('2d', { willReadFrequently: true });
      thumbContext.drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
      const thumbnailData = thumbContext.getImageData(0, 0, thumbnail.width, thumbnail.height).data;
      const sharpness = frameSharpness(canvas);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (blob) candidates.push({ time, sharpness, blob, thumbnailData });
      showProcessing('Selecting video frames', `Checking frame ${index + 1} of ${sampleCount} for blur and repeated views…`, null);
      thumbnail.width = 1;
      thumbnail.height = 1;
    }
    if (candidates.length < 3) throw new Error('The browser could not extract enough usable video frames. Try a different clip.');
    const sharpValues = candidates.map(item => item.sharpness).sort((a, b) => a - b);
    const sharpFloor = Math.max(1.5, sharpValues[Math.floor((sharpValues.length - 1) * 0.18)] * 0.4);
    let filtered = candidates.filter(item => item.sharpness >= sharpFloor);
    if (filtered.length < 3) filtered = candidates;
    const distinct = [];
    for (const candidate of filtered) {
      const previous = distinct.at(-1);
      if (previous && candidate.time - previous.time < Math.max(0.4, duration / 120)) {
        if (candidate.sharpness > previous.sharpness) distinct[distinct.length - 1] = candidate;
      } else if (!previous || frameDifference(previous, candidate) >= 2.2) distinct.push(candidate);
    }
    if (distinct.length < 3) distinct.push(...filtered.filter(item => !distinct.includes(item)).slice(0, 3 - distinct.length));
    let review = distinct;
    if (review.length > slots) {
      review = Array.from({ length: slots }, (_, i) => distinct[Math.round(i * (distinct.length - 1) / Math.max(slots - 1, 1))]);
    }
    if (review.length < 3) throw new Error('Not enough distinct sharp frames were found. Record a slower pass with more angle changes.');
    return review.map((frame, index) => ({
      file: new File([frame.blob], `${file.name.replace(/\.[^.]+$/, '')}_frame_${String(index + 1).padStart(3, '0')}.jpg`, { type: 'image/jpeg' }),
      time: frame.time,
      sharpness: frame.sharpness,
      sourceVideo: file.name,
      sourceVideoFile: file,
      thumbnailUrl: URL.createObjectURL(frame.blob),
      selected: true,
    }));
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

function updateFrameSelectionCount() {
  const count = document.querySelectorAll('#frameReviewGrid input:checked').length;
  document.querySelector('#frameReviewCount').textContent = `${count} selected · ${Math.max(0, MAX_PHOTOS - files.length)} slot(s) available`;
  document.querySelector('#addSelectedFrames').disabled = count < 3 || count > MAX_PHOTOS - files.length;
}

function openFrameReview(candidates, videoName) {
  frameCandidates = candidates;
  document.querySelector('#frameReviewTitle').textContent = `Review frames from ${videoName}`;
  document.querySelector('#frameReviewStatus').textContent = `${candidates.length} candidate frames found. Selection uses browser-based sharpness and image-change checks, not a trained ML model.`;
  const grid = document.querySelector('#frameReviewGrid');
  grid.innerHTML = candidates.map((candidate, index) => `<article class="frame-card"><img src="${candidate.thumbnailUrl}" alt="Candidate at ${candidate.time.toFixed(1)} seconds"><label><input type="checkbox" data-frame="${index}" checked><span>${candidate.time.toFixed(1)} s · sharpness ${Math.round(candidate.sharpness)}</span></label></article>`).join('');
  grid.querySelectorAll('input').forEach(input => input.addEventListener('change', updateFrameSelectionCount));
  updateFrameSelectionCount();
  frameReviewDialog.showModal();
}

async function handleVideoSelection(file) {
  if (!file) return;
  try {
    showProcessing('Selecting video frames', 'Opening the video and checking browser support…', null);
    const candidates = await extractVideoFrames(file);
    overlay.classList.remove('show');
    openFrameReview(candidates, file.name);
  } catch (error) {
    showToast(error.message || 'Could not select frames from this video.', { error: true, title: 'Video frame selection failed' });
  } finally {
    overlay.classList.remove('show');
    videoInput.value = '';
  }
}

videoInput.addEventListener('change', event => handleVideoSelection(event.target.files[0]));
document.querySelector('#addVideo').addEventListener('click', () => videoInput.click());
document.querySelector('#selectAllFrames').addEventListener('click', () => {
  document.querySelectorAll('#frameReviewGrid input').forEach(input => { input.checked = true; });
  updateFrameSelectionCount();
});
document.querySelector('#selectNoFrames').addEventListener('click', () => {
  document.querySelectorAll('#frameReviewGrid input').forEach(input => { input.checked = false; });
  updateFrameSelectionCount();
});
function closeFrameReview() {
  frameReviewDialog.close();
  frameCandidates.forEach(candidate => URL.revokeObjectURL(candidate.thumbnailUrl));
  frameCandidates = [];
}
document.querySelector('#frameReviewClose').addEventListener('click', closeFrameReview);
document.querySelector('#cancelFrameReview').addEventListener('click', closeFrameReview);
frameReviewDialog.addEventListener('cancel', event => { event.preventDefault(); closeFrameReview(); });
document.querySelector('#addSelectedFrames').addEventListener('click', () => {
  const selected = [...document.querySelectorAll('#frameReviewGrid input:checked')].map(input => frameCandidates[Number(input.dataset.frame)]);
  if (selected.length < 3 || selected.length > MAX_PHOTOS - files.length) return;
  selected.forEach(candidate => files.push({
    file: candidate.file,
    name: candidate.file.name,
    type: candidate.file.type,
    size: candidate.file.size,
    url: candidate.thumbnailUrl,
    captureSource: 'video',
    sourceVideo: candidate.sourceVideo,
    sourceVideoFile: candidate.sourceVideoFile,
    frameTimeSeconds: Number(candidate.time.toFixed(3)),
    selectionSharpness: Number(candidate.sharpness.toFixed(3)),
    selectionMethod: 'browser-sharpness-and-image-change-review',
  }));
  const selectedSet = new Set(selected);
  frameCandidates.filter(candidate => !selectedSet.has(candidate)).forEach(candidate => URL.revokeObjectURL(candidate.thumbnailUrl));
  const added = selected.length;
  frameCandidates = [];
  frameReviewDialog.close();
  updateCaptureList();
  showToast(`${added} video frame${added === 1 ? '' : 's'} added. Review the photo list, then reconstruct when ready.`);
});

mediaInput.addEventListener('change', event => addCaptures(event.target.files));
dropzone.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  mediaInput.click();
});
dropzone.addEventListener('dragover', event => { event.preventDefault(); dropzone.classList.add('dragover'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', event => { event.preventDefault(); dropzone.classList.remove('dragover'); addCaptures(event.dataTransfer.files); });
document.querySelector('#clearFiles').addEventListener('click', () => {
  files.splice(0).forEach(file => URL.revokeObjectURL(file.url));
  updateCaptureList();
  showToast('Capture set cleared from this browser session.');
});

const engineUrlInput = document.querySelector('#engineUrl');
const engineKeyInput = document.querySelector('#engineKey');
const engineStatus = document.querySelector('#engineStatus');
const reconstructButton = document.querySelector('#reconstructButton');
const reconstructionProfile = document.querySelector('#reconstructionProfile');
const modeHint = document.querySelector('#modeHint');
const modeDescriptions = {
  quick: '960 px cap · up to 5 neighboring views · fastest check of framing and overlap.',
  balanced: '1280 px cap · up to 7 neighboring views · good balance of speed and detail.',
  detail: '2400 px cap · up to 12 neighboring views · slower, finer surface detail.',
};
function updateModeHint() {
  if (modeHint) modeHint.textContent = modeDescriptions[reconstructionProfile.value] || '';
}
reconstructionProfile.addEventListener('change', updateModeHint);
updateModeHint();
const isolateForeground = document.querySelector('#isolateForeground');
const maskModeChoice = document.querySelector('#maskModeChoice');
function getMaskReviewMode() {
  return document.querySelector('input[name="maskReviewMode"]:checked')?.value || 'auto';
}
function syncMaskModeChoice() {
  if (maskModeChoice) maskModeChoice.hidden = !isolateForeground.checked;
}
isolateForeground.checked = sessionStorage.getItem('truvue-isolate-foreground') === 'true';
const savedMaskMode = sessionStorage.getItem('truvue-mask-review-mode') || 'auto';
const savedMaskRadio = document.querySelector(`input[name="maskReviewMode"][value="${savedMaskMode}"]`);
if (savedMaskRadio) savedMaskRadio.checked = true;
syncMaskModeChoice();
isolateForeground.addEventListener('change', () => {
  sessionStorage.setItem('truvue-isolate-foreground', String(isolateForeground.checked));
  syncMaskModeChoice();
});
document.querySelectorAll('input[name="maskReviewMode"]').forEach(radio => {
  radio.addEventListener('change', () => sessionStorage.setItem('truvue-mask-review-mode', getMaskReviewMode()));
});
const hostedEnginePath = document.querySelector('meta[name="truvue-engine"]')?.content;
const hostedEngine = hostedEnginePath ? new URL(hostedEnginePath, location.href).href : '';
engineUrlInput.value = sessionStorage.getItem('truvue-engine-url') || '';
engineKeyInput.value = sessionStorage.getItem('truvue-engine-key') || '';
engineUrlInput.addEventListener('input', () => {
  sessionStorage.setItem('truvue-engine-url', engineUrlInput.value.trim());
  updateReconstructionButton();
});
engineKeyInput.addEventListener('input', () => {
  sessionStorage.setItem('truvue-engine-key', engineKeyInput.value);
  updateReconstructionButton();
});

function engineEndpoint() {
  if (hostedEngine) return hostedEngine;
  let url;
  try {
    url = new URL(engineUrlInput.value.trim());
  } catch {
    throw new Error('Enter a valid GPU engine URL.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
      || url.username || url.password || url.search || url.hash) {
    throw new Error('Use the HTTPS GPU engine base URL, without credentials, query parameters or a fragment. HTTP is available for localhost.');
  }
  return url.href.replace(/\/+$/, '');
}

function engineInputIssue() {
  if (hostedEngine) return '';
  if (!engineUrlInput.value.trim() || !engineKeyInput.value.trim()) {
    return 'Enter the GPU engine URL and session key.';
  }
  try {
    engineEndpoint();
  } catch (error) {
    return error.message;
  }
  if (!/^[!-~]+$/.test(engineKeyInput.value.trim())) {
    return 'Paste the session key as one line without spaces.';
  }
  return '';
}

function engineHeaders() {
  return hostedEngine ? {} : { Authorization: `Bearer ${engineKeyInput.value.trim()}` };
}

function reconstructionInputIssue() {
  const engineIssue = engineInputIssue();
  if (engineIssue) return engineIssue;
  if (files.length < 3) return `Select at least three overlapping photos (${files.length} selected).`;
  if (files.length > 60) return 'Select no more than 60 photos per scene.';
  if (files.reduce((total, photo) => total + photo.size, 0) > 2 * 1024 ** 3) {
    return 'This photo set exceeds 2 GB. Remove some photos before retrying.';
  }
  return '';
}

const activeJobStorageKey = hostedEngine ? `truvue-active-job:${location.pathname}` : 'truvue-active-job';
let activeJob = readActiveJob();

function readActiveJob() {
  try {
    const job = JSON.parse(sessionStorage.getItem(activeJobStorageKey));
    return typeof job?.id === 'string' && typeof job.endpoint === 'string' ? job : null;
  } catch {
    return null;
  }
}

function rememberJob(job) {
  activeJob = job;
  if (job) sessionStorage.setItem(activeJobStorageKey, JSON.stringify(job));
  else sessionStorage.removeItem(activeJobStorageKey);
}

function updateReconstructionButton({ resetStatus = true } = {}) {
  const issue = activeJob
    ? (hostedEngine || engineKeyInput.value.trim() ? '' : 'Enter the session key for the active reconstruction.')
    : reconstructionInputIssue();
  reconstructButton.textContent = activeJob ? 'Reconnect to reconstruction' : 'Reconstruct from photos';
  reconstructButton.disabled = reconstructionRunning || Boolean(issue);
  reconstructionProfile.disabled = reconstructionRunning || Boolean(activeJob);
  isolateForeground.disabled = reconstructionRunning || Boolean(activeJob);
  if (resetStatus && !reconstructionRunning) delete engineStatus.dataset.outcome;
  if (!reconstructionRunning && !engineStatus.dataset.outcome) {
    engineStatus.textContent = issue || (activeJob
      ? 'Your reconstruction is available to reconnect.'
      : `${files.length} photos selected. Ready to reconstruct.`);
  }
  updateReadinessBar();
}

const checkEngineBtn = document.querySelector('#checkEngineBtn');
const engineConnBadge = document.querySelector('#engineConnBadge');
const engineCheckHint = document.querySelector('#engineCheckHint');
function setEngineBadge(state, label, hint = '') {
  if (engineConnBadge) { engineConnBadge.dataset.state = state; engineConnBadge.textContent = label; }
  if (engineCheckHint) engineCheckHint.textContent = hint;
}
checkEngineBtn?.addEventListener('click', async () => {
  checkEngineBtn.disabled = true;
  setEngineBadge('checking', 'Checking…', 'Contacting engine /health…');
  try {
    const endpoint = engineEndpoint();
    await checkEngine(endpoint);
    setEngineBadge('ok', 'GPU ready', 'Engine responded with CUDA available.');
    showToast('GPU engine is online and ready.');
  } catch (error) {
    setEngineBadge('error', 'Unavailable', error.message || 'Could not reach the engine.');
  } finally {
    checkEngineBtn.disabled = false;
  }
});

async function checkEngine(endpoint) {
  let response;
  try {
    response = await fetch(endpoint + '/health', {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    if (error.name === 'TimeoutError') throw new Error(hostedEngine ? 'The reconstruction service timed out. Try again shortly.' : 'The GPU engine did not respond within 10 seconds. Check Colab and retry.');
    throw error;
  }
  if (!response.ok && hostedEngine) throw new Error('The reconstruction service is unavailable. Try again shortly.');
  if (!response.ok) throw new Error(`GPU engine returned HTTP ${response.status}. Check that Colab is running and the engine URL is current.`);
  const engine = await response.json().catch(() => null);
  if (!engine || typeof engine.ok !== 'boolean' || typeof engine.cudaAvailable !== 'boolean') {
    if (hostedEngine) throw new Error('The reconstruction service is unavailable. Try again shortly.');
    throw new Error('This URL did not return a TruVue engine health response. Paste the engine base URL from Colab.');
  }
  if (!engine.ok || !engine.cudaAvailable) {
    if (hostedEngine) throw new Error('The reconstruction service has no GPU available right now.');
    throw new Error(engine.detail || 'No CUDA GPU is available. Connect Colab to a GPU runtime and restart the engine.');
  }
}

const maskReviewDialog = document.querySelector('#maskReviewDialog');
const maskPreview = document.querySelector('#maskPreview');
const maskPreviewWrap = document.querySelector('#maskPreviewWrap');
const maskCanvasStage = document.querySelector('#maskCanvasStage');
const maskBrushCursor = document.querySelector('#maskBrushCursor');
const maskReviewStatus = document.querySelector('#maskReviewStatus');
const maskPhotoCounter = document.querySelector('#maskPhotoCounter');
const maskEditedBadge = document.querySelector('#maskEditedBadge');
const maskBrushSize = document.querySelector('#maskBrushSize');
const maskSizeValue = document.querySelector('#maskSizeValue');
const maskOpacity = document.querySelector('#maskOpacity');
const maskUndoBtn = document.querySelector('#maskUndo');
const maskRedoBtn = document.querySelector('#maskRedo');
const maskFilmstrip = document.querySelector('#maskFilmstrip');
const maskZoomLabel = document.querySelector('#maskZoomLabel');
let maskReviewState = null;
let resolveMaskReview = null;

const MAX_MASK_HISTORY = 20;

async function maskApi(job, suffix, options = {}) {
  const response = await fetch(`${job.endpoint}/jobs/${encodeURIComponent(job.id)}${suffix}`, {
    ...options, headers: { ...engineHeaders(), ...(options.headers || {}) }, cache: 'no-store',
  });
  if (!response.ok) throw new Error(await responseError(response));
  return response;
}

function updateMaskZoomUI() {
  if (!maskReviewState) return;
  const zoom = maskReviewState.zoom || 1;
  maskCanvasStage.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
  maskCanvasStage.style.transformOrigin = 'center center';
  maskPreviewWrap?.classList.toggle('is-zoomed', zoom > 1);
  if (maskZoomLabel) maskZoomLabel.textContent = `${Math.round(zoom * 100)}%`;
}

function updateMaskHistoryUI() {
  const review = maskReviewState;
  const entry = review?.history?.[review.index];
  if (maskUndoBtn) maskUndoBtn.disabled = !entry || entry.undo.length === 0;
  if (maskRedoBtn) maskRedoBtn.disabled = !entry || entry.redo.length === 0;
  if (maskEditedBadge) maskEditedBadge.hidden = !review?.editedIndices?.has(review.index);
}

function pushMaskHistory() {
  const review = maskReviewState;
  if (!review?.maskCanvas) return;
  const { width, height } = review.maskCanvas;
  const snapshot = review.maskCanvas.getContext('2d').getImageData(0, 0, width, height);
  if (!review.history[review.index]) review.history[review.index] = { undo: [], redo: [] };
  const entry = review.history[review.index];
  entry.undo.push(snapshot);
  if (entry.undo.length > MAX_MASK_HISTORY) entry.undo.shift();
  entry.redo = [];
  updateMaskHistoryUI();
}

function renderMaskFilmstrip() {
  const review = maskReviewState;
  if (!maskFilmstrip || !review) return;
  maskFilmstrip.replaceChildren();
  for (let i = 0; i < review.total; i++) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'filmstrip-item'
      + (i === review.index ? ' active' : '')
      + (review.editedIndices.has(i) ? ' edited' : '');
    button.textContent = String(i + 1);
    button.title = `Photo ${i + 1}${review.editedIndices.has(i) ? ' (edited)' : ''}`;
    button.addEventListener('click', async () => {
      if (!maskReviewState || i === maskReviewState.index) return;
      try { await loadMaskReviewPhoto(i); }
      catch (error) { maskReviewStatus.textContent = error.message; }
    });
    maskFilmstrip.append(button);
  }
}

function drawMaskPreview() {
  const review = maskReviewState;
  if (!review?.photo || !review.maskCanvas) return;
  const { width, height } = review.maskCanvas;
  if (maskPreview.width !== width || maskPreview.height !== height) {
    maskPreview.width = width;
    maskPreview.height = height;
  }
  const context = maskPreview.getContext('2d');
  context.clearRect(0, 0, width, height);
  const viewMode = review.viewMode || 'overlay';

  if (viewMode === 'original') {
    context.drawImage(review.photo, 0, 0, width, height);
  } else if (viewMode === 'mask') {
    context.drawImage(review.maskCanvas, 0, 0, width, height);
  } else if (viewMode === 'cutout') {
    context.drawImage(review.photo, 0, 0, width, height);
    const photoData = context.getImageData(0, 0, width, height);
    const mask = review.maskCanvas.getContext('2d').getImageData(0, 0, width, height);
    for (let i = 0; i < mask.data.length; i += 4) {
      if (mask.data[i] < 128) photoData.data[i + 3] = 0;
    }
    context.putImageData(photoData, 0, 0);
  } else {
    context.drawImage(review.photo, 0, 0, width, height);
    const mask = review.maskCanvas.getContext('2d').getImageData(0, 0, width, height);
    const tint = new ImageData(width, height);
    const removeAlpha = Math.round(clamp(Number(maskOpacity?.value || 55) / 100, 0.15, 0.9) * 255);
    const keepAlpha = Math.round(removeAlpha * 0.2);
    for (let i = 0; i < mask.data.length; i += 4) {
      const keep = mask.data[i] >= 128;
      tint.data[i] = keep ? 92 : 239;
      tint.data[i + 1] = keep ? 223 : 72;
      tint.data[i + 2] = keep ? 144 : 71;
      tint.data[i + 3] = keep ? keepAlpha : removeAlpha;
    }
    review.overlayCanvas.width = width;
    review.overlayCanvas.height = height;
    review.overlayCanvas.getContext('2d').putImageData(tint, 0, 0);
    context.drawImage(review.overlayCanvas, 0, 0);
  }

  maskPhotoCounter.textContent = `Photo ${review.index + 1} of ${review.total}`;
  updateMaskHistoryUI();
}

async function readImage(blob) {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  try { await image.decode(); }
  catch (error) { URL.revokeObjectURL(url); throw error; }
  return { image, url };
}

async function loadMaskReviewPhoto(index) {
  const review = maskReviewState;
  if (!review) return;
  if (review.dirty && review.index !== index) await saveCurrentMask();
  review.index = index;
  review.zoom = 1;
  updateMaskZoomUI();
  renderMaskFilmstrip();
  maskReviewStatus.textContent = 'Loading this photo and its AI mask…';
  const photoPath = `/photos/${index}`;
  const maskPath = `/masks/${index}`;
  const [photoResponse, maskResponse, automaticResponse] = await Promise.all([
    maskApi(review.job, photoPath), maskApi(review.job, maskPath), maskApi(review.job, `${maskPath}?automatic=true`),
  ]);
  const [photoLoaded, maskLoaded, automaticLoaded] = await Promise.all([
    readImage(await photoResponse.blob()), readImage(await maskResponse.blob()), readImage(await automaticResponse.blob()),
  ]);
  if (review.photoUrl) URL.revokeObjectURL(review.photoUrl);
  if (review.maskUrl) URL.revokeObjectURL(review.maskUrl);
  if (review.automaticUrl) URL.revokeObjectURL(review.automaticUrl);
  review.photo = photoLoaded.image;
  review.photoUrl = photoLoaded.url;
  review.maskUrl = maskLoaded.url;
  review.automaticUrl = automaticLoaded.url;
  const ratio = Math.min(1, 1100 / Math.max(review.photo.naturalWidth, review.photo.naturalHeight));
  const width = Math.max(1, Math.round(review.photo.naturalWidth * ratio));
  const height = Math.max(1, Math.round(review.photo.naturalHeight * ratio));
  maskPreview.style.aspectRatio = `${width} / ${height}`;
  review.maskCanvas = document.createElement('canvas');
  review.maskCanvas.width = width;
  review.maskCanvas.height = height;
  review.maskCanvas.getContext('2d').drawImage(maskLoaded.image, 0, 0, width, height);
  review.automaticCanvas = document.createElement('canvas');
  review.automaticCanvas.width = width;
  review.automaticCanvas.height = height;
  review.automaticCanvas.getContext('2d').drawImage(automaticLoaded.image, 0, 0, width, height);
  review.overlayCanvas = document.createElement('canvas');
  if (!review.history[index]) review.history[index] = { undo: [], redo: [] };
  review.dirty = false;
  drawMaskPreview();
  maskReviewStatus.textContent = 'Green stays in the 3D model; red is ignored. Keys: K keep · R remove · [ ] size · Ctrl+Z undo.';
}

function openMaskReview(job, headers, total) {
  return new Promise(async (resolve, reject) => {
    maskReviewState = {
      job, headers, total, index: 0, dirty: false, mode: 'keep',
      viewMode: 'overlay', zoom: 1, history: {}, editedIndices: new Set(),
    };
    resolveMaskReview = resolve;
    document.querySelectorAll('[data-mask-view]').forEach(btn => {
      const active = btn.dataset.maskView === 'overlay';
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    try {
      maskReviewDialog.showModal();
      await loadMaskReviewPhoto(0);
    } catch (error) {
      maskReviewDialog.close();
      maskReviewState = null;
      resolveMaskReview = null;
      reject(error);
    }
  });
}

function closeMaskReview(approved) {
  if (!maskReviewState) return;
  const result = resolveMaskReview;
  for (const key of ['photoUrl', 'maskUrl', 'automaticUrl']) {
    if (maskReviewState[key]) URL.revokeObjectURL(maskReviewState[key]);
  }
  if (maskBrushCursor) maskBrushCursor.style.display = 'none';
  maskReviewDialog.close();
  maskReviewState = null;
  resolveMaskReview = null;
  result?.(approved);
}

async function saveCurrentMask() {
  const review = maskReviewState;
  if (!review?.dirty) return;
  maskReviewStatus.textContent = 'Saving your mask correction…';
  const blob = await new Promise(resolve => review.maskCanvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not prepare this mask correction.');
  await maskApi(review.job, `/masks/${review.index}`, {
    method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: blob,
  });
  review.dirty = false;
  review.editedIndices.add(review.index);
  renderMaskFilmstrip();
  updateMaskHistoryUI();
  maskReviewStatus.textContent = 'Mask correction saved. Continue reviewing or approve masks.';
}

async function waitForMaskReview(job, headers) {
  const jobUrl = `${job.endpoint}/jobs/${encodeURIComponent(job.id)}`;
  const started = Date.now();
  while (Date.now() - started < 45 * 60 * 1000) {
    const response = await fetch(jobUrl, { headers, cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(await responseError(response));
    const status = await response.json();
    if (status.state === 'awaiting_mask_review') return status;
    if (status.state === 'failed' || status.state === 'canceled') {
      rememberJob(null);
      throw new Error(status.detail || 'AI mask generation failed.');
    }
    showProcessing('Preparing AI masks', status.detail || 'Separating the object from its background…', 'focus');
    engineStatus.textContent = status.detail || 'Preparing AI masks for review…';
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('AI mask generation took longer than 45 minutes. Reconnect to check the job.');
}

async function reviewAndStart(job, headers, total, autoApprove = false) {
  const maskStatus = await waitForMaskReview(job, headers);
  total = maskStatus.totalImages || total;
  if (!autoApprove) {
    overlay.classList.remove('show');
    const approved = await openMaskReview(job, headers, total);
    if (!approved) {
      await fetch(`${job.endpoint}/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE', headers });
      rememberJob(null);
      engineStatus.textContent = 'AI mask review canceled. Original photos remain selected.';
      return false;
    }
    await saveCurrentMask();
  } else {
    showProcessing('Applying AI masks', 'Auto-approving AI foreground masks and starting reconstruction…', 'focus');
  }
  await maskApi(job, '/approve-masks', { method: 'POST' });
  const started = await maskApi(job, '/start', { method: 'POST' });
  if (!started.ok) throw new Error(await responseError(started));
  rememberJob({ id: job.id, endpoint: job.endpoint });
  await finishReconstruction(activeJob, headers);
  return true;
}

function setMaskBrushMode(mode) {
  if (!maskReviewState) return;
  maskReviewState.mode = mode;
  document.querySelector('#maskKeep').classList.toggle('selected', mode === 'keep');
  document.querySelector('#maskKeep').setAttribute('aria-pressed', String(mode === 'keep'));
  document.querySelector('#maskRemove').classList.toggle('selected', mode === 'remove');
  document.querySelector('#maskRemove').setAttribute('aria-pressed', String(mode === 'remove'));
  maskBrushCursor?.classList.toggle('is-remove', mode === 'remove');
}

function undoMask() {
  const review = maskReviewState;
  const entry = review?.history?.[review.index];
  if (!entry?.undo.length) return;
  const ctx = review.maskCanvas.getContext('2d');
  entry.redo.push(ctx.getImageData(0, 0, review.maskCanvas.width, review.maskCanvas.height));
  ctx.putImageData(entry.undo.pop(), 0, 0);
  review.dirty = true;
  review.editedIndices.add(review.index);
  renderMaskFilmstrip();
  drawMaskPreview();
}

function redoMask() {
  const review = maskReviewState;
  const entry = review?.history?.[review.index];
  if (!entry?.redo.length) return;
  const ctx = review.maskCanvas.getContext('2d');
  entry.undo.push(ctx.getImageData(0, 0, review.maskCanvas.width, review.maskCanvas.height));
  ctx.putImageData(entry.redo.pop(), 0, 0);
  review.dirty = true;
  review.editedIndices.add(review.index);
  renderMaskFilmstrip();
  drawMaskPreview();
}

document.querySelectorAll('[data-mask-view]').forEach(button => {
  button.addEventListener('click', () => {
    if (!maskReviewState) return;
    maskReviewState.viewMode = button.dataset.maskView;
    document.querySelectorAll('[data-mask-view]').forEach(btn => {
      const active = btn === button;
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    drawMaskPreview();
  });
});
maskBrushSize?.addEventListener('input', () => {
  if (maskSizeValue) maskSizeValue.textContent = maskBrushSize.value;
});
maskOpacity?.addEventListener('input', drawMaskPreview);
document.querySelector('#maskZoomIn')?.addEventListener('click', () => {
  if (!maskReviewState) return;
  maskReviewState.zoom = clamp((maskReviewState.zoom || 1) + 0.35, 1, 3.5);
  updateMaskZoomUI();
});
document.querySelector('#maskZoomOut')?.addEventListener('click', () => {
  if (!maskReviewState) return;
  maskReviewState.zoom = clamp((maskReviewState.zoom || 1) - 0.35, 1, 3.5);
  updateMaskZoomUI();
});
document.querySelector('#maskZoomFit')?.addEventListener('click', () => {
  if (!maskReviewState) return;
  maskReviewState.zoom = 1;
  updateMaskZoomUI();
  if (maskPreviewWrap) { maskPreviewWrap.scrollLeft = 0; maskPreviewWrap.scrollTop = 0; }
});
maskUndoBtn?.addEventListener('click', undoMask);
maskRedoBtn?.addEventListener('click', redoMask);

document.querySelector('#maskPrevious').addEventListener('click', async () => {
  if (!maskReviewState) return;
  try { await loadMaskReviewPhoto((maskReviewState.index - 1 + maskReviewState.total) % maskReviewState.total); }
  catch (error) { maskReviewStatus.textContent = error.message; }
});
document.querySelector('#maskNext').addEventListener('click', async () => {
  if (!maskReviewState) return;
  try { await loadMaskReviewPhoto((maskReviewState.index + 1) % maskReviewState.total); }
  catch (error) { maskReviewStatus.textContent = error.message; }
});
document.querySelector('#maskCopyNext')?.addEventListener('click', async () => {
  if (!maskReviewState || maskReviewState.total < 2) return;
  const review = maskReviewState;
  const nextIndex = (review.index + 1) % review.total;
  const blob = await new Promise(resolve => review.maskCanvas.toBlob(resolve, 'image/png'));
  if (!blob) return;
  try {
    await saveCurrentMask();
    await maskApi(review.job, `/masks/${nextIndex}`, {
      method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: blob,
    });
    review.editedIndices.add(nextIndex);
    await loadMaskReviewPhoto(nextIndex);
    maskReviewStatus.textContent = `Copied mask to photo ${nextIndex + 1}.`;
  } catch (error) {
    maskReviewStatus.textContent = error.message || 'Could not copy mask.';
  }
});
document.querySelector('#maskKeep').addEventListener('click', () => setMaskBrushMode('keep'));
document.querySelector('#maskRemove').addEventListener('click', () => setMaskBrushMode('remove'));
document.querySelector('#maskReset').addEventListener('click', () => {
  if (!maskReviewState) return;
  pushMaskHistory();
  const review = maskReviewState;
  review.maskCanvas.getContext('2d').drawImage(review.automaticCanvas, 0, 0);
  review.dirty = true;
  drawMaskPreview();
  maskReviewStatus.textContent = 'Restored the automatic AI mask. Save/approve to keep this change.';
});

function updateMaskCursor(event) {
  if (!maskBrushCursor || !maskReviewState) return;
  const rect = maskPreview.getBoundingClientRect();
  const stageRect = maskCanvasStage.getBoundingClientRect();
  const zoom = maskReviewState.zoom || 1;
  const size = Number(maskBrushSize.value);
  maskBrushCursor.style.display = 'block';
  maskBrushCursor.style.width = `${size}px`;
  maskBrushCursor.style.height = `${size}px`;
  maskBrushCursor.style.left = `${(event.clientX - stageRect.left) / zoom}px`;
  maskBrushCursor.style.top = `${(event.clientY - stageRect.top) / zoom}px`;
  maskBrushCursor.classList.toggle('is-remove', maskReviewState.mode === 'remove');
}

maskPreview.addEventListener('pointerdown', event => {
  if (!maskReviewState) return;
  event.preventDefault();
  pushMaskHistory();
  maskPreview.setPointerCapture(event.pointerId);
  const rect = maskPreview.getBoundingClientRect();
  const x = (event.clientX - rect.left) * maskPreview.width / rect.width;
  const y = (event.clientY - rect.top) * maskPreview.height / rect.height;
  const context = maskReviewState.maskCanvas.getContext('2d');
  const brush = Number(maskBrushSize.value) * maskPreview.width / rect.width;
  context.beginPath();
  context.arc(x, y, brush / 2, 0, Math.PI * 2);
  context.fillStyle = maskReviewState.mode === 'keep' ? '#fff' : '#000';
  context.fill();
  maskReviewState.lastBrushPoint = { x, y };
  maskReviewState.dirty = true;
  maskReviewState.editedIndices.add(maskReviewState.index);
  renderMaskFilmstrip();
  drawMaskPreview();
  updateMaskCursor(event);
});
maskPreview.addEventListener('pointermove', event => {
  updateMaskCursor(event);
  if (!maskReviewState?.lastBrushPoint) return;
  const rect = maskPreview.getBoundingClientRect();
  const point = { x: (event.clientX - rect.left) * maskPreview.width / rect.width, y: (event.clientY - rect.top) * maskPreview.height / rect.height };
  const context = maskReviewState.maskCanvas.getContext('2d');
  context.beginPath();
  context.moveTo(maskReviewState.lastBrushPoint.x, maskReviewState.lastBrushPoint.y);
  context.lineTo(point.x, point.y);
  context.lineWidth = Number(maskBrushSize.value) * maskPreview.width / rect.width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = maskReviewState.mode === 'keep' ? '#fff' : '#000';
  context.stroke();
  maskReviewState.lastBrushPoint = point;
  maskReviewState.dirty = true;
  drawMaskPreview();
});
maskPreview.addEventListener('pointerleave', () => {
  if (maskBrushCursor) maskBrushCursor.style.display = 'none';
});
function stopMaskBrush() { if (maskReviewState) maskReviewState.lastBrushPoint = null; }
maskPreview.addEventListener('pointerup', stopMaskBrush);
maskPreview.addEventListener('pointercancel', stopMaskBrush);
maskPreview.addEventListener('lostpointercapture', stopMaskBrush);
document.querySelector('#maskCancel').addEventListener('click', () => closeMaskReview(false));
document.querySelector('#maskClose').addEventListener('click', () => closeMaskReview(false));
maskReviewDialog.addEventListener('cancel', event => { event.preventDefault(); closeMaskReview(false); });
document.querySelector('#maskApprove').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await saveCurrentMask();
    closeMaskReview(true);
  } catch (error) {
    maskReviewStatus.textContent = error.message;
  } finally { button.disabled = false; }
});

async function startReconstruction() {
  if (reconstructionRunning) return;
  const issue = reconstructionInputIssue();
  if (issue) {
    engineStatus.textContent = issue;
    engineStatus.dataset.outcome = 'error';
    showToast('', { error: true, title: 'Cannot start reconstruction' });
    return;
  }
  const photos = [...files];
  const endpoint = engineEndpoint();
  const headers = engineHeaders();

  reconstructionRunning = true;
  reconstructionProfile.disabled = true;
  delete engineStatus.dataset.outcome;
  reconstructButton.disabled = true;
  showProcessing('Checking reconstruction readiness', 'Checking the GPU engine…', 'check');
  engineStatus.textContent = processingDetail.textContent;
  let uploadJobId = null;
  try {
    await checkEngine(endpoint);
    showProcessing('Checking reconstruction readiness', 'Checking the engine and photo list…', 'check');
    engineStatus.textContent = processingDetail.textContent;

    // Job creation authenticates the key and checks photo metadata before the first chunk.
    const created = await fetch(endpoint + '/jobs', {
      method: 'POST',
      redirect: 'error',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        images: photos.map(item => ({ name: item.name, size: item.size })),
        profile: reconstructionProfile.value,
        isolateForeground: isolateForeground.checked,
      }),
    });
    if (created.status === 401 || created.status === 403) {
      if (hostedEngine) throw new Error('This presentation link has expired. Open a fresh link.');
      throw new Error('The engine rejected the session key. Paste the active key from Colab and retry.');
    }
    if (!created.ok) throw new Error(await responseError(created));
    const job = await created.json();
    if (typeof job.id !== 'string' || !job.id) throw new Error('The engine did not return a reconstruction job ID.');
    uploadJobId = job.id;
    const totalBytes = photos.reduce((total, photo) => total + photo.size, 0);
    let uploadedBytes = 0;
    showProcessing('Uploading scene photos', '0% of the photo set uploaded', 'upload', 0);
    const chunkBytes = 8 * 1024 * 1024;
    for (let index = 0; index < photos.length; index++) {
      const photo = photos[index];
      for (let offset = 0; offset < photo.size; offset += chunkBytes) {
        const end = Math.min(offset + chunkBytes, photo.size);
        const response = await fetch(`${endpoint}/jobs/${encodeURIComponent(job.id)}/images/${index}?offset=${offset}`, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(offset) },
          body: photo.file.slice(offset, end),
        });
        if (!response.ok) throw new Error(await responseError(response));
        uploadedBytes += end - offset;
        const fraction = uploadedBytes / totalBytes;
        const description = `Photo ${index + 1} of ${photos.length} · ${Math.floor(fraction * 100)}% of the set uploaded`;
        showProcessing('Uploading scene photos', description, 'upload', fraction);
        engineStatus.textContent = description;
      }
    }
    if (isolateForeground.checked) {
      const autoApprove = getMaskReviewMode() === 'auto';
      const reviewJob = { id: job.id, endpoint, maskReview: !autoApprove };
      rememberJob(reviewJob);
      showProcessing('Preparing AI masks', autoApprove ? 'Creating AI masks and starting reconstruction automatically…' : 'The photos are uploaded. Creating masks for your review…', 'focus');
      const prepared = await fetch(`${endpoint}/jobs/${encodeURIComponent(job.id)}/prepare-masks`, { method: 'POST', headers });
      if (!prepared.ok) throw new Error(await responseError(prepared));
      uploadJobId = null;
      await reviewAndStart(reviewJob, headers, photos.length, autoApprove);
    } else {
      showProcessing('Starting reconstruction', 'All photos received. Requesting a GPU job…', 'sparse');
      const startedJob = await fetch(`${endpoint}/jobs/${encodeURIComponent(job.id)}/start`, { method: 'POST', headers });
      if (!startedJob.ok) throw new Error(await responseError(startedJob));
      uploadJobId = null;
      rememberJob({ id: job.id, endpoint });
      await finishReconstruction(activeJob, headers);
    }
  } catch (error) {
    const uploadInterrupted = Boolean(uploadJobId);
    let uploadReleased = !uploadInterrupted;
    if (uploadJobId) {
      try {
        const cleanup = await fetch(`${endpoint}/jobs/${encodeURIComponent(uploadJobId)}`, {
          method: 'DELETE', headers, signal: AbortSignal.timeout(3000),
        });
        uploadReleased = cleanup.ok || cleanup.status === 404;
      } catch {
        // Preserve the original error when the engine cannot be reached for cleanup.
      }
    }
    showReconstructionError(error, { uploadInterrupted, uploadReleased });
  } finally {
    reconstructionRunning = false;
    overlay.classList.remove('show');
    updateReconstructionButton({ resetStatus: false });
  }
}

async function finishReconstruction(job, headers) {
  const jobUrl = `${job.endpoint}/jobs/${encodeURIComponent(job.id)}`;
  const started = Date.now();
  let status;
  let missedPolls = 0;
  while (Date.now() - started < 45 * 60 * 1000) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    let response;
    try {
      response = await fetch(jobUrl, { headers, cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if ([502, 503, 504].includes(response.status)) throw new TypeError('Network gateway unavailable.');
      missedPolls = 0;
    } catch (error) {
      if (++missedPolls >= 3) throw error;
      engineStatus.textContent = 'Connection interrupted. Checking the same job again…';
      continue;
    }
    if (response.status === 404 || response.status === 410) {
      rememberJob(null);
      throw new Error('The engine no longer has this job. Select your photos and start a new reconstruction.');
    }
    if (response.status === 401 || response.status === 403) {
      if (hostedEngine) throw new Error('This presentation link has expired. Open a fresh link.');
      throw new Error('Enter the original engine session key, then reconnect.');
    }
    if (!response.ok) throw new Error(await responseError(response));
    status = await response.json();
    if (status.state === 'failed' || status.state === 'canceled') {
      rememberJob(null);
      const detail = (status.detail || 'The reconstruction stopped.').split(/ Try sharper photos| Add more overlapping views/i)[0];
      const action = /register enough images|only \d+ images registered/i.test(detail)
        ? 'Select sharper photos with more overlap and visible texture, then click Reconstruct from photos.'
        : hostedEngine ? 'Click Reconstruct from photos to try again.'
        : 'Check the engine log for the failure, then click Reconstruct from photos to start a new job.';
      throw new Error(`${detail} ${action}`);
    }
    if (status.state === 'completed') break;
    const stageTitles = {
      focus: 'Isolating the main object',
      sparse: 'Finding camera poses',
      dense: 'Building the dense point cloud',
      scoring: 'Scoring point support',
      mesh: 'Building the optional surface mesh',
    };
    const description = status.detail || 'The GPU is processing the uploaded photos…';
    showProcessing(stageTitles[status.stage] || 'Waiting for the GPU', description,
      stageTitles[status.stage] ? status.stage : 'sparse');
    engineStatus.textContent = description;
  }
  if (!status || status.state !== 'completed') throw new Error('This reconstruction took longer than 45 minutes. Reconnect to check for a result.');
  showProcessing('Downloading dense result',
    `${Number(status.pointCount).toLocaleString()} points from ${status.registeredImages} of ${status.totalImages} photos`, 'result');
  const result = await fetch(jobUrl + '/result', { headers, signal: AbortSignal.timeout(60000) });
  if (result.status === 404 || result.status === 410) {
    rememberJob(null);
    throw new Error('The engine no longer has this result. Select your photos and start a new reconstruction.');
  }
  if (!result.ok) throw new Error(await responseError(result));
  const resultFile = new File([await result.blob()], 'truvue_dense_confidence.ply', { type: 'application/octet-stream' });
  const prior = currentCloud?.sourceFile ? {
    file: currentCloud.sourceFile,
    meshFile: currentCloud.meshFile || null,
    reconstruction: currentCloud.reconstruction || null,
    inspection: currentCloud.inspection ? { ...currentCloud.inspection, scaleCalibration: currentCloud.scaleCalibration } : null,
    name: currentCloud.name || currentCloud.sourceFile.name,
  } : null;
  await loadResult(resultFile);
  currentCloud.scoreKind = status.scoreType || 'relative local support';
  let meshLoadNote = '';
  if (status.meshAvailable) {
    showProcessing('Loading surface mesh', 'Preparing the optional surface view…', 'result');
    try {
      const meshResponse = await fetch(jobUrl + '/mesh', { headers, signal: AbortSignal.timeout(60000) });
      if (!meshResponse.ok) throw new Error(await responseError(meshResponse));
      const meshFile = new File([await meshResponse.blob()], 'truvue_surface_mesh.ply', { type: 'application/octet-stream' });
      await attachSurfaceMesh(meshFile);
    } catch (error) {
      meshLoadNote = ` The original point cloud loaded, but its optional surface mesh could not be opened: ${error.message}`;
    }
  } else if (status.meshError) {
    meshLoadNote = ` Surface view is unavailable for this result: ${status.meshError}`;
  }
  currentCloud.reconstruction = {
    mode: status.profile ?? null,
    processingSeconds: status.processingSeconds ?? null,
    registeredImages: status.registeredImages,
    totalImages: status.totalImages,
    enginePointCount: Number(status.pointCount) || null,
    isolateForeground: Boolean(status.isolateForeground),
    captureManifest: files.map(capture => ({
      file: capture.name,
      source: capture.captureSource || 'photo',
      ...(capture.sourceVideo ? { sourceVideo: capture.sourceVideo } : {}),
      ...(Number.isFinite(capture.frameTimeSeconds) ? { frameTimeSeconds: capture.frameTimeSeconds } : {}),
      ...(Number.isFinite(capture.selectionSharpness) ? { selectionSharpness: capture.selectionSharpness } : {}),
      ...(capture.selectionMethod ? { selectionMethod: capture.selectionMethod } : {}),
    })),
  };
  if (activeCaseId) {
    try { await saveOpenCase({ includeResult: true, automatic: true }); }
    catch (error) { caseMessage('Result opened, but case saving failed. Check browser storage space. ' + (error.message || ''), true); }
  }
  if (prior) {
    previousResultVersion = prior;
    latestResultVersion = { file: resultFile, meshFile: currentCloud.meshFile || null, reconstruction: currentCloud.reconstruction, inspection: { ...currentCloud.inspection, scaleCalibration: currentCloud.scaleCalibration }, name: resultFile.name };
    const selector = document.querySelector('#resultVersion');
    selector.options[0].textContent = `New · ${latestResultVersion.name}`;
    selector.options[1].textContent = `Previous · ${previousResultVersion.name}`;
    selector.value = 'latest';
    document.querySelector('#resultVersionControl').hidden = false;
  }
  document.querySelector('#stageNote').querySelector('span:last-child').textContent = 'Colors show relative local point-density support; this is not calibrated geometric accuracy.' + meshLoadNote;
  const registered = Number(status.registeredImages) || 0;
  const total = Number(status.totalImages) || 0;
  const registrationRate = total ? registered / total : 0;
  const coverageNote = registrationRate < 0.7
    ? ' Low camera coverage may leave missing surfaces; add more overlapping views for a stronger result.'
    : registrationRate < 0.9
      ? ' Some views were not used; inspect the cloud for missing surfaces.'
      : '';
  engineStatus.textContent = `Ready · ${Number(status.pointCount).toLocaleString()} dense points · ${registered}/${total} photos registered.${status.isolateForeground ? ' AI foreground isolation was used.' : ''}${coverageNote}`;
  engineStatus.dataset.outcome = 'success';
  // Keep the job in session storage so a refresh can reopen a finished result.
  sessionStorage.setItem(activeJobStorageKey, JSON.stringify({ id: job.id, endpoint: job.endpoint, completed: true }));
  activeJob = null;
  showToast('Dense reconstruction loaded in TruVue.');
}

async function reconnectReconstruction() {
  if (!activeJob || reconstructionRunning || (!hostedEngine && !engineKeyInput.value.trim())) return;
  reconstructionRunning = true;
  reconstructionProfile.disabled = true;
  reconstructButton.disabled = true;
  showProcessing('Reconnecting to reconstruction', 'Checking the saved job on the engine…', 'sparse');
  try {
    if (activeJob.maskReview) await reviewAndStart(activeJob, engineHeaders(), 0);
    else await finishReconstruction(activeJob, engineHeaders());
  } catch (error) {
    showReconstructionError(error);
  } finally {
    reconstructionRunning = false;
    overlay.classList.remove('show');
    updateReconstructionButton({ resetStatus: false });
  }
}

function showReconstructionError(error, { uploadInterrupted = false, uploadReleased = true } = {}) {
  console.error(error);
  const disconnected = error.name === 'TimeoutError'
    || (error instanceof TypeError && /fetch|network/i.test(error.message));
  let message = disconnected
    ? `The engine stopped responding during “${processingTitle.textContent}.” ` + (hostedEngine ? '' : ' Check that it is running and the URL is correct.')
    : error.message || 'Could not reconstruct this capture set.';
  if (activeJob && !message.includes('then reconnect')) {
    message += ' Click Reconnect to reconstruction when the engine is available.';
  } else if (uploadInterrupted) {
    message += ' Your selected photos are still here.';
    message += uploadReleased
      ? ' Click Reconstruct from photos to retry the upload.'
      : hostedEngine ? ' Try again when the reconstruction service becomes available.'
      : ' Check the engine connection. If it still reports a busy upload, restart the engine, update its URL and key, and retry.';
  }
  engineStatus.dataset.outcome = 'error';
  engineStatus.textContent = message;
  let title = 'Reconstruction failed';
  if (uploadInterrupted) title = 'Upload failed';
  else if (activeJob) title = 'Could not reconnect';
  else if (disconnected) title = 'Could not connect';
  showToast('', { error: true, title });
}

async function responseError(response) {
  try {
    const data = await response.json();
    return data.detail || `Reconstruction service error (${response.status}).`;
  } catch {
    return `Reconstruction service error (${response.status}).`;
  }
}

reconstructButton.addEventListener('click', () => {
  if (activeJob) reconnectReconstruction();
  else startReconstruction();
});
updateReconstructionButton();

function openResultPicker() { resultInput.click(); }
document.querySelector('#importResult').addEventListener('click', openResultPicker);
document.querySelector('#openSavedModel').addEventListener('click', () => {
  if (reconstructionRunning) {
    showToast('Wait for the current reconstruction to finish before opening a model.');
    return;
  }
  openResultPicker();
});
document.querySelector('#stageImport').addEventListener('click', openResultPicker);
resultInput.addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file && !reconstructionRunning && !activeJob && await loadResult(file)) rememberJob(null);
  else if (file && activeJob && !reconstructionRunning) await loadResult(file);
});

document.querySelector('#newScene').addEventListener('click', () => {
  if (reconstructionRunning || activeJob) {
    navigateTo('capture');
    showToast('Finish or reconnect to the current reconstruction first.');
    return;
  }
  if (files.length && !confirm('Start a new reconstruction and clear the current capture selection?')) return;
  if (files.length) document.querySelector('#clearFiles').click();
  navigateTo('capture');
});
const modes = ['reliability', 'photo', 'neutral'];
function syncModes() {
  for (const mode of modes) {
    const button = document.getElementById(mode + 'Mode');
    button.disabled = !currentCloud || (mode === 'photo' && !currentCloud.rgb)
      || (mode === 'reliability' && !currentCloud.scores);
    button.classList.toggle('selected', mode === colorMode);
    button.setAttribute('aria-pressed', String(mode === colorMode));
  }
  document.querySelector('#resetView').disabled = !currentCloud;
  const calibrateButton = document.querySelector('#calibrateScale');
  calibrateButton.disabled = !currentCloud;
  calibrateButton.textContent = calibratingScale
    ? 'Cancel calibration'
    : currentCloud?.scaleCalibration ? 'Clear calibration' : 'Calibrate scale';
  calibrateButton.title = calibratingScale
    ? 'Cancel scale calibration'
    : currentCloud?.scaleCalibration ? 'Return to the uncalibrated file scale' : 'Set real-world scale from a known measurement';
  const flipButton = document.querySelector('#flipScene');
  flipButton.disabled = !currentCloud;
  flipButton.classList.toggle('selected', sceneFlipped);
  flipButton.setAttribute('aria-pressed', String(sceneFlipped));
  for (const id of ['rotateLeft', 'rotateRight', 'rotateUp', 'rotateDown', 'zoomIn', 'zoomOut', 'resetOrientation']) {
    document.getElementById(id).disabled = !currentCloud;
  }
  stage.dataset.mode = colorMode;
  stage.dataset.loaded = String(Boolean(currentCloud));
  stage.dataset.scored = String(Boolean(currentCloud?.scores));
  pointSize.disabled = !currentCloud || displayMode === 'surface';
  if (clipSlider) clipSlider.disabled = !currentCloud || displayMode === 'surface';
  geometryMode.disabled = !currentCloud?.meshGeometry;
  geometryMode.value = displayMode;
  bandFilter.disabled = !currentCloud?.scores || displayMode === 'surface';
  document.querySelector('#downloadMesh').disabled = !currentCloud?.meshFile;
  const shotBtn = document.querySelector('#screenshotBtn');
  if (shotBtn) shotBtn.disabled = !currentCloud;
}

// Viewport background switcher
document.querySelectorAll('[data-bg-choice]').forEach(button => {
  button.addEventListener('click', () => {
    const choice = button.dataset.bgChoice;
    stage.dataset.bg = choice;
    document.querySelectorAll('[data-bg-choice]').forEach(btn => btn.classList.toggle('selected', btn === button));
    if (colorMode === 'neutral' && currentCloud) drawCloud();
  });
});

// Camera angle presets
const cameraAngles = {
  front: [0, 0],
  back: [Math.PI, 0],
  left: [-Math.PI / 2, 0],
  right: [Math.PI / 2, 0],
  top: [0, -Math.PI / 2 + 0.08],
  iso: [0.68, 0.42],
};
document.querySelectorAll('[data-preset]').forEach(button => {
  button.addEventListener('click', () => {
    if (!currentCloud) return;
    const angle = cameraAngles[button.dataset.preset];
    if (!angle) return;
    cloud.rotation.set(angle[1], angle[0], initialCloudRotation.z + (sceneFlipped ? Math.PI : 0));
    updateFocusedPivot();
    fitScene();
  });
});

// One-click PNG screenshot download of current 3D view
document.querySelector('#screenshotBtn')?.addEventListener('click', async () => {
  if (!currentCloud) return;
  try {
    renderer.render(scene, camera);
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const ctx = out.getContext('2d');
    const bgMap = { forest: '#101f19', slate: '#1a1f24', light: '#e9ece8' };
    ctx.fillStyle = bgMap[stage.dataset.bg] || '#101f19';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, 0, 0);
    const blob = await new Promise((resolve, reject) => out.toBlob(b => b ? resolve(b) : reject(new Error('Could not export image.')), 'image/png'));
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(currentCloud.name || 'truvue').replace(/[^a-z0-9_-]+/gi, '_')}_view.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('3D view saved as PNG.');
  } catch (error) {
    showToast(error.message || 'Could not save PNG screenshot.', { error: true });
  }
});

// Built-in procedural sample 3D model (works offline, zero network!)
function loadSampleModel() {
  const positions = [];
  const scores = [];
  const rgb = [];
  // Torus + raised collar ring simulating a mechanical/inspection object with color & reliability variation
  const pushPoint = (x, y, z, conf, r, g, b) => {
    positions.push(x, y, z);
    scores.push(clamp(conf));
    rgb.push(r, g, b);
  };
  for (let iu = 0; iu < 90; iu++) {
    const u = (iu / 90) * Math.PI * 2;
    for (let iv = 0; iv < 32; iv++) {
      const v = (iv / 32) * Math.PI * 2;
      const R = 1.65;
      const r = 0.56 + 0.06 * Math.sin(u * 6);
      const x = (R + r * Math.cos(v)) * Math.cos(u);
      const y = r * Math.sin(v);
      const z = (R + r * Math.cos(v)) * Math.sin(u);
      const conf = 0.2 + 0.78 * (0.55 + 0.45 * Math.sin(u * 2 + 0.6)) * (0.65 + 0.35 * Math.sin(v));
      const shade = 0.52 + 0.32 * (Math.sin(v) * 0.5 + 0.5);
      pushPoint(x, y, z, conf, 0.28 * shade + 0.15, 0.62 * shade + 0.1, 0.48 * shade + 0.12);
    }
  }
  // Base plinth points
  for (let ix = -14; ix <= 14; ix++) {
    for (let iz = -14; iz <= 14; iz++) {
      const x = ix * 0.16;
      const z = iz * 0.16;
      const dist = Math.hypot(x, z);
      if (dist > 2.25) continue;
      const conf = 0.32 + 0.6 * Math.max(0, 1 - dist / 2.6);
      pushPoint(x, -0.68, z, conf, 0.72, 0.74, 0.7);
    }
  }
  const colorAttr = {
    getX: i => rgb[i * 3],
    getY: i => rgb[i * 3 + 1],
    getZ: i => rgb[i * 3 + 2],
  };
  normalizePointData(positions, scores, 'confidence score', 'cm', 'Sample inspection ring', colorAttr);
  currentCloud.sourceIdentity = 'truvue-built-in-sample';
  currentCloud.sourceFile = null;
  titleTag.textContent = 'DEMO';
  titleTag.classList.remove('warning-tag');
  titleTag.classList.add('demo-pill');
  document.querySelector('#resultFileText').textContent = `${(currentCloud.positions.length / 3).toLocaleString()} points · cm · Built-in sample (demo)`;
  document.querySelector('#stageNote').querySelector('span:last-child').textContent = 'Built-in sample cloud for exploring TruVue controls offline. Not from real photos.';
  document.querySelector('#downloadCloud').disabled = true;
  document.querySelector('#downloadMesh').disabled = true;
  resetMeasurementSelection();
  renderInspection();
  navigateTo('review');
  requestAnimationFrame(() => { resize(); fitScene(); });
  showToast('Sample 3D model loaded. Try Reliability, Photo colors, presets, or Calibrate scale!');
}
document.querySelector('#stageSample')?.addEventListener('click', loadSampleModel);
document.querySelector('#trySampleHero')?.addEventListener('click', loadSampleModel);
document.querySelector('#guideTrySample')?.addEventListener('click', loadSampleModel);
for (const mode of modes) {
  document.getElementById(mode + 'Mode').addEventListener('click', () => {
    colorMode = mode;
    syncModes();
    drawCloud();
  });
}
geometryMode.addEventListener('change', () => {
  displayMode = geometryMode.value === 'surface' && currentCloud?.meshGeometry ? 'surface' : 'points';
  geometryMode.value = displayMode;
  syncModes();
  applyBandFilter();
  document.querySelector('#stageNote').querySelector('span:last-child').textContent = displayMode === 'surface'
    ? 'Inferred surface from the reconstructed points. It can bridge unsupported gaps; inspect the original points for measured coverage.'
    : currentCloud?.scoreKind === 'relative local support'
      ? 'Colors show relative local point-density support; this is not calibrated geometric accuracy.'
      : 'Original reconstructed points. No surface has been filled between them.';
});
document.querySelector('#resetView').addEventListener('click', fitScene);
const rotateStep = 0.16;
function updateFocusedPivot() {
  if (focusPointLocal) cloud.position.copy(focusPointLocal).applyQuaternion(cloud.quaternion).negate();
  updateScaleBar();
}
function rotateView(horizontal, vertical) {
  cloud.rotation.y += horizontal;
  cloud.rotation.x = clamp(cloud.rotation.x + vertical, -1.3, 1.3);
  updateFocusedPivot();
}
document.querySelector('#rotateLeft').addEventListener('click', () => rotateView(-rotateStep, 0));
document.querySelector('#rotateRight').addEventListener('click', () => rotateView(rotateStep, 0));
document.querySelector('#rotateUp').addEventListener('click', () => rotateView(0, -rotateStep));
document.querySelector('#rotateDown').addEventListener('click', () => rotateView(0, rotateStep));
document.querySelector('#zoomIn').addEventListener('click', () => zoomView(0.85));
document.querySelector('#zoomOut').addEventListener('click', () => zoomView(1.18));
document.querySelector('#resetOrientation').addEventListener('click', () => {
  focusPointLocal = null;
  sceneFlipped = false;
  cloud.position.set(0, 0, 0);
  cloud.rotation.copy(initialCloudRotation);
  camera.up.set(0, 1, 0);
  stage.dataset.focused = 'false';
  document.querySelector('#viewHint').textContent = 'Left-click to focus · right-drag to orbit · scroll to zoom';
  fitScene();
});
document.querySelector('#calibrateScale').addEventListener('click', event => {
  if (!currentCloud) return;
  resetMeasurementSelection();
  if (calibratingScale) {
    stopScaleCalibration();
    renderInspectionMarkers();
    return;
  }
  if (currentCloud.scaleCalibration) {
    const key = calibrationKey(currentCloud.sourceFile);
    if (key) {
      try { localStorage.removeItem(key); } catch { /* Clear the current view even if storage is unavailable. */ }
    }
    currentCloud.scale = currentCloud.baseScale;
    currentCloud.unit = currentCloud.baseUnit;
    currentCloud.scaleCalibration = null;
    syncModes();
    updateResultUI(currentCloud.name, currentCloud.positions.length / 3, currentCloud.unit, currentCloud.scoreKind);
    updateScaleBar();
    renderInspection();
    showToast('Scale returned to the file coordinates.');
    return;
  }
  if (displayMode === 'surface') {
    geometryMode.value = 'points';
    geometryMode.dispatchEvent(new Event('change'));
  }
  calibratingScale = true;
  calibrationPoints = [];
  event.currentTarget.classList.add('selected');
  event.currentTarget.setAttribute('aria-pressed', 'true');
  syncModes();
  renderInspectionMarkers();
  document.querySelector('#viewHint').textContent = 'Click one end of a known length, then click the other end';
  canvas.focus();
});
const calibrationDialog = document.querySelector('#calibrationDialog');
const calibrationForm = document.querySelector('#calibrationForm');
function stopScaleCalibration() {
  calibratingScale = false;
  calibrationPoints = [];
  const button = document.querySelector('#calibrateScale');
  button.classList.remove('selected');
  button.setAttribute('aria-pressed', 'false');
  syncModes();
  renderInspectionMarkers();
  document.querySelector('#viewHint').textContent = 'Left-click to focus · right-drag to orbit · scroll to zoom';
}
document.querySelector('#cancelCalibration').addEventListener('click', () => {
  calibrationDialog.close();
  stopScaleCalibration();
});
calibrationDialog.addEventListener('cancel', event => {
  event.preventDefault();
  calibrationDialog.close();
  stopScaleCalibration();
});
calibrationForm.addEventListener('submit', event => {
  event.preventDefault();
  const length = Number(document.querySelector('#calibrationDistance').value);
  const unit = document.querySelector('#calibrationUnit').value;
  const normalizedDistance = calibrationPoints[0]?.distanceTo(calibrationPoints[1]);
  if (!(length > 0) || !Number.isFinite(length) || !(normalizedDistance > 1e-8)) {
    document.querySelector('#calibrationError').textContent = 'Enter a positive distance and select two different points.';
    document.querySelector('#calibrationError').hidden = false;
    return;
  }
  const calibration = { length, unit, normalizedDistance };
  currentCloud.scale = length / normalizedDistance;
  currentCloud.unit = unit;
  currentCloud.scaleCalibration = calibration;
  const key = calibrationKey(currentCloud.sourceFile);
  if (key) {
    try { localStorage.setItem(key, JSON.stringify(calibration)); } catch { /* Calibration still applies for this open viewer. */ }
  }
  calibrationDialog.close();
  stopScaleCalibration();
  syncModes();
  updateResultUI(currentCloud.name, currentCloud.positions.length / 3, currentCloud.unit, currentCloud.scoreKind);
  updateScaleBar();
  renderInspection();
  showToast(`Scale calibrated from ${length} ${unit}.`);
});
document.querySelector('#flipScene').addEventListener('click', event => {
  if (!currentCloud) return;
  sceneFlipped = !sceneFlipped;
  cloud.rotateZ(Math.PI);
  updateFocusedPivot();
  event.currentTarget.classList.toggle('selected', sceneFlipped);
  event.currentTarget.setAttribute('aria-pressed', String(sceneFlipped));
});
syncModes();
function downloadSceneReport() {
  if (!currentCloud) return;
  const pointCount = currentCloud.positions.length / 3;
  let bands = null;
  if (currentCloud.scores) {
    const counts = [0, 0, 0];
    for (const score of currentCloud.scores) counts[reliabilityBand(score)]++;
    bands = {
      lower: { points: counts[0], percent: pointCount ? Math.round(counts[0] / pointCount * 100) : 0 },
      middle: { points: counts[1], percent: pointCount ? Math.round(counts[1] / pointCount * 100) : 0 },
      higher: { points: counts[2], percent: pointCount ? Math.round(counts[2] / pointCount * 100) : 0 },
    };
  }
  const report = {
    report: 'TruVue scene review',
    generatedAt: new Date().toISOString(),
    sourceFile: currentCloud.name,
    displayedPointCount: pointCount,
    coordinateUnit: currentCloud.unit,
    scaleCalibration: currentCloud.scaleCalibration || null,
    reliabilityType: currentCloud.scoreKind || null,
    ...(currentCloud.reconstruction ? { reconstruction: currentCloud.reconstruction } : {}),
    reliabilityBands: bands,
    view: {
      colorMode,
      representation: displayMode === 'surface' ? 'inferred surface mesh' : 'original points',
      reliabilityBand: ['lower', 'middle', 'higher'][bandFilter.value] ?? 'all',
      visiblePointCount: pointObject?.geometry.index?.count ?? pointCount,
    },
    stagedCaptureCount: files.length,
    notes: [
      'Reliability bands are relative rankings derived from the values supplied in the imported file, not calibrated probabilities.',
      ...(currentCloud.scaleCalibration ? [`Scale calibrated from a known ${currentCloud.scaleCalibration.length} ${currentCloud.scaleCalibration.unit} reference; result accuracy also depends on reconstruction quality and endpoint selection.`] : ['Scale is in uncalibrated file coordinates.']),
      'Reliability band totals describe the points loaded in the viewer; very large clouds may be sampled for smooth display. The original PLY remains available to save.',
      ...(displayMode === 'surface' ? ['The surface mesh is inferred from the original points and may bridge areas without photo-supported measurements.'] : []),
    ],
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName = (currentCloud.name || 'scene').replace(/[^a-z0-9_-]+/gi, '_');
  link.href = url;
  link.download = safeName + '_truvue_report.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Scene report downloaded.');
}

document.querySelector('#downloadReport').addEventListener('click', downloadSceneReport);
document.querySelector('#resultVersion').addEventListener('change', async event => {
  const selector = event.currentTarget;
  const targetValue = selector.value;
  const version = targetValue === 'previous' ? previousResultVersion : latestResultVersion;
  if (!version?.file) return;
  try {
    if (!await loadResult(version.file)) {
      selector.value = targetValue === 'previous' ? 'latest' : 'previous';
      return;
    }
    if (version.meshFile) await attachSurfaceMesh(version.meshFile);
    currentCloud.reconstruction = version.reconstruction;
    restoreInspection(version.inspection);
    if (version === previousResultVersion) {
      document.querySelector('#stageNote').querySelector('span:last-child').textContent = 'Earlier 3D result restored. Your newer reconstruction remains available in the result version selector.';
    }
  } catch (error) {
    selector.value = targetValue === 'previous' ? 'latest' : 'previous';
    showToast(error.message || 'Could not restore that 3D result.', { error: true, title: 'Could not switch result' });
  }
});
document.querySelector('#downloadCloud').addEventListener('click', () => {
  const file = currentCloud?.sourceFile;
  if (!file) return;
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.querySelector('#downloadMesh').addEventListener('click', () => {
  const file = currentCloud?.meshFile;
  if (!file) return;
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.querySelector('#clearResult').addEventListener('click', () => {
  if (!activeJob) rememberJob(null);
  previousResultVersion = null;
  latestResultVersion = null;
  document.querySelector('#resultVersionControl').hidden = true;
  currentCloud = null;
  resetMeasurementSelection();
  renderInspection();
  bandFilter.value = 'all';
  bandFilter.disabled = true;
  colorMode = "reliability";
  displayMode = 'points';
  geometryMode.value = 'points';
  syncModes();
  disposeCloud();
  document.querySelector('#emptyView').classList.remove('hidden');
  document.querySelector('#mappedPoints').textContent = '0';
  updateReliabilitySummary(null, 0);
  document.querySelector('#sceneTitle').firstChild.textContent = 'Scene viewer ';
  titleTag.textContent = '';
  titleTag.classList.remove('warning-tag');
  document.querySelector('#resultFileText').textContent = 'No output file loaded';
  document.querySelector('#resultFile').classList.remove('loaded');
  document.querySelector('#clearResult').disabled = true;
  document.querySelector('#downloadReport').disabled = true;
  document.querySelector('#downloadCloud').disabled = true;
  document.querySelector('#downloadMesh').disabled = true;
  document.querySelector('#stageNote').querySelector('span:last-child').textContent = '';
  document.querySelector('#inspectionStatus').textContent = '';
  drawCloud();
});

const reviewPanel = document.querySelector('#review');
const focusButton = document.querySelector('#focusView');

function setViewerExpanded(expanded) {
  reviewPanel.classList.toggle('expanded', expanded);
  document.body.classList.toggle('viewer-expanded', expanded);
  for (const element of document.querySelectorAll('.topbar, .page-heading, .right-column')) {
    element.inert = expanded;
  }
  focusButton.textContent = expanded ? 'Exit expanded' : 'Expand';
  focusButton.setAttribute('aria-pressed', String(expanded));
}

focusButton.addEventListener('click', () => {
  setViewerExpanded(!reviewPanel.classList.contains('expanded'));
});
document.addEventListener('keydown', event => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (event.key === 'Escape' && reviewPanel.classList.contains('expanded')) {
    setViewerExpanded(false);
    focusButton.focus();
    return;
  }
  // Keyboard shortcuts inside AI Mask Editor
  if (maskReviewDialog.open && maskReviewState) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault(); undoMask(); return;
    }
    if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'y' || (event.shiftKey && event.key.toLowerCase() === 'z'))) {
      event.preventDefault(); redoMask(); return;
    }
    if (inInput) return;
    if (event.key.toLowerCase() === 'k' || event.key.toLowerCase() === 'b') { setMaskBrushMode('keep'); return; }
    if (event.key.toLowerCase() === 'r' || event.key.toLowerCase() === 'e') { setMaskBrushMode('remove'); return; }
    if (event.key === '[') { maskBrushSize.value = String(Math.max(6, Number(maskBrushSize.value) - 6)); if (maskSizeValue) maskSizeValue.textContent = maskBrushSize.value; return; }
    if (event.key === ']') { maskBrushSize.value = String(Math.min(120, Number(maskBrushSize.value) + 6)); if (maskSizeValue) maskSizeValue.textContent = maskBrushSize.value; return; }
    if (event.key === 'ArrowLeft') { document.querySelector('#maskPrevious')?.click(); return; }
    if (event.key === 'ArrowRight') { document.querySelector('#maskNext')?.click(); return; }
    return;
  }
  if (!inInput && event.key === '?') {
    const dlg = document.querySelector('#shortcutsDialog');
    if (dlg) { if (dlg.open) dlg.close(); else dlg.showModal(); }
  }
});

// Touch pinch-to-zoom support on 3D canvas
const activeTouches = new Map();
let lastPinchDist = null;
canvas.addEventListener('dblclick', () => {
  if (!currentCloud || calibratingScale || measuringDistance) return;
  focusPointLocal = null;
  cloud.position.set(0, 0, 0);
  stage.dataset.focused = 'false';
  updateScaleBar();
  document.querySelector('#viewHint').textContent = 'Focus reset to scene center · click any point to focus';
});
canvas.addEventListener('contextmenu', event => {
  if (currentCloud) event.preventDefault();
});
canvas.addEventListener('pointerdown', event => {
  if (!currentCloud) return;
  if (event.pointerType === 'touch') {
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activeTouches.size === 2) {
      const [a, b] = [...activeTouches.values()];
      lastPinchDist = Math.hypot(b.x - a.x, b.y - a.y);
      drag = null;
      return;
    }
  }
  if (drag || ![0, 2].includes(event.button)) return;
  if (event.button === 2) event.preventDefault();
  drag = { pointerId: event.pointerId, button: event.button, x: event.clientX, y: event.clientY, rx: cloud.rotation.x, ry: cloud.rotation.y, moved: false };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (event.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activeTouches.size === 2 && lastPinchDist !== null) {
      const [a, b] = [...activeTouches.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      if (dist > 0 && lastPinchDist > 0) zoomView(clamp(lastPinchDist / dist, 0.85, 1.18));
      lastPinchDist = dist;
      return;
    }
  }
  if (!drag || event.pointerId !== drag.pointerId || !currentCloud) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (Math.hypot(dx, dy) > 4) drag.moved = true;
  if (!drag.moved) return;
  cloud.rotation.y = drag.ry + dx * 0.0055;
  cloud.rotation.x = clamp(drag.rx + dy * 0.0055, -1.3, 1.3);
  updateFocusedPivot();
  stage.classList.toggle('is-dragging', drag.moved);
});
function focusPointAt(event) {
  if (!currentCloud) return;
  resize();
  cloud.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const canvasRect = canvas.getBoundingClientRect();
  const pointerX = Number.isFinite(event.clientX) ? event.clientX - canvasRect.left : event.offsetX;
  const pointerY = Number.isFinite(event.clientY) ? event.clientY - canvasRect.top : event.offsetY;
  const { positions, scores } = currentCloud;
  const filterBand = scores && bandFilter.value !== 'all' ? Number(bandFilter.value) : null;
  const projected = new THREE.Vector3();
  let nearestIndex = -1, nearestDistance = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    if (filterBand !== null && reliabilityBand(scores[i / 3]) !== filterBand) continue;
    projected.fromArray(positions, i).applyQuaternion(cloud.quaternion).add(cloud.position).project(camera);
    if (projected.z < -1 || projected.z > 1) continue;
    const dx = (projected.x + 1) * 0.5 * canvas.clientWidth - pointerX;
    const dy = (1 - projected.y) * 0.5 * canvas.clientHeight - pointerY;
    const distance = dx * dx + dy * dy;
    if (distance < nearestDistance) { nearestDistance = distance; nearestIndex = i; }
  }
  if (nearestIndex < 0 || nearestDistance > 48 * 48) return;
  if (calibratingScale) {
    const picked = new THREE.Vector3().fromArray(positions, nearestIndex);
    if (calibrationPoints.length === 1 && calibrationPoints[0].distanceTo(picked) < 1e-8) {
      document.querySelector('#viewHint').textContent = 'Choose a different point for the second end';
      return;
    }
    calibrationPoints.push(picked);
    renderInspectionMarkers();
    if (calibrationPoints.length === 1) {
      document.querySelector('#viewHint').textContent = 'First point selected · click the other end of the measured length';
    } else {
      calibratingScale = false;
      document.querySelector('#calibrateScale').classList.remove('selected');
      document.querySelector('#calibrateScale').setAttribute('aria-pressed', 'false');
      syncModes();
      document.querySelector('#viewHint').textContent = 'Enter the real measured distance to set the scale bar';
      document.querySelector('#calibrationError').hidden = true;
      document.querySelector('#calibrationDialog').showModal();
      document.querySelector('#calibrationDistance').focus();
    }
    return;
  }
  if (measuringDistance) {
    selectMeasurementPoint(new THREE.Vector3().fromArray(positions, nearestIndex));
    return;
  }
  focusPointLocal = new THREE.Vector3().fromArray(positions, nearestIndex);
  updateFocusedPivot();
  stage.dataset.focused = 'true';
  document.querySelector('#viewHint').textContent = 'Focused point · click or scroll over another point to refocus';
}
canvas.addEventListener('pointerup', event => {
  if (event.pointerType === 'touch') {
    activeTouches.delete(event.pointerId);
    if (activeTouches.size < 2) lastPinchDist = null;
  }
  if (!drag || event.pointerId !== drag.pointerId) return;
  const clicked = drag.button === 0 && !drag.moved;
  drag = null;
  stage.classList.remove('is-dragging');
  if (clicked) focusPointAt(event);
});
canvas.addEventListener('pointercancel', event => {
  activeTouches.delete(event.pointerId);
  if (activeTouches.size < 2) lastPinchDist = null;
  drag = null;
  stage.classList.remove('is-dragging');
});
canvas.addEventListener('lostpointercapture', () => { drag = null; stage.classList.remove('is-dragging'); });
function zoomView(factor) {
  camera.position.z = clamp(camera.position.z * factor, 0.25, 80);
  updateScaleBar();
}

function measurementLength(measurement) {
  if (!currentCloud?.scaleCalibration) return null;
  return new THREE.Vector3().fromArray(measurement.start)
    .distanceTo(new THREE.Vector3().fromArray(measurement.end)) * currentCloud.scale;
}

function measurementText(measurement) {
  const length = measurementLength(measurement);
  return length === null ? 'Scale not calibrated' : length.toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' ' + currentCloud.unit;
}

function renderInspectionMarkers() {
  for (const object of [...inspectionGroup.children]) {
    inspectionGroup.remove(object);
    object.geometry.dispose();
    object.material.dispose();
  }
  if (!currentCloud) return;
  function marker(point, color = 0xffd166) {
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8),
      new THREE.MeshBasicMaterial({ color, depthTest: false }));
    sphere.position.fromArray(point);
    sphere.renderOrder = 10;
    inspectionGroup.add(sphere);
  }
  for (const measurement of currentCloud.inspection.measurements) {
    marker(measurement.start);
    marker(measurement.end);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3().fromArray(measurement.start), new THREE.Vector3().fromArray(measurement.end),
    ]), new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false }));
    line.renderOrder = 9;
    inspectionGroup.add(line);
  }
  if (measurementPoints.length) marker(measurementPoints[0].toArray());
  for (const point of calibrationPoints) marker(point.toArray(), 0x77e2a8);
  if (calibrationPoints.length === 2) {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(calibrationPoints),
      new THREE.LineBasicMaterial({ color: 0x77e2a8, depthTest: false }));
    line.renderOrder = 9;
    inspectionGroup.add(line);
  }
}

function draftInspectionKey() {
  return currentCloud?.sourceIdentity ? `truvue-draft-inspection:${currentCloud.sourceIdentity}` : '';
}

function saveDraftInspection() {
  const key = draftInspectionKey();
  if (!key || !currentCloud) return;
  try {
    localStorage.setItem(key, JSON.stringify({
      measurements: currentCloud.inspection.measurements || [],
      notes: currentCloud.inspection.notes || '',
    }));
    const hint = document.querySelector('#autosaveHint');
    if (hint) hint.textContent = '· Draft auto-saved';
  } catch { /* Ignore storage quota errors. */ }
}

function restoreDraftInspection() {
  const key = draftInspectionKey();
  if (!key || !currentCloud) return;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (!saved) return;
    if (Array.isArray(saved.measurements) && !currentCloud.inspection.measurements.length) {
      currentCloud.inspection.measurements = saved.measurements;
    }
    if (typeof saved.notes === 'string' && !currentCloud.inspection.notes) {
      currentCloud.inspection.notes = saved.notes;
    }
  } catch { /* Ignore corrupt draft. */ }
}

function resetMeasurementSelection() {
  measuringDistance = false;
  measurementPoints = [];
  document.querySelector('#measureDistance').textContent = 'Measure distance';
  document.querySelector('#measureDistance').setAttribute('aria-pressed', 'false');
  if (!calibratingScale) document.querySelector('#viewHint').textContent = 'Left-click to focus · right-drag to orbit · scroll to zoom';
}

let snapshotUrls = [];
function renderInspection() {
  snapshotUrls.forEach(url => URL.revokeObjectURL(url));
  snapshotUrls = [];
  const inspection = currentCloud?.inspection;
  const calibrated = Boolean(currentCloud?.scaleCalibration);
  document.querySelector('#measureDistance').disabled = !calibrated;
  document.querySelector('#captureView').disabled = !currentCloud;
  document.querySelector('#inspectionNotes').disabled = !currentCloud;
  document.querySelector('#inspectionNotes').value = inspection?.notes || '';
  document.querySelector('#saveInspection').disabled = !currentCloud || !activeCaseId;
  document.querySelector('#caseReport').disabled = !currentCloud || !activeCaseId;
  document.querySelector('#measurementHelp').textContent = !currentCloud
    ? 'Load a result and calibrate its scale to measure distances.'
    : !calibrated ? 'Calibrate the scale using a known length before measuring.'
    : 'Select two points on the original cloud to measure their straight-line distance.';
  const list = document.querySelector('#measurementList');
  list.replaceChildren();
  (inspection?.measurements || []).forEach((measurement, index) => {
    const row = document.createElement('div');
    row.className = 'inspection-row';
    const text = document.createElement('button');
    text.type = 'button';
    text.className = 'text-button';
    text.style.textAlign = 'left';
    text.style.flex = '1';
    text.title = 'Click to focus 3D view on this measurement';
    text.textContent = measurement.label + ' · ' + measurementText(measurement) + (measurement.note ? ' · ' + measurement.note : '');
    text.addEventListener('click', () => {
      if (!currentCloud) return;
      const mid = new THREE.Vector3(
        (measurement.start[0] + measurement.end[0]) / 2,
        (measurement.start[1] + measurement.end[1]) / 2,
        (measurement.start[2] + measurement.end[2]) / 2,
      );
      focusPointLocal = mid;
      updateFocusedPivot();
      stage.dataset.focused = 'true';
      document.querySelector('#viewHint').textContent = `Focused on "${measurement.label}" · double-click canvas to reset focus`;
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => {
      inspection.measurements.splice(index, 1);
      saveDraftInspection();
      renderInspection();
    });
    row.append(text, remove);
    list.append(row);
  });
  const snapshots = document.querySelector('#snapshotList');
  snapshots.replaceChildren();
  (inspection?.snapshots || []).forEach((snapshot, index) => {
    const row = document.createElement('div');
    row.className = 'inspection-row snapshot-row';
    if (snapshot instanceof Blob) {
      const thumb = document.createElement('img');
      thumb.className = 'snapshot-thumb';
      thumb.alt = 'Captured view ' + (index + 1);
      const url = URL.createObjectURL(snapshot);
      snapshotUrls.push(url);
      thumb.src = url;
      row.append(thumb);
    }
    const label = document.createElement('span');
    label.className = 'snapshot-meta';
    label.textContent = 'Captured view ' + (index + 1);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => { inspection.snapshots.splice(index, 1); renderInspection(); });
    row.append(label, remove);
    snapshots.append(row);
  });
  renderInspectionMarkers();
}

function selectMeasurementPoint(point) {
  if (measurementPoints.length && measurementPoints[0].distanceTo(point) < 1e-8) {
    document.querySelector('#viewHint').textContent = 'Choose a different point for the second end';
    return;
  }
  measurementPoints.push(point);
  renderInspectionMarkers();
  if (measurementPoints.length === 1) {
    document.querySelector('#viewHint').textContent = 'First point selected · click the second point';
    return;
  }
  const measurement = { start: measurementPoints[0].toArray(), end: measurementPoints[1].toArray() };
  document.querySelector('#measurementValue').textContent = measurementText(measurement);
  document.querySelector('#measurementDialog').showModal();
  document.querySelector('#measurementLabel').focus();
}

document.querySelector('#measureDistance').addEventListener('click', () => {
  if (!currentCloud?.scaleCalibration) return;
  if (measuringDistance) { resetMeasurementSelection(); renderInspectionMarkers(); return; }
  if (calibratingScale) stopScaleCalibration();
  if (displayMode === 'surface') {
    geometryMode.value = 'points';
    geometryMode.dispatchEvent(new Event('change'));
  }
  measuringDistance = true;
  document.querySelector('#measureDistance').textContent = 'Cancel measurement';
  document.querySelector('#measureDistance').setAttribute('aria-pressed', 'true');
  document.querySelector('#viewHint').textContent = 'Click the first point of the distance';
  canvas.focus();
});
const measurementDialog = document.querySelector('#measurementDialog');
function closeMeasurement() {
  measurementDialog.close();
  document.querySelector('#measurementForm').reset();
  resetMeasurementSelection();
  renderInspectionMarkers();
}
document.querySelector('#cancelMeasurement').addEventListener('click', closeMeasurement);
measurementDialog.addEventListener('cancel', event => { event.preventDefault(); closeMeasurement(); });
document.querySelector('#measurementForm').addEventListener('submit', event => {
  event.preventDefault();
  const label = document.querySelector('#measurementLabel').value.trim();
  if (!currentCloud || measurementPoints.length !== 2 || !label) return;
  if (measurementPoints[0].distanceTo(measurementPoints[1]) < 1e-8) return;
  currentCloud.inspection.measurements.push({
    start: measurementPoints[0].toArray(), end: measurementPoints[1].toArray(),
    label, note: document.querySelector('#measurementNote').value.trim(),
  });
  saveDraftInspection();
  closeMeasurement();
  renderInspection();
});
document.querySelector('#inspectionNotes').addEventListener('input', event => {
  if (currentCloud) {
    currentCloud.inspection.notes = event.target.value;
    saveDraftInspection();
  }
});
function captureInspectionImage() {
  renderer.render(scene, camera);
  const image = document.createElement('canvas');
  image.width = canvas.width;
  image.height = canvas.height;
  const context = image.getContext('2d');
  context.fillStyle = '#101f19';
  context.fillRect(0, 0, image.width, image.height);
  context.drawImage(canvas, 0, 0);
  return new Promise((resolve, reject) => image.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not capture the viewer.')), 'image/png'));
}
document.querySelector('#captureView').addEventListener('click', async () => {
  const target = currentCloud;
  if (!target) return;
  try {
    const image = await captureInspectionImage();
    if (currentCloud !== target) return;
    target.inspection.snapshots.push(image);
    renderInspection();
    document.querySelector('#inspectionStatus').textContent = 'View captured. Save the inspection to keep it with the case.';
  } catch (error) { document.querySelector('#inspectionStatus').textContent = error.message; }
});

function inspectionMessage(message) {
  document.querySelector('#inspectionStatus').textContent = message;
}
document.querySelector('#saveInspection').addEventListener('click', async () => {
  try {
    await saveOpenCase({ includeResult: true });
    inspectionMessage('Inspection saved to the open case.');
  } catch (error) { inspectionMessage(error.message || 'Could not save the inspection.'); }
});

function imageDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read a captured view.'));
    reader.readAsDataURL(blob);
  });
}
document.querySelector('#caseReport').addEventListener('click', async () => {
  if (!currentCloud || !activeCaseId) return;
  try {
    if (!currentCloud.inspection.snapshots.length) currentCloud.inspection.snapshots.push(await captureInspectionImage());
    await saveOpenCase({ includeResult: true });
    const record = await caseDatabaseAction('get', activeCaseId);
    const inspection = currentCloud.inspection;
    const images = await Promise.all(inspection.snapshots.map(imageDataUrl));
    const escape = value => escapeHtml(String(value ?? ''));
    const measurements = inspection.measurements.map(item =>
      '<tr><td>' + escape(item.label) + '</td><td>' + escape(measurementText(item)) + '</td><td>' + escape(item.note) + '</td></tr>').join('');
    const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>TruVue case report</title>' +
      '<style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:0 20px;color:#192c24}h1,h2{color:#17392d}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccd6cc;padding:8px;text-align:left}img{max-width:100%;height:auto}figure{margin:20px 0;break-inside:avoid}p{white-space:pre-wrap}@media print{body{margin:0}}</style>' +
      '<h1>TruVue case report</h1><p>Case: ' + escape(record.name) + '\nReference: ' + escape(record.reference || '—') +
      '\nCase date: ' + escape(record.date) + '\nGenerated: ' + escape(new Date().toISOString()) +
      '\nResult: ' + escape(currentCloud.name) +
      (currentCloud.reconstruction?.mode ? '\nReconstruction mode: ' + escape(currentCloud.reconstruction.mode) : '') +
      '</p><h2>Scale</h2><p>' +
      escape(currentCloud.scaleCalibration ? 'Calibrated using a known ' + currentCloud.scaleCalibration.length + ' ' + currentCloud.unit + ' length.' : 'Uncalibrated. Distance measurements are unavailable.') +
      '</p><h2>Measurements</h2>' + (measurements ? '<table><tr><th>Label</th><th>Distance</th><th>Note</th></tr>' + measurements + '</table>' : '<p>No measurements recorded.</p>') +
      '<h2>Inspection notes</h2><p>' + escape(inspection.notes || 'No notes recorded.') + '</p><h2>Captured views</h2>' +
      images.map((url, index) => '<figure><img alt="Captured view ' + (index + 1) + '" src="' + url + '"><figcaption>View ' + (index + 1) + '</figcaption></figure>').join('') +
      '<p>Distances are straight-line estimates from the reconstructed model. Their accuracy depends on reconstruction quality and scale calibration.</p></html>';
    const printWin = window.open('', '_blank');
    if (printWin) {
      printWin.document.open();
      printWin.document.write(html + '<script>window.addEventListener("load", () => setTimeout(() => window.print(), 250));</script>');
      printWin.document.close();
      inspectionMessage('Print-ready PDF report opened. Choose "Save as PDF" in the print dialog.');
    } else {
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = record.name.replace(/[^a-z0-9_-]+/gi, '_') + '-report.html';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      inspectionMessage('Case report downloaded. Open it in your browser to print or save as PDF.');
    }
    recordActivity(`Generated report for "${record.name}"`);
  } catch (error) { inspectionMessage(error.message || 'Could not create the report.'); }
});

canvas.addEventListener('keydown', event => {
  if (!currentCloud) return;
  switch (event.key) {
    case 'ArrowLeft': rotateView(-0.12, 0); break;
    case 'ArrowRight': rotateView(0.12, 0); break;
    case 'ArrowUp': rotateView(0, -0.12); break;
    case 'ArrowDown': rotateView(0, 0.12); break;
    case '+':
    case '=': zoomView(0.9); break;
    case '-': zoomView(1.1); break;
    default: return;
  }
  event.preventDefault();
});

canvas.addEventListener('wheel', event => {
  if (!currentCloud) return;
  event.preventDefault();
  if (!calibratingScale && !measuringDistance) focusPointAt(event);
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
  zoomView(Math.exp(clamp(event.deltaY * unit * 0.001, -0.35, 0.35)));
}, { passive: false });

resize();

// Cases are stored in the browser database, including the actual file contents.
let activeCaseId = null;
let caseRecords = [];
const caseStatus = document.querySelector('#caseStatus');
const caseForm = document.querySelector('#caseForm');
const caseList = document.querySelector('#caseList');
const caseVersions = document.querySelector('#caseVersions');
const saveCaseButton = document.querySelector('#saveCase');

function openCaseDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('Browser storage is unavailable.'));
    const request = indexedDB.open(accountUser ? 'truvue-cases-' + accountUser.id : 'truvue-cases', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('cases', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other TruVue tabs and retry.'));
  });
}

async function caseDatabaseAction(action, value, restored = false) {
  const owner = accountUser;
  const pending = owner && action === 'put' && !restored;
  if (pending) value.syncRevision = globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random();
  const db = await openCaseDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('cases', ['put', 'delete'].includes(action) ? 'readwrite' : 'readonly');
    const store = transaction.objectStore('cases');
    const request = action === 'put' ? store.put(value) : action === 'delete' ? store.delete(value) : action === 'get' ? store.get(value) : store.getAll();
    let result;
    request.onsuccess = () => { result = request.result; };
    transaction.oncomplete = () => {
      db.close();
      resolve(result);
      if (pending && owner === accountUser) queueCaseSync(value.id);
    };
    transaction.onerror = () => { db.close(); reject(transaction.error || request.error); };
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('Storage operation canceled.')); };
  });
}

function caseMessage(message, error = false) {
  caseStatus.textContent = message;
  caseStatus.style.color = error ? 'var(--danger)' : 'var(--muted)';
}

function renderCases() {
  const query = document.querySelector('#caseSearch').value.trim().toLowerCase();
  const sortMode = document.querySelector('#caseSort')?.value || 'recent';
  const matching = caseRecords
    .filter(item => (item.name + ' ' + item.reference).toLowerCase().includes(query))
    .sort((a, b) => sortMode === 'name'
      ? a.name.localeCompare(b.name)
      : sortMode === 'date'
        ? (b.date || '').localeCompare(a.date || '')
        : (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const localStat = document.querySelector('#statLocalCount');
  if (localStat) localStat.textContent = String(caseRecords.length);
  caseList.replaceChildren();
  if (!matching.length) {
    const note = document.createElement('div');
    note.className = 'case-empty';
    note.textContent = query ? 'No cases match your search.' : 'No saved cases yet. Create a case to organize captures, versions, and reports.';
    caseList.append(note);
  }
  for (const item of matching) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'view-tool case-item' + (item.id === activeCaseId ? ' selected' : '');
    button.setAttribute('aria-pressed', String(item.id === activeCaseId));
    const title = document.createElement('b');
    title.textContent = item.name;
    const detail = document.createElement('small');
    const resultCount = item.versions.length;
    detail.textContent = [item.reference, item.date, accountUser && syncLabel(item), `${resultCount} result${resultCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    button.append(title, detail);
    button.addEventListener('click', () => openSavedCase(item.id));
    caseList.append(button);
  }
  const active = caseRecords.find(item => item.id === activeCaseId);
  document.querySelector('#activeCaseLabel').textContent = active ? 'Open case · ' + active.name : 'No case open';
  const renameBtn = document.querySelector('#renameCase');
  if (renameBtn) renameBtn.hidden = !active;
  document.querySelector('#captureCaseLabel').textContent = active ? 'Saving to case · ' + active.name : 'No case selected · results can be saved without a case';
  const dashNote = document.querySelector('#dashActiveCaseNote');
  if (dashNote) dashNote.textContent = active
    ? `Open case "${active.name}" · ${syncLabel(active)}`
    : 'Saved changes sync automatically. Open a case to retry a failed upload.';
  saveCaseButton.disabled = !active;
  document.querySelector('#caseReconstruct').disabled = !active;
  document.querySelector('#exportCase').disabled = !active;
  document.querySelector('#deleteCase').disabled = !active;
  document.querySelector('#uploadCloudCase').disabled = !active;
  renderInspection();
  renderDashboard();
  caseVersions.replaceChildren();
  const detailCard = document.querySelector('#caseDetailCard');
  const detailGrid = document.querySelector('#caseDetailGrid');
  if (detailCard && detailGrid) {
    detailCard.hidden = !active;
    if (active) {
      detailGrid.innerHTML = `
        <div><span>Case</span><b>${escapeHtml(active.name)}</b></div>
        <div><span>Reference</span><b>${escapeHtml(active.reference || '—')}</b></div>
        <div><span>Date</span><b>${escapeHtml(active.date || '—')}</b></div>
        <div><span>Captures / Results</span><b>${(active.captures || []).length} photos · ${(active.versions || []).length} results</b></div>
      `;
    }
  }
  document.querySelector('#syncAccountCase').disabled = !active;
  if (active) {
    for (const version of [...active.versions].reverse()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'view-tool';
      button.textContent = 'Open ' + version.label;
      button.addEventListener('click', () => openCaseVersion(version));
      caseVersions.append(button);
    }
  }
}

document.querySelector('#caseSort')?.addEventListener('change', renderCases);
document.querySelector('#renameCase')?.addEventListener('click', async () => {
  const active = caseRecords.find(item => item.id === activeCaseId);
  if (!active) return;
  const nextName = prompt('Rename this case:', active.name)?.trim();
  if (!nextName || nextName === active.name) return;
  try {
    const record = await caseDatabaseAction('get', active.id);
    if (!record) return;
    record.name = nextName.slice(0, 120);
    record.updatedAt = new Date().toISOString();
    await caseDatabaseAction('put', record);
    await refreshCases();
    caseMessage(`Case renamed to "${record.name}".`);
  } catch (error) {
    caseMessage(error.message || 'Could not rename the case.', true);
  }
});

async function refreshCases() {
  const owner = accountUser;
  const rows = await caseDatabaseAction('all');
  if (owner !== accountUser) return;
  caseRecords = rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  renderCases();
}

function storedCaptures() {
  const videos = new Map();
  const captures = files.map(item => {
    let videoId;
    if (item.sourceVideoFile) {
      const video = item.sourceVideoFile;
      videoId = [video.name, video.size, video.lastModified].join('|');
      videos.set(videoId, video);
    }
    return {
      file: item.file, name: item.name, type: item.type, size: item.size,
      captureSource: item.captureSource || 'photo', sourceVideo: item.sourceVideo,
      frameTimeSeconds: item.frameTimeSeconds, selectionSharpness: item.selectionSharpness,
      selectionMethod: item.selectionMethod, videoId,
    };
  });
  return { captures, videos: [...videos.entries()] };
}

async function saveOpenCase({ includeResult = false, automatic = false } = {}) {
  if (!activeCaseId) return;
  const record = await caseDatabaseAction('get', activeCaseId);
  if (!record) throw new Error('This case is no longer available.');
  if (files.length || !automatic) Object.assign(record, storedCaptures());
  if (includeResult && currentCloud?.sourceFile) {
    const identity = currentCloud.sourceIdentity || await fingerprintFile(currentCloud.sourceFile);
    const existing = record.versions.find(version => version.identity === identity);
    const inspection = {
      measurements: currentCloud.inspection.measurements,
      notes: currentCloud.inspection.notes,
      snapshots: currentCloud.inspection.snapshots,
      scaleCalibration: currentCloud.scaleCalibration,
    };
    if (existing) {
      existing.inspection = inspection;
    } else {
      record.versions.push({
        identity, label: 'result ' + (record.versions.length + 1),
        savedAt: new Date().toISOString(), file: currentCloud.sourceFile,
        meshFile: currentCloud.meshFile || null, reconstruction: currentCloud.reconstruction || null, inspection,
      });
    }
  }
  record.updatedAt = new Date().toISOString();
  await caseDatabaseAction('put', record);
  await refreshCases();
  caseMessage('Saved in this browser.');
}

async function openCaseVersion(version) {
  if (reconstructionRunning) return caseMessage('Wait for reconstruction to finish first.', true);
  try {
    const file = new File([version.file], version.file.name || 'saved-result.ply', { type: version.file.type });
    if (!await loadResult(file)) return;
    if (version.meshFile) await attachSurfaceMesh(version.meshFile);
    currentCloud.reconstruction = version.reconstruction;
    restoreInspection(version.inspection);
    caseMessage('Saved result opened.');
    navigateTo('review');
  } catch (error) { caseMessage(error.message || 'Could not open the saved result.', true); }
}

function restoreInspection(saved) {
  if (!currentCloud || !saved) return;
  currentCloud.inspection = {
    measurements: saved.measurements || [], notes: saved.notes || '', snapshots: saved.snapshots || [],
  };
  const calibration = saved.scaleCalibration;
  if (calibration?.length > 0 && calibration.normalizedDistance > 0 && calibration.unit) {
    currentCloud.scaleCalibration = calibration;
    currentCloud.scale = calibration.length / calibration.normalizedDistance;
    currentCloud.unit = calibration.unit;
  } else {
    currentCloud.scaleCalibration = null;
    currentCloud.scale = currentCloud.baseScale;
    currentCloud.unit = currentCloud.baseUnit;
  }
  syncModes();
  updateResultUI(currentCloud.name, currentCloud.positions.length / 3, currentCloud.unit, currentCloud.scoreKind);
  updateScaleBar();
  renderInspection();
}

async function openSavedCase(id) {
  if (reconstructionRunning) return caseMessage('Wait for reconstruction to finish first.', true);
  if (files.length && !confirm('Opening this case replaces the current capture selection. Continue?')) return;
  try {
    const record = await caseDatabaseAction('get', id);
    if (!record) throw new Error('This case is no longer available.');
    const videos = new Map(record.videos || []);
    files.splice(0).forEach(item => URL.revokeObjectURL(item.url));
    for (const capture of record.captures || []) {
      const file = new File([capture.file], capture.name, { type: capture.type });
      files.push({ ...capture, file, sourceVideoFile: videos.get(capture.videoId), url: URL.createObjectURL(file) });
    }
    updateCaptureList();
    activeCaseId = id;
    renderCases();
    if (record.versions.length) await openCaseVersion(record.versions.at(-1));
    else if (currentCloud) document.querySelector('#clearResult').click();
    caseMessage('Case opened.');
  } catch (error) { caseMessage(error.message || 'Could not open the case.', true); }
}

document.querySelector('#newCase').addEventListener('click', () => {
  if (reconstructionRunning) return caseMessage('Wait for reconstruction to finish first.', true);
  caseForm.hidden = false;
  const today = new Date();
  document.querySelector('#caseDate').value = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
  document.querySelector('#caseName').focus();
});
document.querySelector('#cancelCase').addEventListener('click', () => { caseForm.hidden = true; caseForm.reset(); });
caseForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (reconstructionRunning) return caseMessage('Wait for reconstruction to finish first.', true);
  const name = document.querySelector('#caseName').value.trim();
  if (!name) return caseMessage('Enter a case name.', true);
  const record = {
    id: globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2), name, reference: document.querySelector('#caseReference').value.trim(),
    date: document.querySelector('#caseDate').value, updatedAt: new Date().toISOString(),
    captures: [], videos: [], versions: [],
  };
  try {
    await caseDatabaseAction('put', record);
    activeCaseId = record.id;
    await refreshCases();
    caseForm.reset();
    caseForm.hidden = true;
    caseMessage('Case created. Save captures or run a reconstruction to add a result.');
  } catch (error) { caseMessage(error.message || 'Could not create the case.', true); }
});
document.querySelector('#caseSearch').addEventListener('input', renderCases);
document.querySelector('#caseReconstruct').addEventListener('click', () => navigateTo('capture'));
saveCaseButton.addEventListener('click', async () => {
  try { await saveOpenCase({ includeResult: true }); }
  catch (error) { caseMessage(error.message || 'Could not save the case. Check browser storage space.', true); }
});

// A case archive contains a small JSON header followed by the original file bytes.
const caseArchiveMagic = 'TRUVUECASE1';
function archiveCase(record) {
  const blobs = [];
  function addFile(file) {
    if (!file) return null;
    const index = blobs.length;
    blobs.push({ file, name: file.name || 'file', type: file.type || '', size: file.size });
    return index;
  }
  const header = {
    name: record.name, reference: record.reference, date: record.date,
    captures: record.captures.map(capture => ({ ...capture, file: addFile(capture.file) })),
    videos: record.videos.map(([id, file]) => [id, addFile(file)]),
    versions: record.versions.map(version => ({
      ...version, file: addFile(version.file), meshFile: addFile(version.meshFile),
      inspection: version.inspection ? { ...version.inspection, snapshots: (version.inspection.snapshots || []).map(addFile) } : null,
    })),
    blobs: blobs.map(({ name, type, size }) => ({ name, type, size })),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, json.length, true);
  return new Blob([caseArchiveMagic, length, json, ...blobs.map(item => item.file)], { type: 'application/octet-stream' });
}

async function readCaseArchive(file) {
  const prefixSize = new TextEncoder().encode(caseArchiveMagic).length;
  if (file.size < prefixSize + 4 || await file.slice(0, prefixSize).text() !== caseArchiveMagic) throw new Error('Choose a TruVue case archive.');
  const length = new DataView(await file.slice(prefixSize, prefixSize + 4).arrayBuffer()).getUint32(0, true);
  if (length > 10 * 1024 * 1024 || prefixSize + 4 + length > file.size) throw new Error('The case archive header is invalid.');
  const header = JSON.parse(await file.slice(prefixSize + 4, prefixSize + 4 + length).text());
  if (typeof header.name !== 'string' || !Array.isArray(header.blobs) || !Array.isArray(header.captures)
    || !Array.isArray(header.videos) || !Array.isArray(header.versions)) throw new Error('The case archive is incomplete.');
  let offset = prefixSize + 4 + length;
  const blobs = header.blobs.map(entry => {
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || offset + entry.size > file.size) throw new Error('The case archive file sizes are invalid.');
    const blob = new File([file.slice(offset, offset + entry.size)], String(entry.name || 'file'), { type: String(entry.type || '') });
    offset += entry.size;
    return blob;
  });
  if (offset !== file.size) throw new Error('The case archive has unexpected data.');
  function getFile(index, optional = false) {
    if (optional && index === null) return null;
    if (!Number.isInteger(index) || !blobs[index]) throw new Error('A case file is missing.');
    return blobs[index];
  }
  return {
    id: globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
    name: header.name.slice(0, 120), reference: String(header.reference || '').slice(0, 80),
    date: String(header.date || ''), updatedAt: new Date().toISOString(),
    captures: header.captures.map(capture => ({ ...capture, file: getFile(capture.file) })),
    videos: header.videos.map(([id, index]) => [id, getFile(index)]),
    versions: header.versions.map(version => ({
      ...version, file: getFile(version.file), meshFile: getFile(version.meshFile, true),
      inspection: version.inspection ? { ...version.inspection, snapshots: (version.inspection.snapshots || []).map(index => getFile(index)) } : null,
    })),
  };
}

document.querySelector('#exportCase').addEventListener('click', async () => {
  try {
    const record = await caseDatabaseAction('get', activeCaseId);
    if (!record) throw new Error('This case is no longer available.');
    const url = URL.createObjectURL(archiveCase(record));
    const link = document.createElement('a');
    link.href = url;
    link.download = record.name.replace(/[^a-z0-9_-]+/gi, '_') + '.truvuecase';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    caseMessage('Saved case exported.');
  } catch (error) { caseMessage(error.message || 'Could not export the case.', true); }
});
document.querySelector('#importCase').addEventListener('click', () => document.querySelector('#caseInput').click());
document.querySelector('#caseInput').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (/\.ply$/i.test(file.name)) {
      if (reconstructionRunning || activeJob) throw new Error('Finish the current reconstruction before importing a PLY.');
      if (!await loadResult(file)) return;
      if (!activeCaseId) {
        showToast('PLY opened. Create a case and save the current result to keep it.');
        return;
      }
      await saveOpenCase({ includeResult: true, automatic: true });
      showToast('PLY saved to the open case.');
      return;
    }
    const record = await readCaseArchive(file);
    await caseDatabaseAction('put', record);
    await refreshCases();
    caseMessage('Case imported. Select it from the case list to open it.');
  } catch (error) { caseMessage(error.message || 'Could not import the case.', true); }
});
document.querySelector('#deleteCase').addEventListener('click', async () => {
  const record = caseRecords.find(item => item.id === activeCaseId);
  if (!record || reconstructionRunning || !confirm('Delete this saved case and all its stored files from this browser?')) return;
  try {
    await caseDatabaseAction('delete', record.id);
    activeCaseId = null;
    await refreshCases();
    caseMessage('Saved case deleted.');
  } catch (error) { caseMessage(error.message || 'Could not delete the case.', true); }
});

function cloudConnection() {
  const raw = document.querySelector('#cloudUrl').value.trim();
  const key = document.querySelector('#cloudKey').value.trim();
  let url;
  try { url = new URL(raw); } catch { throw new Error('Enter the cloud service URL.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash || !key) {
    throw new Error('Enter the cloud service URL and workspace key.');
  }
  return { url: url.href.replace(/\/+$/, ''), headers: { Authorization: 'Bearer ' + key } };
}

function cloudMessage(message) {
  document.querySelector('#cloudStatus').textContent = message;
}

async function cloudRequest(path, options = {}) {
  const connection = cloudConnection();
  const response = await fetch(connection.url + path, {
    ...options, headers: { ...connection.headers, ...(options.headers || {}) },
  });
  if (!response.ok) throw new Error(await responseError(response));
  return response;
}

async function refreshCloudCases() {
  cloudMessage('Loading cloud cases…');
  const records = await (await cloudRequest('/cloud/cases')).json();
  const list = document.querySelector('#cloudCaseList');
  list.replaceChildren();
  for (const record of records) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'view-tool case-item';
    button.textContent = 'Download ' + record.name + (record.reference ? ' · ' + record.reference : '');
    button.addEventListener('click', async () => {
      try {
        const existing = await caseDatabaseAction('get', record.id);
        if (existing && !confirm('Replace the local saved copy of this case with the cloud copy?')) return;
        cloudMessage('Downloading case…');
        const response = await cloudRequest('/cloud/cases/' + encodeURIComponent(record.id) + '/archive');
        const file = new File([await response.blob()], 'cloud.truvuecase');
        const imported = await readCaseArchive(file);
        imported.id = record.id;
        await caseDatabaseAction('put', imported);
        await refreshCases();
        cloudMessage('Downloaded to this browser. Select the case in Saved cases to open it.');
      } catch (error) { cloudMessage(error.message || 'Could not download the case.'); }
    });
    list.append(button);
  }
  cloudMessage(records.length ? records.length + ' cloud case(s).' : 'No cloud cases yet.');
}

document.querySelector('#listCloudCases').addEventListener('click', () => {
  refreshCloudCases().catch(error => cloudMessage(error.message || 'Could not list cloud cases.'));
});
document.querySelector('#uploadCloudCase').addEventListener('click', async () => {
  if (!activeCaseId) return;
  try {
    const record = await caseDatabaseAction('get', activeCaseId);
    if (!record) throw new Error('The saved case was not found.');
    if (!confirm('Upload the last saved copy of this case? An existing cloud copy will be replaced.')) return;
    const metadata = {
      captureCount: record.captures.length,
      videoCount: record.videos.length,
      versions: record.versions.map(version => ({
        label: version.label, savedAt: version.savedAt, reconstruction: version.reconstruction,
        measurements: version.inspection?.measurements || [],
        notes: version.inspection?.notes || '', scaleCalibration: version.inspection?.scaleCalibration || null,
        screenshotCount: version.inspection?.snapshots?.length || 0,
      })),
    };
    const form = new FormData();
    form.append('archive', archiveCase(record), 'case.truvuecase');
    form.append('details', JSON.stringify({ name: record.name, reference: record.reference, date: record.date, metadata }));
    cloudMessage('Uploading saved case…');
    await cloudRequest('/cloud/cases/' + encodeURIComponent(record.id), { method: 'PUT', body: form });
    await refreshCloudCases();
    cloudMessage('Saved case uploaded to the cloud.');
  } catch (error) { cloudMessage(error.message || 'Could not upload the case.'); }
});
// Account sessions use Supabase Auth. Cloud rows and files have user-specific RLS policies.
const accountProjectUrl = 'https://fsjuplwbemecrvdxhusy.supabase.co';
// Public Supabase publishable key (safe for frontend use; security is enforced by RLS).
const accountPublishableKey = 'sb_publishable_DWSn0mUN6TTneA2T4Zhk6w_wG8MNj2S';
let accountClient = null;
let accountUser = null;
const accountStatus = document.querySelector('#accountStatus');
const accountDashStatus = document.querySelector('#accountDashStatus');
const accountForm = document.querySelector('#accountForm');
const resetPasswordForm = document.querySelector('#resetPasswordForm');
const accountPasswordField = document.querySelector('#accountPassword');
const togglePasswordButton = document.querySelector('#togglePassword');
const signInSubmit = document.querySelector('#signInSubmit');
const signUpButton = document.querySelector('#signUp');
const tabLogin = document.querySelector('#tabLogin');
const tabSignUp = document.querySelector('#tabSignUp');
const authSplit = document.querySelector('#authSplit');
const accountDashboard = document.querySelector('#accountDashboard');
let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode;
  const creating = mode === 'signup';
  tabLogin?.classList.toggle('selected', !creating);
  tabLogin?.setAttribute('aria-selected', String(!creating));
  tabSignUp?.classList.toggle('selected', creating);
  tabSignUp?.setAttribute('aria-selected', String(creating));
  document.querySelector('#authKicker').textContent = creating ? 'NEW ACCOUNT' : 'ACCOUNT ACCESS';
  document.querySelector('#authHeading').textContent = creating ? 'Create your account' : 'Welcome back';
  document.querySelector('#authSubtitle').textContent = creating
    ? 'Start a private cloud space for your TruVue cases.'
    : 'Log in to access your private cloud cases.';
  if (signInSubmit) signInSubmit.hidden = creating;
  if (signUpButton) signUpButton.hidden = !creating;
  const forgotBtn = document.querySelector('#forgotPasswordBtn');
  if (forgotBtn) forgotBtn.hidden = creating;
  const confirmField = document.querySelector('#confirmPasswordField');
  const confirmInput = document.querySelector('#accountPasswordConfirm');
  const ruleHint = document.querySelector('#passwordRuleHint');
  const authCard = document.querySelector('.auth-card');
  if (authCard) authCard.dataset.mode = mode;
  if (confirmField) confirmField.hidden = !creating;
  if (confirmInput) confirmInput.required = creating;
  if (ruleHint) ruleHint.hidden = !creating;
  accountPasswordField.minLength = creating ? 8 : 6;
  accountPasswordField.placeholder = creating ? '8+ chars, upper, lower & number' : 'At least 6 characters';
  accountPasswordField.autocomplete = creating ? 'new-password' : 'current-password';
  setAccountStatus('');
}
tabLogin?.addEventListener('click', () => setAuthMode('login'));
tabSignUp?.addEventListener('click', () => setAuthMode('signup'));

function setAccountStatus(message, outcome = '') {
  const target = accountUser && accountDashStatus ? accountDashStatus : accountStatus;
  const other = target === accountStatus ? accountDashStatus : accountStatus;
  if (other) { other.hidden = true; other.textContent = ''; delete other.dataset.outcome; }
  if (!target) return;
  target.textContent = message;
  target.hidden = !message;
  if (outcome) target.dataset.outcome = outcome;
  else delete target.dataset.outcome;
}

togglePasswordButton?.addEventListener('click', () => {
  const show = accountPasswordField.type === 'password';
  accountPasswordField.type = show ? 'text' : 'password';
  togglePasswordButton.textContent = show ? 'Hide' : 'Show';
  togglePasswordButton.setAttribute('aria-pressed', String(show));
  togglePasswordButton.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

document.querySelector('#forgetAccountKey')?.addEventListener('click', () => {
  if (!confirm('Forget the saved Supabase publishable key on this device?')) return;
  localStorage.removeItem('truvue-publishable-key');
  accountClient = null;
  syncSavedKeyUI();
  showToast('Saved publishable key removed from this browser.');
});

document.querySelector('#dashGoCases')?.addEventListener('click', () => navigateTo('cases'));
document.querySelector('#casesGoAccount')?.addEventListener('click', () => navigateTo('account'));

async function setupAccountClient() {
  const key = (accountPublishableKey && !accountPublishableKey.startsWith('REPLACE_WITH_'))
    ? accountPublishableKey
    : (localStorage.getItem('truvue-publishable-key') || '').trim();
  if (!key || key.startsWith('sb_secret_')) {
    throw new Error('Account service is not configured yet. Add your Supabase publishable key in app.js.');
  }
  if (accountClient && accountClient.supabaseKey === key) return accountClient;
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  accountClient = createClient(accountProjectUrl, key, { auth: { persistSession: true, autoRefreshToken: true } });
  accountClient.supabaseKey = key;
  accountClient.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      navigateTo('account');
      if (authSplit) authSplit.hidden = false;
      if (accountDashboard) accountDashboard.hidden = true;
      accountForm.hidden = true;
      if (resetPasswordForm) resetPasswordForm.hidden = false;
      document.querySelector('#authHeading').textContent = 'Set new password';
      document.querySelector('#authSubtitle').textContent = 'Enter a new password for your TruVue account.';
      setAccountStatus('Recovery link verified. Enter your new password below.', 'success');
    } else if (event === 'SIGNED_IN' && session?.user && !resetPasswordForm?.hidden === false) {
      switchAccount(session.user).catch(() => {});
    }
  });
  return accountClient;
}

resetPasswordForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const newPassword = document.querySelector('#newPasswordInput').value;
  if (!newPassword || newPassword.length < 6) {
    setAccountStatus('Password must be at least 6 characters.', 'error');
    return;
  }
  try {
    const client = await setupAccountClient();
    const { data, error } = await client.auth.updateUser({ password: newPassword });
    if (error) throw error;
    document.querySelector('#newPasswordInput').value = '';
    resetPasswordForm.hidden = true;
    accountForm.hidden = false;
    if (data.user) await switchAccount(data.user);
    showToast('Password updated successfully.');
  } catch (error) {
    setAccountStatus(error.message || 'Could not update password.', 'error');
  }
});

async function switchAccount(user) {
  if (accountUser?.id === user?.id) return;
  if (reconstructionRunning) throw new Error('Finish the current reconstruction before switching accounts.');
  files.splice(0).forEach(item => URL.revokeObjectURL(item.url));
  updateCaptureList();
  accountUser = user;
  syncStates.clear();
  activeCaseId = null;
  caseRecords = [];
  document.querySelector('#accountCaseList').replaceChildren();
  const cloudStat = document.querySelector('#statCloudCount');
  if (cloudStat) cloudStat.textContent = '0';
  const accountButton = document.querySelector('#accountButton');
  accountButton.textContent = user ? (user.email?.split('@')[0] || 'Account') : 'Log in';
  accountButton.title = user?.email ? `Signed in as ${user.email}` : 'Log in or create an account';
  if (authSplit) authSplit.hidden = !!user;
  if (accountDashboard) accountDashboard.hidden = !user;
  if (user) {
    document.querySelector('#accountEmailTitle').textContent = user.email || 'Your account';
    document.querySelector('#accountAvatar').textContent = (user.email || 'U').slice(0, 1).toUpperCase();
    document.querySelector('#cloudBannerTitle').textContent = `Signed in as ${user.email || 'account'}`;
    document.querySelector('#cloudBannerDesc').textContent = 'Manage your private cloud archives, downloads, and uploads in your Account dashboard.';
    document.querySelector('#casesGoAccount').textContent = 'Open Account dashboard';
  } else {
    document.querySelector('#cloudBannerTitle').textContent = 'Sync cases across devices';
    document.querySelector('#cloudBannerDesc').textContent = 'Sign in on the dedicated Account page to keep private backups in your own Supabase space.';
    document.querySelector('#casesGoAccount').textContent = 'Log in / Account';
  }
  document.querySelector('#caseStorageInfo').textContent = user
    ? 'Cases are saved in this browser for this account. Saved changes sync automatically. Use Account to restore cloud copies.'
    : 'Cases and files are saved in this browser on this device.';
  document.querySelector('#accountCaseActions').hidden = !user;
  document.querySelector('#signOut').hidden = !user;
  accountForm.hidden = !!user;
  document.querySelector('#legacyCloudPanel').hidden = !!user;
  setAccountStatus(user ? 'Signed in as ' + user.email : '', user ? 'success' : '');
  if (currentCloud) document.querySelector('#clearResult').click();
  await refreshCases();
  if (user && user === accountUser) { resumeCaseSync(); refreshAccountCases(); }
}

async function initializeAccount() {
  try {
    const client = await setupAccountClient();
    const { data, error } = await client.auth.getUser();
    if (error && error.name !== 'AuthSessionMissingError') throw error;
    if (data.user && resetPasswordForm?.hidden !== false) await switchAccount(data.user);
  } catch (error) {
    if (!String(error.message || '').includes('not configured')) {
      setAccountStatus(error.message || 'Could not restore the account session.', 'error');
    }
  }
}

async function accountSignIn(create = false) {
  if (!accountForm.reportValidity()) return;
  if (create) {
    const pw = accountPasswordField.value;
    const confirmPw = document.querySelector('#accountPasswordConfirm')?.value || '';
    if (pw.length < 8 || !/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw)) {
      setAccountStatus('Password must be 8+ characters with at least 1 uppercase letter, 1 lowercase letter, and 1 number.', 'error');
      return;
    }
    if (pw !== confirmPw) {
      setAccountStatus('Passwords do not match. Re-enter your password.', 'error');
      return;
    }
  }
  if (signInSubmit) signInSubmit.disabled = true;
  if (signUpButton) signUpButton.disabled = true;
  setAccountStatus(create ? 'Creating account…' : 'Signing in…');
  try {
    const client = await setupAccountClient();
    const credentials = { email: document.querySelector('#accountEmail').value.trim(), password: accountPasswordField.value };
    const { data, error } = create ? await client.auth.signUp(credentials) : await client.auth.signInWithPassword(credentials);
    if (error) throw error;
    accountPasswordField.value = '';
    if (!data.user || !data.session) {
      setAccountStatus('Check your email to confirm the account, then log in.', 'success');
      return;
    }
    await switchAccount(data.user);
    showToast(`Signed in as ${data.user.email}.`);
  } catch (error) {
    setAccountStatus(error.message || 'Account request failed.', 'error');
  } finally {
    if (signInSubmit) signInSubmit.disabled = false;
    if (signUpButton) signUpButton.disabled = false;
  }
}
accountForm.addEventListener('submit', event => { event.preventDefault(); accountSignIn(authMode === 'signup'); });
signUpButton.addEventListener('click', () => accountSignIn(true));
document.querySelector('#forgotPasswordBtn')?.addEventListener('click', async () => {
  const email = document.querySelector('#accountEmail').value.trim();
  if (!email) {
    setAccountStatus('Enter your email address above, then click Forgot password?.', 'error');
    document.querySelector('#accountEmail').focus();
    return;
  }
  try {
    const client = await setupAccountClient();
    setAccountStatus('Sending password reset email…');
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: location.origin + location.pathname + '#/account',
    });
    if (error) throw error;
    setAccountStatus('Password reset email sent. Check your inbox.', 'success');
  } catch (error) {
    setAccountStatus(error.message || 'Could not send password reset email.', 'error');
  }
});
document.querySelector('#accountButton').addEventListener('click', () => navigateTo('account'));
document.querySelector('#signOut').addEventListener('click', async () => {
  if (reconstructionRunning) {
    setAccountStatus('Finish the current reconstruction before logging out.', 'error');
    return;
  }
  if (files.length && !confirm('Logging out will clear staged captures from this view. Continue?')) return;
  try {
    if (accountClient) {
      const { error } = await accountClient.auth.signOut();
      if (error) throw error;
    }
    accountPasswordField.value = '';
    await switchAccount(null);
    showToast('Logged out.');
  } catch (error) { setAccountStatus(error.message || 'Could not log out.', 'error'); }
});

async function accountCases() {
  if (!accountUser) throw new Error('Log in first.');
  const { data, error } = await accountClient.schema('truvue').from('user_cases')
    .select('id,name,reference,case_date,updated_at,archive_key').eq('user_id', accountUser.id).order('updated_at', { ascending: false });
  if (error) throw error;
  return data;
}
async function refreshAccountCases() {
  const owner = accountUser;
  const serial = ++cloudListSerial;
  const listButton = document.querySelector('#listAccountCases');
  listButton.disabled = true;
  try {
    setAccountStatus('Loading your cloud cases…');
    const records = await accountCases();
    if (owner !== accountUser || serial !== cloudListSerial) return;
    const cloudStat = document.querySelector('#statCloudCount');
    if (cloudStat) cloudStat.textContent = String(records.length);
    const list = document.querySelector('#accountCaseList');
    list.replaceChildren();
    if (!records.length) {
      const empty = document.createElement('div');
      empty.className = 'case-empty';
      empty.textContent = 'No cloud cases uploaded to this account yet.';
      list.append(empty);
    }
    for (const record of records) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'view-tool case-item';
      const title = document.createElement('b');
      title.textContent = '↓ ' + record.name;
      const meta = document.createElement('small');
      meta.textContent = [record.reference, record.case_date, 'Download to browser'].filter(Boolean).join(' · ');
      button.append(title, meta);
      button.addEventListener('click', async () => {
        try {
          const existing = await caseDatabaseAction('get', record.id);
          if (existing && !confirm('Replace the local saved copy of this case with the cloud copy?')) return;
          setAccountStatus('Downloading case…');
          const data = await downloadArchive(owner, record);
          const imported = await readCaseArchive(data);
          requireOwner(owner);
          imported.id = record.id;
          imported.syncRevision = crypto.randomUUID();
          if (syncStates.get(record.id)?.running) throw new Error('Wait for the upload to finish.');
          const latest = await caseDatabaseAction('get', record.id);
          requireOwner(owner);
          if (latest?.syncRevision !== existing?.syncRevision) throw new Error('Case changed during download. Try again.');
          await caseDatabaseAction('put', imported, true);
          requireOwner(owner);
          rememberSync(owner, imported, record.archive_key);
          syncStates.delete(record.id);
          await refreshCases();
          setAccountStatus('Case downloaded to this browser. Open it on the Cases page.', 'success');
        } catch (error) { setAccountStatus(error.message || 'Could not download the case.', 'error'); }
      });
      list.append(button);
    }
    setAccountStatus(records.length + ' case(s) in your cloud account.', 'success');
  } catch (error) {
    if (owner === accountUser && serial === cloudListSerial) setAccountStatus(error.message || 'Could not list your cases.', 'error');
  } finally {
    if (serial === cloudListSerial) listButton.disabled = false;
  }
}
document.querySelector('#listAccountCases').addEventListener('click', refreshAccountCases);
// Each save has a durable revision in IndexedDB. Acknowledge only the snapshot actually uploaded.
let cloudListSerial = 0;
const syncStates = new Map();
const partSize = 8 * 1024 * 1024;
function requireOwner(owner) {
  if (!owner || owner !== accountUser) throw new Error('Account changed. Please retry.');
}
function syncKey(owner, id) { return 'truvue-sync:' + owner.id + ':' + id; }
function lastSync(owner, id) {
  try { return JSON.parse(localStorage.getItem(syncKey(owner, id))) || {}; }
  catch { return {}; }
}
function rememberSync(owner, record, key) {
  localStorage.setItem(syncKey(owner, record.id), JSON.stringify({ revision: record.syncRevision || record.updatedAt, key }));
}
function synced(owner, record) {
  return !!owner && lastSync(owner, record.id).revision === (record.syncRevision || record.updatedAt);
}
function syncLabel(record) {
  return syncStates.get(record.id)?.label || (synced(accountUser, record) ? 'Saved to cloud' : 'Local · awaiting sync');
}
function archivePaths(owner, id, key) {
  if (!key.startsWith(owner.id + '/' + id + '/') || !/^[a-zA-Z0-9_-]+$/.test(id) ||
      !/^[a-zA-Z0-9_-]+[.]truvuecase(-parts-[0-9]+)?$/.test(key.split('/')[2]) || key.split('/').length !== 3)
    throw new Error('Invalid case archive path.');
  const count = Number(key.match(/-parts-([0-9]+)$/)?.[1] || 1);
  if (count < 1 || count > 4096) throw new Error('Invalid archive size.');
  return count === 1 ? [key] : Array.from({length: count}, (_, i) => key + '-' + i);
}
function bucket() { return accountClient.storage.from('truvue-cases'); }
function caseTable() { return accountClient.schema('truvue').from('user_cases'); }
async function downloadArchive(owner, record) {
  const parts = [];
  for (const path of archivePaths(owner, record.id, record.archive_key)) {
    requireOwner(owner);
    const {data, error} = await bucket().download(path);
    if (error) throw error;
    parts.push(data);
  }
  return new Blob(parts);
}
async function uploadSnapshot(owner, record) {
  requireOwner(owner);
  const id = record.id;
  const {data: prior, error} = await caseTable().select('archive_key').eq('user_id', owner.id).eq('id', id).maybeSingle();
  if (error) throw error;
  requireOwner(owner);
  const previous = prior?.archive_key;
  if (previous !== lastSync(owner, id).key) {
    syncStates.get(id).conflict = { previous };
    throw new Error('Cloud copy differs. Restore it from Account or choose Retry sync to review replacement.');
  }
  delete syncStates.get(id).conflict;
  const archive = archiveCase(record);
  const count = Math.ceil(archive.size / partSize);
  const key = owner.id + '/' + id + '/' + crypto.randomUUID() + '.truvuecase' + (count > 1 ? '-parts-' + count : '');
  const paths = archivePaths(owner, id, key);
  const uploaded = [];
  let publishing = false;
  try {
    for (const path of paths) {
      requireOwner(owner);
      const offset = uploaded.length * partSize;
      const {error} = await bucket().upload(path, archive.slice(offset, offset + partSize), {contentType:'application/octet-stream'});
      if (error) throw error;
      uploaded.push(path);
    }
    requireOwner(owner);
    const row = {id, user_id:owner.id, name:record.name, reference:record.reference || '',
      case_date:record.date || '', archive_key:key, updated_at:new Date().toISOString()};
    const write = previous ? caseTable().update(row).eq('user_id', owner.id).eq('id', id).eq('archive_key', previous) : caseTable().insert(row);
    publishing = true;
    const result = await write.select('id').single();
    if (result.error) {
      publishing = !result.status || result.status >= 500;
      throw result.error;
    }
    rememberSync(owner, record, key);
  } catch (error) {
    // An ambiguous network error during publication may mean the row already points here.
    if (!publishing && uploaded.length && owner === accountUser) await bucket().remove(uploaded).catch(() => {});
    throw error;
  }
  if (previous && owner === accountUser) {
    try { await bucket().remove(archivePaths(owner,id,previous)); } catch { /* Keep the new copy. */ }
  }
}
function queueCaseSync(id) {
  const owner = accountUser;
  if (!owner) return;
  const state = syncStates.get(id) || {};
  syncStates.set(id, state);
  state.again = true;
  if (state.running) return;
  state.running = true;
  async function drain() {
    while (state.again && owner === accountUser) {
      state.again = false;
      const record = await caseDatabaseAction('get', id);
      requireOwner(owner);
      if (!record) return;
      if (!synced(owner, record)) {
        if (!navigator.onLine) throw new Error('Offline. Will retry when connected.');
        state.label = 'Uploading…';
        renderCases();
        await uploadSnapshot(owner, record);
        requireOwner(owner);
        refreshAccountCases();
      }
      state.label = 'Saved to cloud';
    }
  }
  drain().catch(error => {
    if (owner !== accountUser) return;
    state.label = 'Local only · ' + (error.message || 'Sync failed');
    setAccountStatus(state.label, 'error');
    showToast('Case saved locally. Check Cases for sync details.');
  }).finally(() => {
    state.running = false;
    if (owner !== accountUser) return;
    renderCases();
    if (state.again) queueCaseSync(id);
  });
}
function resumeCaseSync() {
  if (accountUser) for (const record of caseRecords) {
    if (!synced(accountUser, record)) queueCaseSync(record.id);
  }
}
window.addEventListener('online', resumeCaseSync);
document.querySelector('#syncAccountCase').addEventListener('click', () => {
  if (!activeCaseId || !accountUser) return;
  const conflict = syncStates.get(activeCaseId)?.conflict;
  if (conflict) {
    if (!confirm('Replace the cloud copy with this browser’s saved version? Changes from other devices may be lost. Cancel to keep both copies unchanged.')) return;
    localStorage.setItem(syncKey(accountUser, activeCaseId), JSON.stringify({key: conflict.previous}));
  }
  queueCaseSync(activeCaseId);
});

// Shortcuts & Install dialogs + PWA Service Worker
const shortcutsDialog = document.querySelector('#shortcutsDialog');
document.querySelector('#openShortcuts')?.addEventListener('click', () => shortcutsDialog?.showModal());
document.querySelector('#shortcutsClose')?.addEventListener('click', () => shortcutsDialog?.close());
document.querySelector('#shortcutsDone')?.addEventListener('click', () => shortcutsDialog?.close());

const installDialog = document.querySelector('#installDialog');
const installAppBtn = document.querySelector('#installAppBtn');
const guideInstallBtn = document.querySelector('#guideInstallBtn');
let deferredInstallPrompt = null;
const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
if (isStandalone && installAppBtn) installAppBtn.hidden = true;

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (installAppBtn) installAppBtn.hidden = false;
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (installAppBtn) installAppBtn.hidden = true;
  if (guideInstallBtn) { guideInstallBtn.textContent = 'Installed'; guideInstallBtn.disabled = true; }
  showToast('TruVue installed on this device.');
});
async function triggerInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    if (outcome === 'accepted' && installAppBtn) installAppBtn.hidden = true;
    return;
  }
  installDialog?.showModal();
}
installAppBtn?.addEventListener('click', triggerInstall);
guideInstallBtn?.addEventListener('click', triggerInstall);
document.querySelector('#installDialogClose')?.addEventListener('click', () => installDialog?.close());
document.querySelector('#installDialogDone')?.addEventListener('click', () => installDialog?.close());

// Offline status indicator
const offlineBadge = document.querySelector('#offlineBadge');
function syncOnlineState() {
  if (offlineBadge) offlineBadge.hidden = navigator.onLine !== false;
}
window.addEventListener('online', syncOnlineState);
window.addEventListener('offline', syncOnlineState);
syncOnlineState();

// Register offline app-shell Service Worker on non-presentation hosts
if ('serviceWorker' in navigator && !hostedEngine && ['http:', 'https:'].includes(location.protocol)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

const pageDetails = {
  dashboard: ['TruVue dashboard', 'Recent cases, activity timeline, and quick actions.', 'WORKSPACE OVERVIEW'],
  guide: ['Site guide', 'Learn the TruVue workflow, capture tips, 3D controls, and install steps.', 'WORKFLOW GUIDE'],
  capture: ['Reconstruction workspace', 'Add overlapping photos or video to build a 3D scene for review.', '3D RECONSTRUCTION'],
  review: ['3D review', 'Inspect the reconstruction, calibrate its scale, and save the result or report.', 'MODEL INSPECTION'],
  cases: ['Case workspace', 'Find saved cases, reopen results, and manage case backups.', 'CASE LIBRARY'],
  account: ['Account', 'Sign in to access your private cloud cases.', 'PRIVATE ACCOUNT'],
};
let currentPage = null;

function pageFromHash() {
  if (location.hash.includes('access_token=') || location.hash.includes('type=recovery') || location.hash.includes('type=signup')) {
    return 'account';
  }
  const route = location.hash.replace(/^#\/?/, '').toLowerCase();
  if (Object.hasOwn(pageDetails, route)) return route;
  return ({ home: 'dashboard', captures: 'capture', workspace: 'capture', review: 'review', exports: 'review', login: 'account', signup: 'account' })[route] || 'dashboard';
}

function recordActivity(text) {
  try {
    const key = 'truvue-activity:' + (accountUser?.id || 'local');
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    list.unshift({ text, at: new Date().toISOString() });
    localStorage.setItem(key, JSON.stringify(list.slice(0, 25)));
    renderDashboard();
  } catch { /* Ignore storage errors. */ }
}

function renderDashboard() {
  const recentEl = document.querySelector('#dashRecentCases');
  if (recentEl) {
    recentEl.replaceChildren();
    const top = [...caseRecords].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 4);
    if (!top.length) {
      const empty = document.createElement('div');
      empty.className = 'case-empty';
      empty.textContent = 'No saved cases yet. Create one in Cases or start a new reconstruction.';
      recentEl.append(empty);
    } else {
      for (const item of top) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'view-tool case-item';
        const b = document.createElement('b');
        b.textContent = item.name;
        const small = document.createElement('small');
        small.textContent = [item.reference, item.date, `${item.versions.length} result${item.versions.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
        btn.append(b, small);
        btn.addEventListener('click', async () => {
          await openSavedCase(item.id);
          navigateTo(item.versions.length ? 'review' : 'cases');
        });
        recentEl.append(btn);
      }
    }
  }
  const actEl = document.querySelector('#dashActivityList');
  if (actEl) {
    actEl.replaceChildren();
    let list = [];
    try { list = JSON.parse(localStorage.getItem('truvue-activity:' + (accountUser?.id || 'local')) || '[]'); } catch {}
    if (!list.length) {
      const li = document.createElement('li');
      li.className = 'activity-item';
      li.textContent = 'No recent activity recorded yet.';
      actEl.append(li);
    } else {
      for (const entry of list.slice(0, 8)) {
        const li = document.createElement('li');
        li.className = 'activity-item';
        const span = document.createElement('span');
        span.textContent = entry.text;
        const small = document.createElement('small');
        small.textContent = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        li.append(span, small);
        actEl.append(li);
      }
    }
  }
}

document.querySelector('#dashQuickCapture')?.addEventListener('click', () => navigateTo('capture'));
document.querySelector('#dashQuickSample')?.addEventListener('click', loadSampleModel);
document.querySelector('#dashQuickImport')?.addEventListener('click', openResultPicker);
document.querySelector('#dashQuickCases')?.addEventListener('click', () => navigateTo('cases'));
document.querySelector('#clearActivityBtn')?.addEventListener('click', () => {
  try { localStorage.removeItem('truvue-activity:' + (accountUser?.id || 'local')); } catch {}
  renderDashboard();
});

function renderPage(page) {
  if (page === currentPage) return;
  if (reviewPanel.classList.contains('expanded')) setViewerExpanded(false);
  currentPage = page;
  document.body.dataset.page = page;
  document.querySelector('#dashboardPanel').hidden = page !== 'dashboard';
  document.querySelector('#siteGuide').hidden = page !== 'guide';
  document.querySelector('#accountPanel').hidden = page !== 'account';
  document.querySelector('#pageTitle').textContent = pageDetails[page][0];
  document.querySelector('#pageDescription').textContent = pageDetails[page][1];
  const kicker = document.querySelector('#pageKicker');
  if (kicker) kicker.textContent = pageDetails[page][2];
  document.title = 'TruVue — ' + pageDetails[page][0];
  document.querySelectorAll('[data-page-link]').forEach(link => {
    if (link.dataset.pageLink === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  if (page === 'review') requestAnimationFrame(() => {
    resize();
  });
}

function navigateTo(page) {
  if (!Object.hasOwn(pageDetails, page)) return;
  if (location.hash !== '#/' + page) history.pushState(null, '', '#/' + page);
  renderPage(page);
}

document.querySelectorAll('.guide-jump a').forEach(link => {
  link.addEventListener('click', event => {
    const id = link.getAttribute('href');
    const target = id ? document.querySelector(id) : null;
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

window.addEventListener('hashchange', () => renderPage(pageFromHash()));
window.addEventListener('popstate', () => renderPage(pageFromHash()));
renderPage(pageFromHash());
if (!location.hash) history.replaceState(null, '', '#/dashboard');
initializeAccount().finally(() => refreshCases().catch(error => caseMessage(error.message || 'Browser storage is unavailable.', true)));

if (activeJob?.completed && currentPage !== 'review') {
  activeJob = null;
  updateReconstructionButton();
} else if (activeJob) reconnectReconstruction();
