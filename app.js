'use strict';
const $ = id => document.getElementById(id);
const estado = t => { $('estado').textContent = t; };
const MAX_BYTES = 500 * 1024 * 1024;   // espacio máximo para grabaciones
const MAX_CLIP = 60000, COLA = 8000, DURACION_ALARMA = 30000, PAUSA_ALARMA = 60000;

/* ---------- Grabaciones (IndexedDB) ---------- */
const db = new Promise((ok, mal) => {
  const r = indexedDB.open('vigilancia', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => mal(r.error);
});
async function tienda(modo, accion) {
  const t = (await db).transaction('clips', modo);
  const r = accion(t.objectStore('clips'));
  return new Promise((ok, mal) => { t.oncomplete = () => ok(r.result); t.onerror = () => mal(t.error); });
}
const todos = () => tienda('readonly', s => s.getAll());
async function guardar(clip) {
  await tienda('readwrite', s => s.put(clip));
  const lista = (await todos()).sort((a, b) => b.id - a.id);
  let total = 0;
  for (const c of lista) {
    total += c.blob.size;
    if (total > MAX_BYTES && c.id !== clip.id) await tienda('readwrite', s => s.delete(c.id));
  }
  pintar();
}
const nombreArchivo = c => {
  const d = new Date(c.id - new Date().getTimezoneOffset() * 60000).toISOString();
  return `persona-${d.slice(0, 19).replace(/[T:]/g, '-')}.${c.blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
};
function descargar(c) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(c.blob); a.download = nombreArchivo(c); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function pintar() {
  const lista = (await todos()).sort((a, b) => b.id - a.id);
  $('lista').replaceChildren(...lista.map(c => {
    const li = document.createElement('li');
    const txt = document.createElement('span');
    txt.textContent = `${new Date(c.id).toLocaleString('es')} · ${(c.blob.size / 1048576).toFixed(1)} MB`;
    const boton = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; return b; };
    li.append(txt,
      boton('Ver', () => {
        li.querySelector('video')?.remove();
        const v = document.createElement('video');
        v.controls = true; v.autoplay = true; v.src = URL.createObjectURL(c.blob); li.append(v);
      }),
      boton('Descargar', () => descargar(c)),
      boton('Borrar', async () => { await tienda('readwrite', s => s.delete(c.id)); pintar(); }));
    return li;
  }));
}

/* ---------- Alarma ---------- */
let audio, sirena, finSirena;
function desbloquearAudio() { audio ||= new AudioContext(); audio.resume(); }
function sonar() {
  desbloquearAudio();
  $('alerta').hidden = false;
  navigator.vibrate?.([400, 200, 400]);
  clearTimeout(finSirena); finSirena = setTimeout(callar, DURACION_ALARMA);
  if (sirena) return;
  const osc = audio.createOscillator(), vol = audio.createGain();
  osc.type = 'square'; vol.gain.value = 0.6; osc.connect(vol).connect(audio.destination);
  let alto = false;
  const paso = setInterval(() => { alto = !alto; osc.frequency.value = alto ? 1200 : 700; }, 350);
  osc.frequency.value = 700; osc.start();
  sirena = () => { clearInterval(paso); osc.stop(); };
}
function callar() { sirena?.(); sirena = null; clearTimeout(finSirena); $('alerta').hidden = true; }

/* ---------- Conexión ---------- */
function crearPeer(id) {
  const op = { config: { iceServers: CONFIG.iceServers }, ...(CONFIG.servidor || {}) };
  const p = id ? new Peer(id, op) : new Peer(op);
  p.on('disconnected', () => setTimeout(() => { if (!p.destroyed) p.reconnect(); }, 3000));
  return p;
}

/* ---------- Modo cámara ---------- */
let flujo, peer, modelo, frente = false, luz = false, grabadora, ultimaVez = 0, silencioHasta = 0, seguidas = 0;
const visores = new Map();   // conexión -> llamada

async function abrirCamara() {
  const nuevo = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: frente ? 'user' : 'environment', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
    audio: true
  });
  flujo?.getTracks().forEach(t => t.stop());
  flujo = nuevo; luz = false;
  $('videoCam').srcObject = flujo;
  for (const llamada of visores.values()) {
    for (const s of llamada?.peerConnection?.getSenders() || []) {
      const t = flujo.getTracks().find(x => x.kind === s.track?.kind);
      if (t) s.replaceTrack(t);
    }
  }
}
async function linterna() {
  try { await flujo.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: !luz }] }); luz = !luz; }
  catch { estado('Este celular no permite encender la linterna desde aquí'); }
}
const enviar = (msg, c) => (c ? [c] : [...visores.keys()]).forEach(x => x.open && x.send(msg));
const informar = () => enviar({ t: 'estado', alarma: $('alarmaOn').checked, detectar: $('detectar').checked });

async function enviarClip(c, conexion) {
  enviar({ t: 'clip', id: c.id, tipo: c.blob.type, datos: await c.blob.arrayBuffer() }, conexion);
}

function empezarGrabacion() {
  const tipo = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t));
  const trozos = [], id = Date.now();
  const g = new MediaRecorder(flujo, { mimeType: tipo, videoBitsPerSecond: 600000 });
  g.ondataavailable = e => e.data.size && trozos.push(e.data);
  g.onstop = async () => {
    if (grabadora === g) grabadora = null;
    const clip = { id, blob: new Blob(trozos, { type: g.mimeType }) };
    await guardar(clip);
    await enviarClip(clip);
  };
  g.start(1000);
  grabadora = g;
  setTimeout(() => g.state !== 'inactive' && g.stop(), MAX_CLIP);
}

function hayPersona() {
  ultimaVez = Date.now();
  if (!grabadora) empezarGrabacion();
  if ($('alarmaOn').checked && Date.now() > silencioHasta) {
    if (!sirena) enviar({ t: 'alarma' });
    sonar();
  }
}

async function detectar(video) {
  const salida = tf.tidy(() => {
    const img = tf.image.resizeBilinear(tf.browser.fromPixels(video).toFloat(), [512, 512]).expandDims(0);
    return modelo.execute(img, 'tower_0/detections');
  });
  const filas = (await salida.array())[0];
  salida.dispose();
  // cada fila: x1, y1, x2, y2, confianza, clase (0 = persona)
  const min = Number($('sensibilidad').value);
  return filas.filter(f => f[5] === 0 && f[4] >= min);
}

async function vigilar() {
  const v = $('videoCam'), lienzo = $('cajas'), g = lienzo.getContext('2d');
  try {
    if ($('detectar').checked && v.videoWidth && !document.hidden) {
      const personas = await detectar(v);
      lienzo.width = v.videoWidth; lienzo.height = v.videoHeight;
      g.strokeStyle = '#ff5252'; g.lineWidth = 4;
      for (const [x1, y1, x2, y2] of personas) {
        const kx = lienzo.width / 512, ky = lienzo.height / 512;
        g.strokeRect(x1 * kx, y1 * ky, (x2 - x1) * kx, (y2 - y1) * ky);
      }
      seguidas = personas.length ? seguidas + 1 : 0;
      if (seguidas >= 2) hayPersona();   // dos lecturas seguidas evitan falsas alarmas
    } else { g.clearRect(0, 0, lienzo.width, lienzo.height); seguidas = 0; }
    if (grabadora?.state === 'recording' && Date.now() - ultimaVez > COLA) grabadora.stop();
  } catch (e) { console.error(e); estado('Error en el detector: ' + e.message); }
  setTimeout(vigilar, 600);
}

function atender(c) {
  visores.set(c, null);
  c.on('open', () => {
    visores.set(c, peer.call(c.peer, flujo));
    estado(`Vigilando · ${visores.size} visor(es)`);
    informar();
  });
  c.on('data', async m => {
    if (m.t === 'hola') {   // manda las grabaciones que al visor le faltan (máximo 10)
      const faltan = (await todos()).filter(x => !m.tengo.includes(x.id)).sort((a, b) => b.id - a.id).slice(0, 10);
      for (const clip of faltan) await enviarClip(clip, c);
    }
    if (m.t === 'cmd') {
      if (m.cmd === 'linterna') await linterna();
      if (m.cmd === 'sonar') sonar();
      if (m.cmd === 'alarma') { $('alarmaOn').checked = !$('alarmaOn').checked; if (!$('alarmaOn').checked) callar(); informar(); }
      if (m.cmd === 'callar') { callar(); silencioHasta = Date.now() + PAUSA_ALARMA; }
    }
  });
  c.on('close', () => { visores.get(c)?.close(); visores.delete(c); estado(`Vigilando · ${visores.size} visor(es)`); });
}

function codigoNuevo() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(16))].map(n => letras[n % letras.length]).join('');
}
const despierto = () => navigator.wakeLock?.request('screen').catch(() => {});

async function modoCamara() {
  desbloquearAudio();
  estado('Abriendo la cámara…');
  try { await abrirCamara(); } catch (e) { estado('No pude usar la cámara: ' + e.message); return; }
  $('inicio').hidden = true; $('camara').hidden = false; $('grabaciones').hidden = false;
  despierto();
  document.addEventListener('visibilitychange', () => !document.hidden && despierto());
  navigator.storage?.persist?.();
  const codigo = localStorage.codigo ||= codigoNuevo();
  $('codigo').textContent = codigo;
  peer = crearPeer('vig-' + codigo);
  peer.on('open', () => estado('Vigilando · 0 visor(es)'));
  peer.on('connection', atender);
  peer.on('error', e => {
    estado('Sin conexión con el servidor (' + e.type + '). La grabación sigue.');
    if (e.type === 'unavailable-id' || peer.destroyed) setTimeout(() => location.reload(), 15000);
  });
  estado('Cargando el detector…');
  try {
    modelo = await tf.loadGraphModel('modelo/centernet.json');
    estado('Vigilando');
    vigilar();
  } catch (e) { estado('No se pudo cargar el detector: ' + e.message); }
  setInterval(informar, 5000);
}

/* ---------- Modo visor ---------- */
let conexion, visorPeer, ultimoLatido = 0;

function conectar(codigo) {
  visorPeer?.destroy();
  ultimoLatido = Date.now();
  estado('Conectando…');
  const p = visorPeer = crearPeer();
  p.on('open', () => {
    const c = conexion = p.connect('vig-' + codigo, { reliable: true });
    c.on('open', async () => c.send({ t: 'hola', tengo: (await todos()).map(x => x.id) }));
    c.on('data', async m => {
      ultimoLatido = Date.now();
      if (m.t === 'estado') estado(`En vivo · alarma ${m.alarma ? 'activada' : 'apagada'}${m.detectar ? '' : ' · sin detección'}`);
      if (m.t === 'alarma') {
        sonar();
        if (window.Notification?.permission === 'granted') try { new Notification('Persona detectada'); } catch {}
      }
      if (m.t === 'clip') {
        const clip = { id: m.id, blob: new Blob([m.datos], { type: m.tipo }) };
        await guardar(clip);
        if ($('descargar').checked) descargar(clip);
      }
    });
  });
  p.on('call', llamada => {
    llamada.answer();
    llamada.on('stream', s => { $('videoVis').srcObject = s; $('videoVis').play().catch(() => {}); });
  });
  p.on('error', e => estado(e.type === 'peer-unavailable' ? 'La cámara no está conectada. Reintentando…' : 'Sin conexión (' + e.type + '). Reintentando…'));
}

function modoVisor(codigoInicial) {
  $('inicio').hidden = true; $('visor').hidden = false; $('grabaciones').hidden = false;
  let codigo = codigoInicial || localStorage.ver || '';
  $('entrada').value = codigo;
  const usar = () => {
    codigo = $('entrada').value.trim().toLowerCase();
    localStorage.ver = codigo; conectar(codigo);
  };
  $('conectar').onsubmit = e => {
    e.preventDefault(); desbloquearAudio();
    window.Notification?.requestPermission();
    usar();
  };
  if (codigo) usar();
  setInterval(() => { if (codigo && Date.now() - ultimoLatido > 20000) conectar(codigo); }, 5000);
}

/* ---------- Botones ---------- */
$('irCamara').onclick = modoCamara;
$('irVisor').onclick = () => { desbloquearAudio(); modoVisor(); };
$('girar').onclick = async () => {
  grabadora?.stop(); frente = !frente;
  try { await abrirCamara(); } catch (e) { estado('No pude cambiar de cámara: ' + e.message); }
};
$('linterna').onclick = linterna;
$('alarmaOn').onchange = () => { if (!$('alarmaOn').checked) callar(); informar(); };
$('detectar').onchange = informar;
$('oscurecer').onclick = () => { $('negro').hidden = false; };
$('negro').onclick = () => { $('negro').hidden = true; };
$('silenciar').onclick = () => {
  callar();
  if (conexion?.open) conexion.send({ t: 'cmd', cmd: 'callar' });
  else silencioHasta = Date.now() + PAUSA_ALARMA;
};
$('sonido').onclick = () => { desbloquearAudio(); const v = $('videoVis'); v.muted = !v.muted; v.play(); $('sonido').textContent = v.muted ? '🔊 Activar sonido' : '🔇 Quitar sonido'; };
document.querySelectorAll('[data-cmd]').forEach(b => b.onclick = () => conexion?.open && conexion.send({ t: 'cmd', cmd: b.dataset.cmd }));
$('copiar').onclick = async () => {
  const enlace = location.href.split('#')[0] + '#ver=' + localStorage.codigo;
  try { await navigator.clipboard.writeText(enlace); estado('Enlace copiado'); } catch { prompt('Copia este enlace:', enlace); }
};
pintar();
if (location.hash.startsWith('#ver=')) modoVisor(location.hash.slice(5));
