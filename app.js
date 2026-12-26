'use strict';
const $ = id => document.getElementById(id);
const estado = t => { $('estado').textContent = t; };
const MAX_BYTES = 500 * 1024 * 1024;
const MAX_CLIP = 60000, COLA = 8000, DURACION_ALARMA = 30000, PAUSA_ALARMA = 60000;
const CALIDADES = {
  baja:  { ancho: 320,  alto: 240, cps: 10, bits: 200000 },
  media: { ancho: 640,  alto: 480, cps: 15, bits: 600000 },
  alta:  { ancho: 1280, alto: 720, cps: 24, bits: 1800000 }
};
const AJUSTES = { calidad: 'media', sensibilidad: 6, detectar: true, movimiento: false, alarma: true,
  horario: false, desde: '22:00', hasta: '06:00', nombre: 'Mi cámara', zona: null };
let aj = { ...AJUSTES };
try { aj = { ...aj, ...JSON.parse(localStorage.ajustes || '{}') }; } catch {}
let modo = null;   // 'camara' o 'visor'

/* ---------- Eventos guardados (IndexedDB) ---------- */
const db = new Promise((ok, mal) => {
  const r = indexedDB.open('vigilancia', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => mal(r.error);
});
async function tienda(modoBD, accion) {
  const t = (await db).transaction('clips', modoBD);
  const r = accion(t.objectStore('clips'));
  return new Promise((ok, mal) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => mal(t.error); });
}
const todos = () => tienda('readonly', s => s.getAll());
async function guardar(clip) {
  await tienda('readwrite', s => s.put(clip));
  let total = 0;
  for (const c of (await todos()).sort((a, b) => b.id - a.id)) {
    total += c.blob.size;
    if (total > MAX_BYTES && c.id !== clip.id) await tienda('readwrite', s => s.delete(c.id));
  }
  await pintar();
}
function descargarBlob(blob, nombre) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const sello = t => new Date(t - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, '-');
const bajarClip = c => descargarBlob(c.blob, `${c.clase || 'persona'}-${sello(c.id)}.${c.blob.type.includes('mp4') ? 'mp4' : 'webm'}`);
let urls = [];
async function pintar() {
  const lista = (await todos()).sort((a, b) => b.id - a.id);
  const hoy = lista.filter(c => new Date(c.id).toDateString() === new Date().toDateString()).length;
  $('resumen').textContent = `${hoy} hoy · ${lista.length} en total · ${(lista.reduce((n, c) => n + c.blob.size, 0) / 1048576).toFixed(1)} MB`;
  urls.forEach(URL.revokeObjectURL); urls = [];
  const url = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
  const filtro = $('filtro').value;
  $('lista').replaceChildren(...lista.filter(c => !filtro || (c.clase || 'persona') === filtro).map(c => {
    const li = document.createElement('li');
    const img = document.createElement('img'); img.alt = '';
    if (c.mini) img.src = c.mini;
    const txt = document.createElement('span');
    txt.textContent = `${c.clase === 'movimiento' ? '🌀 Movimiento' : '🧍 Persona'} · ${new Date(c.id).toLocaleString('es')}`;
    const boton = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; return b; };
    li.append(img, txt,
      boton('▶', () => {
        li.querySelector('video')?.remove();
        const v = document.createElement('video');
        v.controls = true; v.autoplay = true; v.src = url(c.blob); li.append(v);
      }),
      boton('⬇', () => bajarClip(c)),
      boton('🗑', async () => { await tienda('readwrite', s => s.delete(c.id)); pintar(); }));
    return li;
  }));
}

