const APP_VERSION = 'v3.0';

// ===== SERVICE WORKER + NOTIFICACIÓN DE ACTUALIZACIÓN =====
let newWorker = null;
const updateBanner = document.getElementById('update-banner');
const updateBtn = document.getElementById('btn-update-now');

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        newWorker = reg.installing;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            document.getElementById('update-text').textContent = `Nueva versión disponible para BADCRAKER`;
            updateBanner.style.display = 'flex';
          }
        });
      });
    }).catch(() => {});

    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });
  });
}

if (updateBtn) {
  updateBtn.addEventListener('click', () => {
    if (newWorker) newWorker.postMessage({ type: 'SKIP_WAITING' });
    else window.location.reload();
  });
}

// ===== INDEXEDDB (Para que la música NO se borre al cerrar la app) =====
const DB_NAME = 'badcraker_db';
const DB_STORE = 'tracks';
let db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains(DB_STORE)) {
        database.createObjectStore(DB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = () => reject();
  });
}

function dbSaveTrack(record) {
  if (!db) return;
  const tx = db.transaction(DB_STORE, 'readwrite');
  tx.objectStore(DB_STORE).put(record);
}

function dbDeleteTrack(id) {
  if (!db) return;
  const tx = db.transaction(DB_STORE, 'readwrite');
  tx.objectStore(DB_STORE).delete(id);
}

function dbLoadAll() {
  return new Promise((resolve) => {
    if (!db) return resolve([]);
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

// ===== ESTADO GLOBAL =====
const audio = document.getElementById('audio-player');
const video = document.getElementById('video-player');
const canvas = document.getElementById('visualizer');
const ctx = canvas.getContext('2d');

let audioTracks = [];
let videoTracks = [];
let currentIndex = -1;
let playQueue = [];
let isShuffle = false;
let isRepeat = false;
let lyricsData = [];

let currentFilter = 'all';
let selectedGroup = null;
let playlists = JSON.parse(localStorage.getItem('badcraker_playlists') || '{}');

// Web Audio API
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

// ===== INICIO: CARGAR MÚSICA GUARDADA =====
openDB().then(async () => {
  const saved = await dbLoadAll();
  saved.forEach(item => {
    audioTracks.push({
      id: item.id,
      title: item.title,
      artist: item.artist,
      album: item.album,
      genre: item.genre,
      coverUrl: item.coverBlob ? URL.createObjectURL(item.coverBlob) : null,
      url: URL.createObjectURL(item.fileBlob)
    });
  });
  renderAudioView();
  if (audioTracks.length > 0) loadAudio(0, false);
});

// ===== TEMAS (6 opciones) =====
applyTheme(localStorage.getItem('badcraker_theme') || 'crimson');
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

document.querySelectorAll('.sub-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sub-tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentFilter = btn.dataset.filter;
    selectedGroup = null;
    renderAudioView();
  });
});

document.getElementById('btn-back-groups').addEventListener('click', () => {
  selectedGroup = null;
  renderAudioView();
});

document.getElementById('btn-create-playlist').addEventListener('click', () => {
  const input = document.getElementById('new-playlist-name');
  const name = input.value.trim();
  if (!name) return;
  if (!playlists[name]) { playlists[name] = []; savePlaylists(); }
  input.value = '';
  renderAudioView();
});

function savePlaylists() {
  localStorage.setItem('badcraker_playlists', JSON.stringify(playlists));
}

// ===== WEB AUDIO ENGINE =====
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

// ===== CARGA DE AUDIO (ARCHIVOS Y CARPETA) =====
const AUDIO_EXT_REGEX = /\.(mp3|flac|wav|ogg|m4a|aac|wma|opus|alac|ape)$/i;

document.getElementById('audio-input').addEventListener('change', e => {
  addAudioFiles(e.target.files);
  e.target.value = '';
});

document.getElementById('audio-folder-fallback').addEventListener('change', e => {
  addAudioFiles(e.target.files);
  e.target.value = '';
});

document.getElementById('btn-folder-audio').addEventListener('click', async () => {
  if ('showDirectoryPicker' in window) {
    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
      const files = [];
      await scanDirectory(dirHandle, files);
      if (files.length === 0) {
        alert('No se encontraron archivos de audio en esa carpeta.');
      } else {
        addAudioFiles(files);
      }
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  alert('Tu navegador de Android no permite leer carpetas completas directamente. Usa "+ CARGAR AUDIO(S)" y selecciona todas las canciones juntas; quedarán guardadas permanentemente.');
  document.getElementById('audio-input').click();
});

async function scanDirectory(dirHandle, outFiles) {
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file') {
      const file = await entry.getFile();
      if (file.type.startsWith('audio/') || AUDIO_EXT_REGEX.test(file.name)) {
        outFiles.push(file);
      }
    } else if (entry.kind === 'directory') {
      await scanDirectory(entry, outFiles);
    }
  }
}

