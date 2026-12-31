// Registrar Service Worker para instalación PWA y uso offline
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Estado global
const audio = document.getElementById('audio-player');
const video = document.getElementById('video-player');
const canvas = document.getElementById('visualizer');
const ctx = canvas.getContext('2d');

let audioTracks = [];
let videoTracks = [];
let currentIndex = -1;
let isShuffle = false;
let isRepeat = false;
let lyricsData = [];

// Web Audio API (EQ + Visualizador)
let audioCtx, sourceNode, analyser;
let eqFilters = [];
const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const PRESETS = {
  flat:   [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  metal:  [5, 4, 2, -1, -2, 0, 3, 5, 4, 3],
  bass:   [7, 6, 4, 1, 0, -1, 0, 1, 2, 2],
  live:   [3, 2, 0, 1, 2, 2, 3, 4, 4, 3],
  guitar: [-1, 0, 1, 3, 5, 4, 3, 2, 1, 0],
  dark:   [4, 3, 2, 1, -1, -2, -1, 1, 2, 1]
};

// ===== TEMAS (persistidos en localStorage) =====
const savedTheme = localStorage.getItem('badcraker_theme') || 'crimson';
applyTheme(savedTheme);

document.querySelectorAll('.theme-dot').forEach(dot => {
  dot.addEventListener('click', () => applyTheme(dot.dataset.setTheme));
});

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('badcraker_theme', theme);
  document.querySelectorAll('.theme-dot').forEach(d => {
    d.classList.toggle('active', d.dataset.setTheme === theme);
  });
}

// ===== PESTAÑAS =====
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

// ===== INICIALIZAR WEB AUDIO =====
function initAudioEngine() {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return;
  }
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AudioContext();
  sourceNode = audioCtx.createMediaElementSource(audio);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 128;

  let prev = sourceNode;
  eqFilters = EQ_FREQS.map((freq, idx) => {
    const filter = audioCtx.createBiquadFilter();
    filter.type = idx === 0 ? 'lowshelf' : (idx === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking');
    filter.frequency.value = freq;
    filter.Q.value = 1.1;
    filter.gain.value = 0;
    prev.connect(filter);
    prev = filter;
    return filter;
  });

  prev.connect(analyser);
  analyser.connect(audioCtx.destination);
  applyPreset(localStorage.getItem('badcraker_eq') || 'metal');
  drawVisualizer();
}

// ===== VISUALIZADOR =====
function drawVisualizer() {
  requestAnimationFrame(drawVisualizer);
  if (!analyser) return;
  const width = canvas.width = canvas.offsetWidth;
  const height = canvas.height = canvas.offsetHeight;
  const bufferLength = analyser.frequencyBinCount;
  const dataArray = new Uint8Array(bufferLength);
  analyser.getByteFrequencyData(dataArray);

  ctx.clearRect(0, 0, width, height);
  const barWidth = (width / bufferLength) * 1.4;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

  let x = 0;
  for (let i = 0; i < bufferLength; i++) {
    const barHeight = (dataArray[i] / 255) * height * 0.9;
    ctx.fillStyle = accent;
    ctx.fillRect(x, height - barHeight, barWidth - 2, barHeight);
    x += barWidth;
  }
}

// ===== CARGA DE AUDIO (SEPARADA) =====
function addAudioFiles(fileList) {
  const valid = Array.from(fileList).filter(f =>
    f.type.startsWith('audio/') || /\.(mp3|flac|wav|ogg|m4a|aac)$/i.test(f.name)
  );
  valid.forEach(file => {
    audioTracks.push({
      name: file.name.replace(/\.[^/.]+$/, ''),
      url: URL.createObjectURL(file)
    });
  });
  renderAudioList();
  if (currentIndex === -1 && audioTracks.length > 0) loadAudio(0, false);
}

document.getElementById('audio-input').addEventListener('change', e => addAudioFiles(e.target.files));
document.getElementById('audio-folder-input').addEventListener('change', e => addAudioFiles(e.target.files));
document.getElementById('audio-search').addEventListener('input', renderAudioList);

function renderAudioList() {
  const query = document.getElementById('audio-search').value.toLowerCase();
  const list = document.getElementById('audio-list');
  document.getElementById('audio-count').textContent = audioTracks.length;
  list.innerHTML = '';

  const filtered = audioTracks
    .map((t, i) => ({ ...t, index: i }))
    .filter(t => t.name.toLowerCase().includes(query));

  if (filtered.length === 0) {
    list.innerHTML = '<li class="empty-msg">Sin pistas que coincidan.</li>';
    return;
  }

  filtered.forEach(track => {
    const li = document.createElement('li');
    li.className = 'media-item' + (track.index === currentIndex ? ' active' : '');
    li.textContent = track.name;
    li.addEventListener('click', () => loadAudio(track.index, true));
    list.appendChild(li);
  });
}

function loadAudio(index, autoPlay = true) {
  if (index < 0 || index >= audioTracks.length) return;
  currentIndex = index;
  const track = audioTracks[index];
  audio.src = track.url;
  document.getElementById('track-title').textContent = track.name;
  document.getElementById('track-artist').textContent = 'BADCRAKER Local Audio';
  renderAudioList();
  updateMediaSession(track.name);

  if (autoPlay) {
    initAudioEngine();
    audio.play().catch(() => {});
    document.getElementById('btn-play').textContent = '❚❚';
  }
}

// ===== CONTROLES =====
document.getElementById('btn-play').addEventListener('click', () => {
  if (audioTracks.length === 0) return;
  initAudioEngine();
  if (audio.paused) {
    audio.play();
    document.getElementById('btn-play').textContent = '❚❚';
  } else {
    audio.pause();
    document.getElementById('btn-play').textContent = '▶';
  }
});