/* ---------- Alarma ---------- */
let audio, sirena, finSirena;
function desbloquearAudio() { audio ||= new AudioContext(); audio.resume(); }
function sonar() {
  desbloquearAudio();
  $('alerta').hidden = false;
  clearTimeout(finSirena); finSirena = setTimeout(callar, DURACION_ALARMA);
  if (sirena) return;
  navigator.vibrate?.([400, 200, 400]);
  const osc = audio.createOscillator(), vol = audio.createGain();
  osc.type = 'square'; vol.gain.value = 0.6; osc.connect(vol).connect(audio.destination);
  let subir = false;
  const paso = setInterval(() => { subir = !subir; osc.frequency.value = subir ? 1200 : 700; }, 350);
  osc.frequency.value = 700; osc.start();
  sirena = () => { clearInterval(paso); osc.stop(); };
}
function callar() { sirena?.(); sirena = null; clearTimeout(finSirena); $('alerta').hidden = true; }
function enHorario() {
  if (!aj.horario) return true;
  const ahora = new Date().toTimeString().slice(0, 5);
  return aj.desde <= aj.hasta ? ahora >= aj.desde && ahora < aj.hasta : ahora >= aj.desde || ahora < aj.hasta;
}

/* ---------- Ajustes ---------- */
function mostrarAjustes() {
  document.querySelectorAll('[data-aj]').forEach(e => {
    if (e === document.activeElement) return;
    if (e.type === 'checkbox') e.checked = aj[e.dataset.aj]; else e.value = aj[e.dataset.aj];
  });
  $('nivel').textContent = aj.sensibilidad + ' de 10';
  $('nombreVivo').textContent = aj.nombre;
  $('armar').classList.toggle('activo', aj.alarma);
}
async function cambiar(cambios) {
  if (modo === 'visor') { orden({ cmd: 'ajustes', cambios }); return; }
  const antes = aj.calidad;
  aj = { ...aj, ...cambios };
  localStorage.ajustes = JSON.stringify(aj);
  if (!aj.alarma) callar();
  mostrarAjustes(); dibujar([]);
  if (aj.calidad !== antes) await aplicarCalidad();
  informar();
}

/* ---------- Conexión ---------- */
function crearPeer(id) {
  const op = { config: { iceServers: CONFIG.iceServers }, ...(CONFIG.servidor || {}) };
  const p = id ? new Peer(id, op) : new Peer(op);
  p.on('disconnected', () => setTimeout(() => { if (!p.destroyed && p.disconnected) p.reconnect(); }, 3000));
  return p;
}

/* ---------- Modo cámara ---------- */
let flujo, peer, modelo, frente = false, luz = false, grabacion = null, ultimaVez = 0, silencioHasta = 0, seguidas = 0, movidas = 0, anterior = null, bateria = '';
const visores = new Map();   // id del visor -> { control, clips, llamada }

async function abrirCamara() {
  const q = CALIDADES[aj.calidad];
  const nuevo = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: frente ? 'user' : 'environment', width: { ideal: q.ancho }, height: { ideal: q.alto }, frameRate: { ideal: q.cps } },
    audio: { echoCancellation: true, noiseSuppression: true }
  });
  flujo?.getTracks().forEach(t => { t.onended = null; t.stop(); });
  flujo = nuevo; luz = false; anterior = null; $('linterna').classList.remove('activo');
  // si el sistema corta la cámara (llamada, otra app), se vuelve a abrir sola
  flujo.getTracks().forEach(t => { t.onended = () => reabrir(); });
  $('video').srcObject = flujo;
  for (const v of visores.values()) {
    for (const s of v.llamada?.peerConnection?.getSenders() || []) {
      const t = flujo.getTracks().find(x => x.kind === s.track?.kind);
      if (t) await s.replaceTrack(t);
    }
    limitar(v.llamada);
  }
}
let reabriendo = false;
async function reabrir() {
  if (reabriendo) return;
  reabriendo = true;
  pararGrabacion();
  try { await abrirCamara(); estado('Cámara recuperada'); }
  catch { estado('Cámara ocupada. Reintentando…'); setTimeout(reabrir, 5000); }
  reabriendo = false;
}
function limitar(llamada) {
  for (const s of llamada?.peerConnection?.getSenders() || []) {
    if (s.track?.kind !== 'video') continue;
    const p = s.getParameters();
    if (!p.encodings?.length) continue;
    p.encodings[0].maxBitrate = CALIDADES[aj.calidad].bits;
    s.setParameters(p).catch(() => {});
  }
}
async function aplicarCalidad() {
  if (!flujo) return;
  pararGrabacion();
  try { await abrirCamara(); } catch (e) { estado('No pude cambiar la calidad: ' + e.message); reabrir(); }
}
async function linterna() {
  try { await flujo.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: !luz }] }); luz = !luz; $('linterna').classList.toggle('activo', luz); }
  catch { estado('Este equipo no permite encender la linterna'); }
}
async function girar() {
  pararGrabacion(); frente = !frente;
  try { await abrirCamara(); } catch { frente = !frente; estado('No pude cambiar de cámara'); reabrir(); }
}
const enviar = msg => visores.forEach(v => v.control?.open && v.control.send(msg));
const informar = () => enviar({ t: 'estado', aj, bateria, grabando: !!grabacion });