function addAudioFiles(fileList) {
  const valid = Array.from(fileList).filter(f =>
    f.type.startsWith('audio/') || AUDIO_EXT_REGEX.test(f.name)
  );
  if (valid.length === 0) return;

  valid.forEach(file => {
    const id = `${file.name}_${file.size}`;
    if (audioTracks.some(t => t.id === id)) return; // evita duplicados

    const baseName = file.name.replace(/\.[^/.]+$/, '');
    let inferredArtist = 'Artista desconocido';
    let inferredTitle = baseName;
    if (baseName.includes(' - ')) {
      const parts = baseName.split(' - ');
      inferredArtist = parts[0].trim();
      inferredTitle = parts.slice(1).join(' - ').trim();
    }

    const record = {
      id,
      title: inferredTitle,
      artist: inferredArtist,
      album: 'Álbum desconocido',
      genre: 'Sin género',
      fileBlob: file,
      coverBlob: null
    };

    const track = {
      ...record,
      coverUrl: null,
      url: URL.createObjectURL(file)
    };
    const idx = audioTracks.push(track) - 1;
    dbSaveTrack(record);
    readMetadata(file, idx, record);
  });

  renderAudioView();
  if (currentIndex === -1 && audioTracks.length > 0) loadAudio(0, false);
}

function readMetadata(file, idx, record) {
  if (!window.jsmediatags) return;
  window.jsmediatags.read(file, {
    onSuccess: (tag) => {
      const t = tag.tags || {};
      const track = audioTracks[idx];
      if (!track) return;
      if (t.title) { track.title = t.title; record.title = t.title; }
      if (t.artist) { track.artist = t.artist; record.artist = t.artist; }
      if (t.album) { track.album = t.album; record.album = t.album; }
      if (t.genre) { track.genre = t.genre; record.genre = t.genre; }
      if (t.picture && t.picture.data && t.picture.format) {
        const blob = new Blob([new Uint8Array(t.picture.data)], { type: t.picture.format });
        record.coverBlob = blob;
        track.coverUrl = URL.createObjectURL(blob);
      }
      dbSaveTrack(record);
      if (idx === currentIndex) updateNowPlayingUI(track);
      renderAudioView();
    },
    onError: () => {}
  });
}

document.getElementById('audio-search').addEventListener('input', renderAudioView);