document.getElementById('btn-next').addEventListener('click', playNext);
document.getElementById('btn-prev').addEventListener('click', () => {
  if (audioTracks.length === 0) return;
  loadAudio((currentIndex - 1 + audioTracks.length) % audioTracks.length, true);
});

document.getElementById('btn-shuffle').addEventListener('click', e => {
  isShuffle = !isShuffle;
  e.currentTarget.classList.toggle('active', isShuffle);
});

document.getElementById('btn-repeat').addEventListener('click', e => {
  isRepeat = !isRepeat;
  e.currentTarget.classList.toggle('active', isRepeat);
});

function playNext() {
  if (audioTracks.length === 0) return;
  if (isRepeat) {
    audio.currentTime = 0;
    audio.play();
    return;
  }
  const next = isShuffle
    ? Math.floor(Math.random() * audioTracks.length)
    : (currentIndex + 1) % audioTracks.length;
  loadAudio(next, true);
}

audio.addEventListener('ended', playNext);

// Barra de progreso + letras
const seekBar = document.getElementById('seek-bar');
audio.addEventListener('timeupdate', () => {
  if (audio.duration) {
    seekBar.value = (audio.currentTime / audio.duration) * 100;
    document.getElementById('current-time').textContent = formatTime(audio.currentTime);
    document.getElementById('duration').textContent = formatTime(audio.duration);
  }
  syncLyrics(audio.currentTime);
});

seekBar.addEventListener('input', () => {
  if (audio.duration) audio.currentTime = (seekBar.value / 100) * audio.duration;
});

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// Media Session API (pantalla de bloqueo Android)
function updateMediaSession(title) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title,
    artist: 'BADCRAKER',
    album: 'Local Vault'
  });
  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', () => {
    loadAudio((currentIndex - 1 + audioTracks.length) % audioTracks.length, true);
  });
  navigator.mediaSession.setActionHandler('nexttrack', playNext);
}

// ===== CARGA DE VIDEO (SEPARADA) =====
document.getElementById('video-input').addEventListener('change', e => {
  const files = Array.from(e.target.files).filter(f =>
    f.type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/i.test(f.name)
  );
  files.forEach(file => {
    videoTracks.push({
      name: file.name.replace(/\.[^/.]+$/, ''),
      url: URL.createObjectURL(file)
    });
  });
  renderVideoList();
});

function renderVideoList() {
  const list = document.getElementById('video-list');
  document.getElementById('video-count').textContent = videoTracks.length;
  list.innerHTML = '';

  videoTracks.forEach((track, i) => {
    const li = document.createElement('li');
    li.className = 'media-item';
    li.textContent = track.name;
    li.addEventListener('click', () => {
      audio.pause();
      document.getElementById('btn-play').textContent = '▶';
      video.src = track.url;
      document.getElementById('video-title').textContent = track.name;
      video.play();
    });
    list.appendChild(li);
  });
}

// ===== ECUALIZADOR =====
const eqSlidersWrap = document.getElementById('eq-sliders');
EQ_FREQS.forEach((freq, i) => {
  const band = document.createElement('div');
  band.className = 'eq-band';
  band.innerHTML = `
    <input type="range" min="-12" max="12" step="1" value="0" data-band="${i}" />
    <span>${freq >= 1000 ? (freq / 1000) + 'k' : freq}Hz</span>
  `;
  band.querySelector('input').addEventListener('input', e => {
    if (eqFilters[i]) eqFilters[i].gain.value = Number(e.target.value);
  });
  eqSlidersWrap.appendChild(band);
});

document.querySelectorAll('.preset-btn').forEach(btn => {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
});

document.getElementById('eq-reset').addEventListener('click', () => applyPreset('flat'));

function applyPreset(name) {
  const values = PRESETS[name] || PRESETS.flat;
  localStorage.setItem('badcraker_eq', name);
  document.querySelectorAll('.preset-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.preset === name);
  });
  values.forEach((val, i) => {
    const input = eqSlidersWrap.querySelector(`input[data-band="${i}"]`);
    if (input) input.value = val;
    if (eqFilters[i]) eqFilters[i].gain.value = val;
  });
}

// ===== LETRAS .LRC =====
document.getElementById('lrc-input').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => parseLRC(reader.result);
  reader.readAsText(file);
});

function parseLRC(text) {
  lyricsData = [];
  const regex = /\[(\d{2}):(\d{2})(?:\.(\d{2,3}))?\](.*)/;
  text.split('\n').forEach(line => {
    const match = line.match(regex);
    if (match) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const ms = match[3] ? parseInt(match[3].padEnd(3, '0'), 10) : 0;
      lyricsData.push({ time: min * 60 + sec + ms / 1000, text: match[4].trim() });
    }
  });
  const container = document.getElementById('lyrics-container');
  container.innerHTML = '';
  lyricsData.forEach((line, i) => {
    const p = document.createElement('p');
    p.className = 'lyric-line';
    p.dataset.idx = i;
    p.textContent = line.text || '♪';
    p.addEventListener('click', () => { audio.currentTime = line.time; });
    container.appendChild(p);
  });
}

function syncLyrics(time) {
  if (lyricsData.length === 0) return;
  let activeIdx = -1;
  for (let i = 0; i < lyricsData.length; i++) {
    if (time >= lyricsData[i].time) activeIdx = i;
  }
  document.querySelectorAll('.lyric-line').forEach((el, i) => {
    const isActive = i === activeIdx;
    el.classList.toggle('active', isActive);
    if (isActive) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}