function miniatura() {
  const c = document.createElement('canvas'); c.width = 160; c.height = 120;
  c.getContext('2d').drawImage($('video'), 0, 0, 160, 120);
  return c.toDataURL('image/jpeg', 0.6);
}
function empezarGrabacion(clase) {
  const tipo = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t));
  const trozos = [], actual = { id: Date.now(), clase, mini: miniatura() };
  const g = new MediaRecorder(flujo, { mimeType: tipo, videoBitsPerSecond: CALIDADES[aj.calidad].bits });
  g.ondataavailable = e => e.data.size && trozos.push(e.data);
  g.onstop = async () => {
    if (grabacion === actual) { grabacion = null; $('rec').hidden = true; }
    if (!trozos.length) return;
    const clip = { id: actual.id, clase: actual.clase, mini: actual.mini, blob: new Blob(trozos, { type: g.mimeType }) };
    try { await guardar(clip); } catch { estado('No hay espacio para guardar la grabación'); }
    for (const v of visores.values()) enviarClip(clip, v);
  };
  g.start(1000);
  actual.g = g; grabacion = actual; $('rec').hidden = false;
  setTimeout(() => g.state !== 'inactive' && g.stop(), MAX_CLIP);
}
function pararGrabacion() {
  if (grabacion?.g.state === 'recording') grabacion.g.stop();
  grabacion = null; $('rec').hidden = true;
}
async function enviarClip(c, v) {
  if (!v.clips?.open) return;
  v.clips.send({ id: c.id, clase: c.clase, mini: c.mini, tipo: c.blob.type, datos: await c.blob.arrayBuffer() });
}
function registrar(clase) {
  ultimaVez = Date.now();
  if (!grabacion) empezarGrabacion(clase);
  else if (clase === 'persona') grabacion.clase = 'persona';
  if (clase === 'persona' && aj.alarma && enHorario() && Date.now() > silencioHasta) {
    if (!sirena) enviar({ t: 'alarma' });
    sonar();
  }
}

/* ---------- Detección ---------- */
const enZona = (x, y) => !aj.zona || (x >= aj.zona[0] && x <= aj.zona[2] && y >= aj.zona[1] && y <= aj.zona[3]);
const mini = document.createElement('canvas'); mini.width = 96; mini.height = 72;
const miniCtx = mini.getContext('2d', { willReadFrequently: true });

// Compara con la imagen anterior. Devuelve cuánto cambió, dónde y cuánta luz hay.
function mirarCambios(v) {
  miniCtx.drawImage(v, 0, 0, 96, 72);
  const d = miniCtx.getImageData(0, 0, 96, 72).data, gris = new Uint8Array(96 * 72);
  let luzTotal = 0, cambios = 0, total = 0, x1 = 96, y1 = 72, x2 = 0, y2 = 0;
  const umbral = 34 - aj.sensibilidad * 2;
  for (let i = 0; i < gris.length; i++) {
    gris[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
    luzTotal += gris[i];
    const x = i % 96, y = (i / 96) | 0;
    if (!enZona(x / 96, y / 72)) continue;
    total++;
    if (anterior && Math.abs(gris[i] - anterior[i]) > umbral) {
      cambios++; x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y);
    }
  }
  anterior = gris;
  const parte = cambios / (total || 1);
  return {
    luz: luzTotal / gris.length,
    // si cambia casi toda la imagen es un cambio de luz, no alguien moviéndose
    hay: parte > 0.002 * (12 - aj.sensibilidad) && parte < 0.7,
    caja: [x1 / 96, y1 / 72, (x2 + 1) / 96, (y2 + 1) / 72]
  };
}