// ===== RENDERIZADO BIBLIOTECA =====
function renderAudioView() {
  const list = document.getElementById('audio-list');
  const titleEl = document.getElementById('library-title');
  const plControls = document.getElementById('playlist-controls');
  const filterBar = document.getElementById('active-filter-bar');
  const filterLabel = document.getElementById('active-filter-label');
  const query = document.getElementById('audio-search').value.toLowerCase();

  plControls.style.display = (currentFilter === 'playlist' && !selectedGroup) ? 'flex' : 'none';
  filterBar.style.display = selectedGroup ? 'flex' : 'none';
  list.innerHTML = '';

  if (currentFilter === 'artist' && !selectedGroup) {
    titleEl.innerHTML = `Artistas (<span id="audio-count">${audioTracks.length}</span>)`;
    renderGroupList('artist', query, list);
    return;
  }

  if (currentFilter === 'genre' && !selectedGroup) {
    titleEl.innerHTML = `Géneros (<span id="audio-count">${audioTracks.length}</span>)`;
    renderGroupList('genre', query, list);
    return;
  }

  if (currentFilter === 'playlist' && !selectedGroup) {
    titleEl.innerHTML = `Playlists`;
    const names = Object.keys(playlists).filter(n => n.toLowerCase().includes(query));
    if (names.length === 0) {
      list.innerHTML = '<li class="empty-msg">Crea una playlist arriba para empezar.</li>';
      return;
    }
    names.forEach(name => {
      const li = document.createElement('li');
      li.className = 'media-item';
      li.innerHTML = `
        <div class="item-main">
          <span class="item-title">${name}</span>
          <span class="item-sub">${playlists[name].length} canciones</span>
        </div>
        <div class="item-actions">
          <button type="button" class="item-btn del-btn del-pl">✕</button>
        </div>
      `;
      li.querySelector('.item-main').addEventListener('click', () => {
        selectedGroup = name;
        renderAudioView();
      });
      li.querySelector('.del-pl').addEventListener('click', (e) => {
        e.stopPropagation();
        delete playlists[name];
        savePlaylists();
        renderAudioView();
      });
      list.appendChild(li);
    });
    return;
  }

  let indices = audioTracks.map((_, i) => i);
  if (selectedGroup) {
    filterLabel.textContent = selectedGroup;
    if (currentFilter === 'artist') indices = indices.filter(i => audioTracks[i].artist === selectedGroup);
    else if (currentFilter === 'genre') indices = indices.filter(i => audioTracks[i].genre === selectedGroup);
    else if (currentFilter === 'playlist') {
      const ids = playlists[selectedGroup] || [];
      indices = indices.filter(i => ids.includes(audioTracks[i].id));
    }
  }

  indices = indices.filter(i => {
    const t = audioTracks[i];
    return t.title.toLowerCase().includes(query) ||
           t.artist.toLowerCase().includes(query) ||
           t.genre.toLowerCase().includes(query);
  });

  playQueue = indices;
  titleEl.innerHTML = `${selectedGroup ? selectedGroup : 'Todas'} (<span id="audio-count">${indices.length}</span>)`;

  if (indices.length === 0) {
    list.innerHTML = '<li class="empty-msg">No hay canciones para mostrar.</li>';
    return;
  }

  indices.forEach(idx => {
    const t = audioTracks[idx];
    const li = document.createElement('li');
    li.className = 'media-item' + (idx === currentIndex ? ' active' : '');
    const plActionLabel = (currentFilter === 'playlist' && selectedGroup) ? '−PL' : '+PL';
    li.innerHTML = `
      <div class="item-main">
        <span class="item-title">${t.title}</span>
        <span class="item-sub">${t.artist} · ${t.genre}</span>
      </div>
      <div class="item-actions">
        <button type="button" class="item-btn pl-btn" title="Playlist">${plActionLabel}</button>
        <button type="button" class="item-btn edit-btn" title="Editar artista/género">✎</button>
        <button type="button" class="item-btn del-btn rm-btn" title="Borrar canción">✕</button>
      </div>
    `;
    li.querySelector('.item-main').addEventListener('click', () => loadAudio(idx, true));

    li.querySelector('.pl-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentFilter === 'playlist' && selectedGroup) {
        playlists[selectedGroup] = (playlists[selectedGroup] || []).filter(id => id !== t.id);
        savePlaylists();
        renderAudioView();
      } else {
        addTrackToPlaylistPrompt(t.id);
      }
    });

    li.querySelector('.edit-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const newArtist = prompt('Artista:', t.artist);
      const newGenre = prompt('Género:', t.genre);
      if (newArtist !== null && newArtist.trim()) t.artist = newArtist.trim();
      if (newGenre !== null && newGenre.trim()) t.genre = newGenre.trim();
      dbUpdateMeta(t.id, t.artist, t.genre);
      if (idx === currentIndex) updateNowPlayingUI(t);
      renderAudioView();
    });

    li.querySelector('.rm-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm(`¿Eliminar "${t.title}"?`)) deleteTrack(idx);
    });

    list.appendChild(li);
  });
}

function dbUpdateMeta(id, artist, genre) {
  if (!db) return;
  const tx = db.transaction(DB_STORE, 'readwrite');
  const store = tx.objectStore(DB_STORE);
  const req = store.get(id);
  req.onsuccess = () => {
    const rec = req.result;
    if (rec) {
      rec.artist = artist;
      rec.genre = genre;
      store.put(rec);
    }
  };
}

function deleteTrack(idx) {
  const track = audioTracks[idx];
  if (!track) return;
  dbDeleteTrack(track.id);
  Object.keys(playlists).forEach(pl => {
    playlists[pl] = playlists[pl].filter(id => id !== track.id);
  });
  savePlaylists();

  audioTracks.splice(idx, 1);
  if (idx === currentIndex) {
    audio.pause();
    audio.src = '';
    currentIndex = -1;
    document.getElementById('btn-play').textContent = '▶';
    document.getElementById('track-title').textContent = 'Sin pista cargada';
    document.getElementById('track-artist').textContent = 'Carga música local de tu celular';
    document.getElementById('track-meta').textContent = '';
  } else if (idx < currentIndex) {
    currentIndex--;
  }
  renderAudioView();
}

function renderGroupList(field, query, listEl) {
  const counts = {};
  audioTracks.forEach(t => {
    const key = t[field] || (field === 'artist' ? 'Artista desconocido' : 'Sin género');
    counts[key] = (counts[key] || 0) + 1;
  });
  const keys = Object.keys(counts)
    .filter(k => k.toLowerCase().includes(query))
    .sort((a, b) => a.localeCompare(b));

  if (keys.length === 0) {
    listEl.innerHTML = '<li class="empty-msg">Carga música para ver esta lista.</li>';
    return;
  }

  keys.forEach(key => {
    const li = document.createElement('li');
    li.className = 'media-item';
    li.innerHTML = `
      <div class="item-main">
        <span class="item-title">${key}</span>
        <span class="item-sub">${counts[key]} canciones</span>
      </div>
    `;
    li.addEventListener('click', () => { selectedGroup = key; renderAudioView(); });
    listEl.appendChild(li);
  });
}