// Busca personas en un recorte [x1,y1,x2,y2] de la imagen (medidas de 0 a 1).
async function buscar(v, [a, b, c, d], brillo) {
  const salida = tf.tidy(() => {
    const img = tf.browser.fromPixels(v).toFloat();
    const [h, w] = img.shape;
    const x = Math.floor(a * w), y = Math.floor(b * h);
    const parte = img.slice([y, x, 0], [Math.max(8, Math.floor(d * h) - y), Math.max(8, Math.floor(c * w) - x), 3]);
    return modelo.execute(tf.image.resizeBilinear(parte.mul(brillo).clipByValue(0, 255), [512, 512]).expandDims(0), 'tower_0/detections');
  });
  const filas = (await salida.array())[0];
  salida.dispose();
  const min = 0.6 - aj.sensibilidad * 0.035;
  // fila: x1, y1, x2, y2, confianza, clase (0 = persona)
  return filas.filter(f => f[5] === 0 && f[4] >= min).map(f => ({
    caja: [a + f[0] / 512 * (c - a), b + f[1] / 512 * (d - b), a + f[2] / 512 * (c - a), b + f[3] / 512 * (d - b)],
    seguro: f[4] >= min + 0.2
  })).filter(p => enZona((p.caja[0] + p.caja[2]) / 2, (p.caja[1] + p.caja[3]) / 2));
}
// Recorte ampliado alrededor del movimiento: ayuda a ver personas lejanas.
function ampliar([a, b, c, d]) {
  const lado = Math.min(1, Math.max(0.45, (c - a) * 1.6, (d - b) * 1.3));
  const x = Math.min(1 - lado, Math.max(0, (a + c - lado) / 2)), y = Math.min(1 - lado, Math.max(0, (b + d - lado) / 2));
  return [x, y, x + lado, y + lado];
}

// El lienzo se ajusta a la imagen visible del video
function dibujar(personas) {
  const v = $('video'), c = $('capa');
  if (!v.videoWidth) return;
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.style.top = v.offsetTop + 'px'; c.style.height = v.offsetHeight + 'px';
  const g = c.getContext('2d');
  const rect = ([a, b, x, y], color) => { g.strokeStyle = color; g.lineWidth = 3; g.strokeRect(a * c.width, b * c.height, (x - a) * c.width, (y - b) * c.height); };
  if (modo === 'camara' && aj.zona) rect(aj.zona, '#ff9f2e');
  personas.forEach(p => rect(p.caja, '#ff5252'));
}

async function vigilar() {
  if (modo !== 'camara') return;
  const v = $('video');
  try {
    if (aj.detectar && v.videoWidth && !document.hidden && !marcando) {
      const cambio = mirarCambios(v);
      const brillo = cambio.luz < 70 ? Math.min(2.5, 90 / (cambio.luz + 5)) : 1;   // aclara de noche
      let personas = [];
      if (modelo) {
        personas = await buscar(v, [0, 0, 1, 1], Math.max(1, brillo));
        if (!personas.length && cambio.hay) personas = await buscar(v, ampliar(cambio.caja), Math.max(1, brillo));
      }
      dibujar(personas);
      seguidas = personas.length ? seguidas + 1 : 0;
      movidas = cambio.hay ? movidas + 1 : 0;
      if (seguidas >= 2 || personas.some(p => p.seguro)) registrar('persona');
      else if (aj.movimiento && movidas >= 2) registrar('movimiento');
    } else { seguidas = movidas = 0; anterior = null; }
    if (grabacion && Date.now() - ultimaVez > COLA) pararGrabacion();
  } catch (e) { console.error(e); estado('Error en el detector: ' + e.message); }
  setTimeout(vigilar, 400);
}

async function ejecutar(m) {
  if (m.cmd === 'linterna') await linterna();
  if (m.cmd === 'girar') await girar();
  if (m.cmd === 'sonar') sonar();
  if (m.cmd === 'callar') { callar(); silencioHasta = Date.now() + PAUSA_ALARMA; }
  if (m.cmd === 'ajustes') {
    const limpio = {};
    for (const k in m.cambios) if (k in AJUSTES && k !== 'zona') limpio[k] = m.cambios[k];
    if (limpio.calidad && !CALIDADES[limpio.calidad]) delete limpio.calidad;
    await cambiar(limpio);
  }
}
function quitarVisor(id) {
  const v = visores.get(id);
  if (!v) return;
  visores.delete(id);
  v.llamada?.close(); v.control?.close(); v.clips?.close();
  estado(`Vigilando · ${visores.size} visor(es)`);
}
function atender(c) {
  let v = visores.get(c.peer);
  if (!v) visores.set(c.peer, v = {});
  if (c.label === 'clips') {
    v.clips = c;
    c.on('data', async m => {   // el visor dice qué grabaciones tiene; se mandan las que faltan
      if (!Array.isArray(m?.tengo)) return;
      const faltan = (await todos()).filter(x => !m.tengo.includes(x.id)).sort((a, b) => b.id - a.id).slice(0, 10);
      for (const clip of faltan) await enviarClip(clip, v);
    });
    return;
  }
  v.control = c;
  c.on('open', () => {
    v.llamada = peer.call(c.peer, flujo);
    v.llamada.peerConnection.addEventListener('connectionstatechange', () => {
      const s = v.llamada?.peerConnection?.connectionState;
      if (s === 'connected') limitar(v.llamada);
      if (s === 'failed') quitarVisor(c.peer);
    });
    estado(`Vigilando · ${visores.size} visor(es)`);
    informar();
  });
  c.on('data', m => { v.visto = Date.now(); if (m.t === 'cmd') ejecutar(m); });
  v.visto = Date.now();
  c.on('close', () => quitarVisor(c.peer));
}

function codigoNuevo() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(16))].map(n => letras[n % letras.length]).join('');
}
function publicar() {
  const codigo = localStorage.codigo ||= codigoNuevo();
  $('codigo').textContent = codigo;
  const p = peer = crearPeer('vig-' + codigo);
  p.on('open', () => estado(`Vigilando · ${visores.size} visor(es)`));
  p.on('connection', atender);
  p.on('call', llamada => {   // el visor habla por la cámara
    if (!visores.has(llamada.peer)) return llamada.close();
    llamada.answer();
    llamada.on('stream', s => { $('voz').srcObject = s; $('voz').play().catch(() => {}); });
  });
  p.on('error', e => {
    if (e.type === 'peer-unavailable') return;
    estado('Sin conexión (' + e.type + '). Sigo vigilando y grabando.');
    // se reintenta sin recargar la página, para no dejar de vigilar
    setTimeout(() => { if (peer === p && (p.destroyed || e.type === 'unavailable-id')) { p.destroy(); publicar(); } }, 10000);
  });
}

const despierto = () => navigator.wakeLock?.request('screen').catch(() => {});
async function modoCamara() {
  desbloquearAudio();
  estado('Abriendo la cámara…');
  modo = 'camara';
  try { await abrirCamara(); } catch (e) { modo = null; estado('No pude usar la cámara: ' + e.message); return; }
  abrirPanel();
  despierto();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { despierto(); if (flujo.getTracks().some(t => t.readyState === 'ended')) reabrir(); } });
  navigator.storage?.persist?.();
  navigator.getBattery?.().then(b => {
    const ver = () => { bateria = `${b.charging ? '⚡' : '🔋'} ${Math.round(b.level * 100)}%`; $('bateria').textContent = bateria; };
    b.onlevelchange = b.onchargingchange = ver; ver();
  });
  publicar();
  setInterval(() => {
    for (const [id, v] of visores) if (Date.now() - v.visto > 90000) quitarVisor(id);
    informar();
  }, 5000);
  vigilar();
  try { modelo = await tf.loadGraphModel('modelo/centernet.json'); }
  catch (e) { estado('No se pudo cargar el detector. Recarga la página.'); }
}