function addTrackToPlaylistPrompt(trackId) {
  const names = Object.keys(playlists);
  const msg = names.length
    ? `Nombre de la playlist (existentes: ${names.join(', ')}):`
    : 'Escribe un nombre para crear tu primera playlist:';
  const name = prompt(msg);
  if (!name || !name.trim()) return;
  const clean = name.trim();
  if (!playlists[clean]) playlists[clean] = [];
  if (!playlists[clean].includes(trackId)) playlists[clean].push(trackId);
  savePlaylists();
}

function updateNowPlayingUI(track) {
  document.getElementById('track-title').textContent = track.title;
  document.getElementById('track-artist').textContent = track.artist;
  document.getElementById('track-meta').textContent = track.genre !== 'Sin género' ? track.genre : '';

  const img = document.getElementById('cover-img');
  const glyph = document.getElementById('cover-glyph');
  if (track.coverUrl) {
    img.src = track.coverUrl;
    img.style.display = 'block';
    glyph.style.display = 'none';
  } else {
    img.style.display = 'none';
    glyph.style.display = 'block';
  }
}

function loadAudio(index, autoPlay = true) {
  if (index < 0 || index >= audioTracks.length) return;
  currentIndex = index;
  const track = audioTracks[index];
  audio.src = track.url;
  updateNowPlayingUI(track);
  updateMediaSession(track);
  renderAudioView();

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
  const q = playQueue.length ? playQueue : audioTracks.map((_, i) => i);
  const pos = q.indexOf(currentIndex);
  loadAudio(q[(pos - 1 + q.length) % q.length], true);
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
  if (isRepeat) { audio.currentTime = 0; audio.play(); return; }
  const q = playQueue.length ? playQueue : audioTracks.map((_, i) => i);
  if (isShuffle) loadAudio(q[Math.floor(Math.random() * q.length)], true);
  else {
    const pos = q.indexOf(currentIndex);
    loadAudio(q[(pos + 1) % q.length], true);
  }
}

audio.addEventListener('ended', playNext);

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

function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.coverUrl ? [{ src: track.coverUrl }] : [{ src: './image/icon.png', sizes: '512x512', type: 'image/png' }]
  });
  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', () => document.getElementById('btn-prev').click());
  navigator.mediaSession.setActionHandler('nexttrack', playNext);
}

// ===== VIDEO =====
document.getElementById('video-input').addEventListener('change', e => {
  const files = Array.from(e.target.files).filter(f =>
    f.type.startsWith('video/') || /\.(mp4|webm|mov|mkv|avi)$/i.test(f.name)
  );
  files.forEach(file => {
    videoTracks.push({ name: file.name.replace(/\.[^/.]+$/, ''), url: URL.createObjectURL(file) });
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
    li.innerHTML = `
      <div class="item-main"><span class="item-title">${track.name}</span></div>
      <div class="item-actions"><button type="button" class="item-btn del-btn">✕</button></div>
    `;
    li.querySelector('.item-main').addEventListener('click', () => {
      audio.pause();
      document.getElementById('btn-play').textContent = '▶';
      video.src = track.url;
      document.getElementById('video-title').textContent = track.name;
      video.play();
    });
    li.querySelector('.del-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      videoTracks.splice(i, 1);
      renderVideoList();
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
  lyricsData.forEach(line => {
    const p = document.createElement('p');
    p.className = 'lyric-line';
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

// ===== BANNER INSTALACIÓN PWA =====
let deferredPrompt;
const installBanner = document.getElementById('install-banner');
const installBtn = document.getElementById('btn-install-now');
const installClose = document.getElementById('install-close');

function closeInstallBanner() {
  if (installBanner) installBanner.style.display = 'none';
  localStorage.setItem('badcraker_banner_dismissed', String(Date.now()));
}

if (installClose) installClose.addEventListener('click', closeInstallBanner);

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  const dismissedAt = parseInt(localStorage.getItem('badcraker_banner_dismissed') || '0', 10);
  if (Date.now() - dismissedAt > 7 * 86400000) installBanner.style.display = 'flex';
});

if (installBtn) {
  installBtn.addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') closeInstallBanner();
      deferredPrompt = null;
    } else {
      alert("Para instalar Reproductor BADCRAKER:\n\n• En Android (Chrome): Pulsa los 3 puntos (⋮) y selecciona 'Instalar aplicación'.");
    }
  });
}

window.addEventListener('appinstalled', () => { closeInstallBanner(); deferredPrompt = null; });