/* ---------- Modo visor ---------- */
let control, visorPeer, codigo = '', ultimoLatido = 0, micro, hablando, pulsado = false;
const orden = m => control?.open ? control.send({ t: 'cmd', ...m }) : estado('Sin conexión con la cámara');

function conectar() {
  visorPeer?.destroy();
  ultimoLatido = Date.now();
  estado('Conectando…');
  const p = visorPeer = crearPeer();
  p.on('open', () => {
    const c = control = p.connect('vig-' + codigo, { reliable: true, label: 'control' });
    c.on('data', m => {
      ultimoLatido = Date.now();
      if (m.t === 'estado') {
        aj = { ...AJUSTES, ...m.aj }; mostrarAjustes();
        $('bateria').textContent = m.bateria; $('rec').hidden = !m.grabando;
        estado(`Conectado · alarma ${aj.alarma ? 'activada' : 'apagada'}`);
      }
      if (m.t === 'alarma') {
        sonar();
        if (window.Notification?.permission === 'granted') try { new Notification('Persona detectada', { body: aj.nombre }); } catch {}
      }
    });
    // las grabaciones van por un canal aparte para no frenar los controles
    const k = p.connect('vig-' + codigo, { reliable: true, label: 'clips' });
    k.on('open', async () => k.send({ tengo: (await todos()).map(x => x.id) }));
    k.on('data', async m => {
      const clip = { id: m.id, clase: m.clase, mini: String(m.mini).startsWith('data:image/') ? m.mini : '', blob: new Blob([m.datos], { type: m.tipo }) };
      await guardar(clip);
      if ($('descargar').checked) bajarClip(clip);
    });
  });
  p.on('call', llamada => {
    llamada.answer();
    llamada.on('stream', s => { if (visorPeer !== p) return; $('video').srcObject = s; $('video').play().catch(() => {}); });
  });
  p.on('error', e => estado(e.type === 'peer-unavailable' ? 'La cámara no está conectada. Reintentando…' : 'Sin conexión (' + e.type + '). Reintentando…'));
}
function modoVisor(inicial) {
  modo = 'visor';
  codigo = inicial || localStorage.ver || '';
  $('entrada').value = codigo;
  abrirPanel();
  const usar = () => { codigo = $('entrada').value.trim().toLowerCase(); localStorage.ver = codigo; conectar(); };
  $('conectar').onsubmit = e => { e.preventDefault(); desbloquearAudio(); window.Notification?.requestPermission(); usar(); };
  if (codigo) usar();
  setInterval(() => {
    if (control?.open) control.send({ t: 'latido' });
    if (codigo && Date.now() - ultimoLatido > 20000) conectar();
  }, 5000);
}

async function empezarAHablar(e) {
  e.preventDefault();
  if (!control?.open) return estado('Sin conexión con la cámara');
  pulsado = true;
  try { micro ||= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } }); }
  catch { return estado('No pude usar el micrófono'); }
  if (!pulsado || hablando) return;
  micro.getAudioTracks()[0].enabled = true;
  hablando = visorPeer.call('vig-' + codigo, micro);
  $('hablar').classList.add('activo');
}
function dejarDeHablar() {
  pulsado = false;
  if (micro) micro.getAudioTracks()[0].enabled = false;
  hablando?.close(); hablando = null;
  $('hablar').classList.remove('activo');
}

/* ---------- Zona de vigilancia ---------- */
let marcando = false, inicioZona = null;
const punto = e => { const r = $('capa').getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height].map(n => Math.min(1, Math.max(0, n))); };
$('zona').onclick = () => { marcando = true; estado('Arrastra el dedo sobre la zona que quieres vigilar'); dibujar([]); $('pantalla').scrollIntoView(); };
$('sinZona').onclick = () => cambiar({ zona: null });
$('capa').onpointerdown = e => { if (marcando) { inicioZona = punto(e); $('capa').setPointerCapture(e.pointerId); } };
$('capa').onpointerup = e => {
  if (!marcando || !inicioZona) return;
  const [a, b] = inicioZona, [c, d] = punto(e);
  marcando = false; inicioZona = null; anterior = null;
  if (Math.abs(c - a) > 0.1 && Math.abs(d - b) > 0.1) cambiar({ zona: [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)] });
  estado('Zona actualizada');
};

/* ---------- Pantalla ---------- */
function abrirPanel() {
  $('inicio').hidden = true; $('panel').hidden = false; $('salir').hidden = false;
  document.querySelectorAll('[data-solo]').forEach(e => { e.hidden = e.dataset.solo !== modo; });
  mostrarAjustes(); pintar();
}
document.querySelectorAll('[data-aj]').forEach(e => {
  e.onchange = () => cambiar({ [e.dataset.aj]: e.type === 'checkbox' ? e.checked : e.type === 'range' ? Number(e.value) : e.value });
});
$('irCamara').onclick = modoCamara;
$('irVisor').onclick = () => { desbloquearAudio(); modoVisor(); };
$('salir').onclick = () => { if (modo !== 'camara' || confirm('¿Dejar de vigilar?')) { location.hash = ''; location.reload(); } };
$('armar').onclick = () => cambiar({ alarma: !aj.alarma });
$('linterna').onclick = () => modo === 'camara' ? linterna() : orden({ cmd: 'linterna' });
$('girar').onclick = () => modo === 'camara' ? girar() : orden({ cmd: 'girar' });
$('probar').onclick = () => orden({ cmd: 'sonar' });
$('nocturno').onclick = () => $('nocturno').classList.toggle('activo', $('pantalla').classList.toggle('claro'));
$('completa').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('monitor').requestFullscreen?.();
$('foto').onclick = () => {
  const v = $('video');
  if (!v.videoWidth) return;
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  c.toBlob(b => descargarBlob(b, `foto-${sello(Date.now())}.jpg`), 'image/jpeg', 0.92);
};
$('hablar').onpointerdown = e => { $('hablar').setPointerCapture(e.pointerId); empezarAHablar(e); };
$('hablar').onpointerup = $('hablar').onpointercancel = dejarDeHablar;
$('oscurecer').onclick = () => { $('negro').hidden = false; };
$('negro').onclick = () => { $('negro').hidden = true; };
$('silenciar').onclick = () => {
  callar();
  if (modo === 'visor') orden({ cmd: 'callar' }); else silencioHasta = Date.now() + PAUSA_ALARMA;
};
$('sonido').onclick = () => {
  desbloquearAudio();
  const v = $('video'); v.muted = !v.muted; v.play();
  $('sonido').classList.toggle('activo', !v.muted);
};
$('copiar').onclick = async () => {
  const enlace = location.href.split('#')[0] + '#ver=' + localStorage.codigo;
  try { await navigator.clipboard.writeText(enlace); estado('Enlace copiado'); } catch { prompt('Copia este enlace:', enlace); }
};
$('nuevoCodigo').onclick = () => {
  if (!confirm('Los enlaces anteriores dejarán de funcionar. ¿Cambiar el código?')) return;
  localStorage.codigo = codigoNuevo();
  [...visores.keys()].forEach(quitarVisor);
  peer.destroy(); publicar();
};
$('filtro').onchange = pintar;
$('borrarTodo').onclick = async () => { if (confirm('¿Borrar todas las grabaciones de este equipo?')) { await tienda('readwrite', s => s.clear()); pintar(); } };
navigator.serviceWorker?.register('sw.js').catch(() => {});
if (location.hash.startsWith('#ver=')) modoVisor(location.hash.slice(5));
