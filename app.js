'use strict';
const $ = id => document.getElementById(id);
const estado = t => { $('estado').textContent = t; };
const mini = new URLSearchParams(location.search).has('mini');   // vista pequeña dentro de "Mis cámaras"
if (mini) document.body.classList.add('mini');
const MINUTO = 60000, DIA = 86400000, MAX_EVENTOS = 500 * 1048576, MAX_CONTINUO = 3500 * 1048576;
const COLA = 8000, ESPERA_ALARMA = 3000, DURACION_ALARMA = 30000, PAUSA_ALARMA = 60000, SIN_NADIE = 4000;
const CALIDADES = {
  baja:  { ancho: 320,  alto: 240, cps: 10, bits: 200000 },
  media: { ancho: 640,  alto: 480, cps: 15, bits: 600000 },
  alta:  { ancho: 1280, alto: 720, cps: 24, bits: 1800000 }
};
const CLASES = { persona: ['🧍 Persona', '#ff4d4d'], movimiento: ['🌀 Movimiento', '#4c8dff'], sonido: ['🔊 Sonido', '#ffd23f'], manual: ['⏺ Manual', '#35d29a'] };
const AJUSTES = { calidad: 'media', sensibilidad: 6, detectar: true, oir: true, alarma: true, sirena: true,
  continuo: false, fluida: true, horario: false, desde: '22:00', hasta: '06:00', nombre: 'Mi cámara', zona: null };
const leer = k => { try { return JSON.parse(localStorage[k] || '{}'); } catch { return {}; } };
let aj = { ...AJUSTES, ...leer('ajustes') };
const local = { giro: 0, ...leer('local') };   // cosas propias de cada equipo
let modo = null;

/* ---------- Iconos ---------- */
const trazos = {
  sonido: 'M4 9h4l5-4v14l-5-4H4z M17 8a5 5 0 0 1 0 8', micro: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v3',
  grabar: 'M3 7h12v10H3z M15 11l6-4v10l-6-4', foto: 'M4 8h4l2-3h4l2 3h4v11H4z M12 10a3.5 3.5 0 1 0 .01 0',
  alarma: 'M6 17V10a6 6 0 0 1 12 0v7 M4 17h16 M10 20h4', sirena: 'M7 18v-6a5 5 0 0 1 10 0v6 M4 21h16 M12 2v2 M3 8l2 1 M21 8l-2 1',
  luz: 'M9 18h6 M10 21h4 M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 3H9c0-1 0-2-1-3', girar: 'M4 12a8 8 0 0 1 14-5l2 2 M20 4v5h-5 M20 12a8 8 0 0 1-14 5l-2-2 M4 20v-5h5',
  luna: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z', negro: 'M5 5h14v14H5z', ajustes: 'M4 7h10 M18 7h2 M16 5v4 M4 17h4 M12 17h8 M10 15v4',
  completa: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5', atras: 'M19 12H5 M11 6l-6 6 6 6', rotar: 'M12 5a7 7 0 1 1-7 7 M5 4v5h5'
};
const icono = n => `<svg viewBox="0 0 24 24"><path d="${trazos[n]}"/></svg>`;
// id, icono, texto, quién lo ve
const BOTONES = [
  ['oscurecer', 'negro', 'Apagar pantalla', 'camara'],
  ['sonido', 'sonido', 'Escuchar', 'visor'], ['hablar', 'micro', 'Hablar', 'visor'], ['grabar', 'grabar', 'Grabar'], ['foto', 'foto', 'Foto'],
  ['armar', 'alarma', 'Alarma'], ['sirenaOn', 'sonido', 'Sonido alarma'], ['probar', 'sirena', 'Sirena'], ['girar', 'girar', 'Girar cámara'],
  ['linterna', 'luz', 'Linterna'], ['nocturno', 'luna', 'Aclarar'], 
];
$('dock').innerHTML = BOTONES.map(([id, i, t, solo]) => `<button id="${id}" ${solo ? `data-solo="${solo}"` : ''}><i>${icono(i)}</i>${t}</button>`).join('');
$('salir').innerHTML = icono('atras'); $('bAjustes').innerHTML = icono('ajustes'); $('completa').innerHTML = icono('completa'); $('rotar').innerHTML = icono('rotar');

/* ---------- Base de datos ---------- */
const db = new Promise((ok, mal) => {
  const r = indexedDB.open('vigilancia', 3);
  r.onupgradeneeded = () => {
    for (const n of ['clips', 'continuo', 'marcas', 'cola']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' });
  };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); location.reload(); }; ok(r.result); };
  r.onerror = () => mal(r.error);
});
async function tienda(nombre, modoBD, accion) {
  const t = (await db).transaction(nombre, modoBD);
  const r = accion(t.objectStore(nombre));
  return new Promise((ok, mal) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => mal(t.error); });
}
const todos = n => tienda(n, 'readonly', s => s.getAll());
const borrar = (n, id) => tienda(n, 'readwrite', s => s.delete(id));
async function recortar(nombre, maximo, edad) {
  let total = 0;
  for (const c of (await todos(nombre)).sort((a, b) => b.id - a.id)) {
    total += c.blob?.size || 0;
    if (total > maximo || Date.now() - c.id > edad) await borrar(nombre, c.id);
  }
}

// Si no queda espacio, borra lo más antiguo y vuelve a intentarlo
async function guardarEn(nombre, registro) {
  for (let intento = 0; ; intento++) {
    try { return await tienda(nombre, 'readwrite', s => s.put(registro)); }
    catch (e) {
      if (intento >= 5) throw e;
      let almacen = 'continuo', viejas = await tienda(almacen, 'readonly', s => s.getAllKeys(null, 10));
      if (!viejas.length) { almacen = 'clips'; viejas = await tienda(almacen, 'readonly', s => s.getAllKeys(null, 3)); }
      if (!viejas.length) throw e;
      for (const id of viejas) await borrar(almacen, id);
    }
  }
}

/* ---------- Consultas sobre las grabaciones (se hacen siempre en la cámara) ---------- */
async function responder(q, a) {
  const desde = a.desde, hasta = desde + DIA, delDia = x => x.id >= desde && x.id < hasta;
  if (q === 'dia') {
    return {
      clips: (await todos('clips')).filter(delDia).map(c => ({ id: c.id, clase: c.clase || 'persona', mini: c.mini || '', peso: c.blob.size })),
      continuo: (await todos('continuo')).filter(delDia).map(c => ({ id: c.id, fin: c.fin })),
      marcas: (await todos('marcas')).filter(delDia)
    };
  }
  if (q === 'video') {
    const c = await tienda(a.almacen, 'readonly', s => s.get(a.id));
    return c ? { tipo: c.blob.type, datos: await c.blob.arrayBuffer() } : null;
  }
  if (q === 'borrar') { await borrar('clips', a.id); return true; }
  return null;
}
const pendientes = new Map();
let datosCanal, turno = 0;
function consultar(q, a) {
  if (modo === 'camara') return responder(q, a);
  if (!datosCanal?.open) return Promise.reject(new Error('Sin conexión con la cámara'));
  return new Promise((ok, mal) => {
    const r = ++turno;
    const t = setTimeout(() => { pendientes.delete(r); mal(new Error('La cámara tardó demasiado')); }, 90000);
    pendientes.set(r, v => { clearTimeout(t); ok(v); });
    datosCanal.send({ r, q, a });
  });
}

/* ---------- Historial de 24 horas ---------- */
let historial = { clips: [], continuo: [], marcas: [] }, inicioDia = 0, actualRepro = null;
const sello = t => new Date(t - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, '-');
const hora = t => new Date(t).toLocaleTimeString('es');
function descargarBlob(blob, nombre) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function traer(almacen, id) {
  estado('Trayendo el video…');
  const v = await consultar('video', { almacen, id });
  if (!v) throw new Error('Ese video ya no existe');
  estado('Video listo');
  return new Blob([v.datos], { type: v.tipo });
}
const nombreVideo = (clase, id, blob) => `${clase}-${sello(id)}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
const avisar = e => estado(e.message);
async function reproducir(almacen, id, clase, segundo = 0) {
  try {
    const blob = await traer(almacen, id);
    URL.revokeObjectURL($('repro').src);
    actualRepro = { blob, nombre: nombreVideo(clase, id, blob) };
    $('reproductor').hidden = false;
    $('repro').onloadedmetadata = () => { if (segundo > 1) $('repro').currentTime = segundo; };
    $('repro').src = URL.createObjectURL(blob);
    $('reproductor').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { avisar(e); }
}
async function cargarDia() {
  if (!$('dia').value) $('dia').value = sello(Date.now()).slice(0, 10);
  inicioDia = new Date($('dia').value + 'T00:00:00').getTime();
  try { historial = await consultar('dia', { desde: inicioDia }); pintarDia(); } catch (e) { avisar(e); }
}
function pintarDia() {
  const c = $('linea'), g = c.getContext('2d'), filtro = $('filtro').value;
  c.width = c.clientWidth || 600;
  const x = t => (t - inicioDia) / DIA * c.width;
  const barra = (t, f, y, alto, color) => { g.fillStyle = color; g.fillRect(x(t), y, Math.max(2, x(f) - x(t)), alto); };
  historial.continuo.forEach(s => barra(s.id, s.fin, 34, 16, '#55607f'));
  const eventos = [...historial.marcas, ...historial.clips];
  eventos.forEach(e => barra(e.id, e.fin || e.id + 20000, 8, 24, CLASES[e.clase][1]));
  g.fillStyle = '#98a2c0'; g.font = '10px system-ui';
  for (let h = 0; h < 24; h += 3) g.fillText(h + 'h', h / 24 * c.width + 2, 64);
  const lista = historial.clips.filter(e => !filtro || e.clase === filtro).sort((a, b) => b.id - a.id);
  const cuenta = k => historial.marcas.filter(m => m.clase === k).length;
  $('resumen').textContent = `${historial.clips.length} videos · ${cuenta('persona')} avisos de persona · ${cuenta('movimiento')} de movimiento · ${cuenta('sonido')} de sonido. Toca la barra para ver esa hora.`;
  $('lista').replaceChildren(...lista.map(e => {
    const li = document.createElement('li'); li.style.setProperty('--c', CLASES[e.clase][1]);
    const img = document.createElement('img'); img.alt = ''; if (String(e.mini).startsWith('data:image/')) img.src = e.mini;
    const txt = document.createElement('span'); txt.textContent = `${CLASES[e.clase][0]} · ${hora(e.id)} · ${(e.peso / 1048576).toFixed(1)} MB`;
    const boton = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; return b; };
    li.append(img, txt,
      boton('▶ Ver', () => reproducir('clips', e.id, e.clase)),
      boton('⬇ Descargar', async () => { try { const b = await traer('clips', e.id); descargarBlob(b, nombreVideo(e.clase, e.id, b)); } catch (x) { avisar(x); } }),
      boton('🗑', async () => { if (!confirm('¿Borrar este video de la cámara?')) return; try { await consultar('borrar', { id: e.id }); await cargarDia(); } catch (x) { avisar(x); } }));
    return li;
  }));
}
$('linea').onclick = e => {
  const r = $('linea').getBoundingClientRect(), t = inicioDia + (e.clientX - r.left) / r.width * DIA;
  const margen = DIA / r.width * 6;   // tolerancia para el dedo
  const cerca = historial.clips.filter(c => Math.abs(c.id - t) < margen).sort((a, b) => Math.abs(a.id - t) - Math.abs(b.id - t))[0];
  const seg = historial.continuo.find(s => t >= s.id && t <= s.fin);
  if (cerca) reproducir('clips', cerca.id, cerca.clase);
  else if (seg) reproducir('continuo', seg.id, 'continuo', (t - seg.id) / 1000);
  else estado('No hay grabación a esa hora');
};

/* ---------- Alarma ---------- */
let audio, sirena, finSirena, sonando = false;
function desbloquearAudio() {
  audio ||= new AudioContext();
  audio.resume().then(() => { $('activarAudio').hidden = true; });
}
function tocar(si) {
  if (si && !sirena && audio) {
    const osc = audio.createOscillator(), vol = audio.createGain();
    osc.type = 'square'; vol.gain.value = 0.6; osc.connect(vol).connect(audio.destination);
    let subir = false;
    const paso = setInterval(() => { subir = !subir; osc.frequency.value = subir ? 1200 : 700; }, 350);
    osc.frequency.value = 700; osc.start();
    sirena = () => { clearInterval(paso); osc.stop(); };
    navigator.vibrate?.([400, 200, 400]);
  } else if (!si && sirena) { sirena(); sirena = null; }
}
// Muestra u oculta el aviso. La cámara manda: el visor copia lo que ella diga.
function alerta(activa) {
  const nueva = activa && !sonando;
  sonando = activa;
  $('alerta').hidden = !activa;
  if (activa) {
    desbloquearAudio();
    if (audio.state !== 'running') $('activarAudio').hidden = false;
  }
  tocar(activa && aj.sirena);
  if (nueva && modo === 'visor' && window.Notification?.permission === 'granted') try { new Notification('Persona detectada', { body: aj.nombre }); } catch {}
}
let alarmaAuto = false;
function dispararAlarma(manual) {
  clearTimeout(finSirena);
  alarmaAuto = !manual;
  if (manual) finSirena = setTimeout(pararAlarma, DURACION_ALARMA);
  const antes = sonando;
  alerta(true);
  if (!antes) informar();
}
function pararAlarma() { clearTimeout(finSirena); alarmaAuto = false; alerta(false); informar(); }
function detenerPorUsuario() {
  silencioHasta = Date.now() + PAUSA_ALARMA;
  pararAlarma();
}
function enHorario() {
  if (!aj.horario) return true;
  const ahora = new Date().toTimeString().slice(0, 5);
  return aj.desde <= aj.hasta ? ahora >= aj.desde && ahora < aj.hasta : ahora >= aj.desde || ahora < aj.hasta;
}

/* ---------- Ajustes y vista ---------- */
function mostrarAjustes() {
  document.querySelectorAll('[data-aj]').forEach(e => {
    if (e === document.activeElement) return;
    if (e.type === 'checkbox') e.checked = aj[e.dataset.aj]; else e.value = aj[e.dataset.aj];
  });
  $('nivel').textContent = aj.sensibilidad + ' de 10';
  $('nombreVivo').textContent = aj.nombre;
  $('armar').classList.toggle('activo', aj.alarma);
  $('sirenaOn').classList.toggle('activo', aj.sirena);
}
async function cambiar(cambios) {
  if (modo === 'visor') { orden({ cmd: 'ajustes', cambios }); return; }
  const antes = aj.calidad;
  aj = { ...aj, ...cambios };
  localStorage.ajustes = JSON.stringify(aj);
  if (cambios.alarma === false) pararAlarma(); else tocar(sonando && aj.sirena);
  if (!aj.continuo && continuo?.state === 'recording') continuo.stop();
  mostrarAjustes(); dibujar([]);
  if (aj.calidad !== antes) await aplicarCalidad();
  informar();
}
let zoom = 1;
function encuadrar() {
  const lado = local.giro % 180 !== 0, v = $('video');
  const ajuste = lado && v.videoWidth ? v.videoHeight / v.videoWidth : 1;
  $('lente').style.transform = `rotate(${local.giro}deg) scale(${zoom * ajuste})`;
  $('zoom').textContent = zoom.toFixed(1) + 'x';
}
$('rotar').onclick = () => { local.giro = (local.giro + 90) % 360; localStorage.local = JSON.stringify(local); encuadrar(); };
$('zoom').onclick = () => { zoom = zoom >= 3 ? 1 : zoom + 0.5; encuadrar(); };
$('video').onresize = () => { encuadrar(); dibujar([]); };

/* ---------- Conexión ---------- */
function servidoresIce() {
  const t = leer('turn');
  if (!t.url) return CONFIG.iceServers;
  const u = 'turn:' + t.url.replace(/^turns?:/, '');
  return [...CONFIG.iceServers, { urls: [u, u + '?transport=tcp'], username: t.user, credential: t.pass }];
}
function crearPeer(id) {
  const op = { config: { iceServers: servidoresIce() }, ...(CONFIG.servidor || {}) };
  const p = id ? new Peer(id, op) : new Peer(op);
  p.on('disconnected', () => setTimeout(() => { if (!p.destroyed && p.disconnected) p.reconnect(); }, 2000));
  return p;
}

/* ---------- Modo cámara ---------- */
let flujo, peer, frente = false, lenteId = '', lentes = [], luz = false, silencioHasta = 0, bateria = '';
let evento = null, continuo = null, ultimoEvento = null, hoy = 0, diaHoy = new Date().toDateString();
function revisarDia() {
  if (diaHoy !== new Date().toDateString()) { diaHoy = new Date().toDateString(); hoy = 0; }
}
const visores = new Map();

async function abrirCamara() {
  const q = CALIDADES[aj.calidad];
  const nuevo = await navigator.mediaDevices.getUserMedia({
    video: { ...(lenteId ? { deviceId: { exact: lenteId } } : { facingMode: frente ? 'user' : 'environment' }),
      width: { ideal: q.ancho }, height: { ideal: q.alto }, frameRate: { ideal: q.cps } },
    audio: { echoCancellation: true, noiseSuppression: false }
  });
  flujo?.getTracks().forEach(t => { t.onended = null; t.stop(); });
  flujo = nuevo; luz = false; anterior = null; analizador = null; $('linterna').classList.remove('activo');
  flujo.getTracks().forEach(t => { t.onended = () => reabrir(); });
  $('video').srcObject = flujo;
  for (const v of visores.values()) {
    for (const s of v.llamada?.peerConnection?.getSenders() || []) {
      const t = flujo.getTracks().find(x => x.kind === s.track?.kind);
      if (t) await s.replaceTrack(t);
    }
    limitar(v.llamada, v.factor);
  }
  lentes = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput')
    .map((d, i) => ({ id: d.deviceId, nombre: d.label || 'Cámara ' + (i + 1) }));
  pintarLentes(lentes, flujo.getVideoTracks()[0].getSettings().deviceId);
}
function pintarLentes(lista, activa) {
  const s = $('lentes');
  if (s === document.activeElement) return;
  s.replaceChildren(...lista.map(l => new Option(l.nombre, l.id, false, l.id === activa)));
}
let reabriendo = false;
async function reabrir() {
  if (reabriendo) return;
  reabriendo = true;
  pararGrabaciones();
  try { await abrirCamara(); estado('Cámara recuperada'); }
  catch { lenteId = ''; estado('Cámara ocupada. Reintentando…'); setTimeout(reabrir, 5000); }
  reabriendo = false;
}
function limitar(llamada, factor = 1) {
  for (const s of llamada?.peerConnection?.getSenders() || []) {
    if (s.track?.kind !== 'video') continue;
    if (aj.fluida) s.track.contentHint = 'motion';
    const p = s.getParameters();
    if (!p.encodings?.length) continue;
    p.encodings[0].maxBitrate = Math.round(CALIDADES[aj.calidad].bits * factor);
    p.encodings[0].scaleResolutionDownBy = factor < 0.5 ? 2 : 1;
    p.degradationPreference = aj.fluida ? 'maintain-framerate' : 'balanced';
    s.setParameters(p).catch(() => {});
  }
}
// Mira cómo llega el video a cada visor y baja o sube el envío para que no se trabe
async function adaptar() {
  for (const v of visores.values()) {
    const pc = v.llamada?.peerConnection;
    if (!pc || pc.connectionState !== 'connected') continue;
    let perdida = 0, demora = 0;
    (await pc.getStats()).forEach(s => {
      if (s.type === 'remote-inbound-rtp' && s.kind === 'video') { perdida = s.fractionLost || 0; demora = s.roundTripTime || 0; }
    });
    let f = v.factor || 1;
    if (aj.fluida && (perdida > 0.05 || demora > 0.8)) f = Math.max(0.2, f * 0.7);
    else if (perdida < 0.02) f = Math.min(v.tope, f * 1.2);
    if (f !== v.factor) { v.factor = f; limitar(v.llamada, f); }
  }
}
async function aplicarCalidad() {
  if (!flujo) return;
  pararGrabaciones();
  try { await abrirCamara(); } catch { reabrir(); }
}
async function elegirLente(id) {
  pararGrabaciones();
  const antes = lenteId; lenteId = id;
  try { await abrirCamara(); } catch { lenteId = antes; estado('Ese lente no se pudo abrir'); reabrir(); }
}
async function girar() {
  if (lentes.length < 2) return estado('Este equipo solo tiene una cámara');
  const actual = flujo.getVideoTracks()[0].getSettings().deviceId;
  await elegirLente(lentes[(lentes.findIndex(l => l.id === actual) + 1) % lentes.length].id);
}
async function linterna() {
  try { await flujo.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: !luz }] }); luz = !luz; $('linterna').classList.toggle('activo', luz); }
  catch { estado('Este equipo no permite encender la linterna'); }
}
const enviar = msg => visores.forEach(v => v.control?.open && v.control.send(msg));
function resumenVivo() {
  revisarDia();
  return { aj, bateria, sonando, detector: detectorFallo ? 'fallo' : detectorListo ? 'listo' : 'cargando', hoy, ultimo: ultimoEvento, grabando: !!(evento || continuo), manual: evento?.clase === 'manual',
    lentes, lente: flujo?.getVideoTracks()[0]?.getSettings().deviceId };
}
function pintarVivo(d) {
  $('bateria').textContent = d.bateria;
  $('rec').hidden = !d.grabando;
  $('grabar').classList.toggle('activo', d.manual);
  $('hoy').textContent = `Eventos hoy: ${d.hoy}`;
  $('ultimo').textContent = aj.detectar && d.detector === 'fallo' ? '⚠️ El detector no funciona: recarga la página de la cámara'
    : aj.detectar && d.detector === 'cargando' ? '⏳ Preparando el detector…'
    : d.ultimo ? `${CLASES[d.ultimo.clase][0]} · ${hora(d.ultimo.t)}` : 'Sin eventos todavía';
}
function informar() {
  if (modo !== 'camara') return;
  const d = resumenVivo();
  pintarVivo(d);
  enviar({ t: 'estado', ...d });
}

/* ---------- Grabación ---------- */
const formato = () => ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t));
function miniatura() {
  const c = document.createElement('canvas'); c.width = 160; c.height = 120;
  c.getContext('2d').drawImage($('video'), 0, 0, 160, 120);
  return c.toDataURL('image/jpeg', 0.6);
}
function grabador(bits, alTerminar) {
  const trozos = [], g = new MediaRecorder(flujo, { mimeType: formato(), videoBitsPerSecond: bits });
  g.ondataavailable = e => e.data.size && trozos.push(e.data);
  g.onstop = async () => {
    if (!trozos.length) return;
    try { await alTerminar(new Blob(trozos, { type: g.mimeType })); } catch { estado('No hay espacio para guardar. Borra grabaciones.'); }
  };
  g.start(1000);
  setTimeout(() => g.state !== 'inactive' && g.stop(), MINUTO);
  return g;
}
function empezarEvento(clase) {
  const actual = { id: Date.now(), clase, mini: miniatura(), visto: Date.now() };
  actual.g = grabador(CALIDADES[aj.calidad].bits, async blob => {
    if (evento === actual) evento = null;
    await guardarEn('clips', { id: actual.id, clase: actual.clase, mini: actual.mini, blob });
    await recortar('clips', MAX_EVENTOS, 30 * DIA);
    if (actual.clase === 'persona' && tg().video) await encolar('video', blob, actual.id);
    informar();
  });
  evento = actual;
}
function pararEvento() { if (evento?.g.state === 'recording') evento.g.stop(); evento = null; }
function grabarContinuo() {
  if (!aj.continuo || continuo || !flujo) return;
  const id = Date.now();
  const g = grabador(Math.min(250000, CALIDADES[aj.calidad].bits), async blob => {
    await guardarEn('continuo', { id, fin: id + Math.min(MINUTO, Date.now() - id), blob });
    await recortar('continuo', MAX_CONTINUO, DIA);
  });
  continuo = g;
  g.addEventListener('stop', () => { if (continuo === g) continuo = null; grabarContinuo(); });
}
function pararGrabaciones() {
  pararEvento();
  const g = continuo; continuo = g ? 'parando' : null;
  if (g && g !== 'parando' && g.state === 'recording') g.stop();
  setTimeout(() => { if (continuo === 'parando') continuo = null; }, 1500);
}
function grabarManual() {
  if (evento?.clase === 'manual') pararEvento();
  else { pararEvento(); empezarEvento('manual'); }
  informar();
}
// Una marca es un tramo en la línea de tiempo: qué pasó y cuánto duró
const marcas = {};
function marcar(clase) {
  const t = Date.now();
  let m = marcas[clase];
  if (!m || t - m.fin > COLA) {
    if (clase === 'persona') copiarFoto();
    m = marcas[clase] = { id: t + Object.keys(CLASES).indexOf(clase) / 10, clase, fin: t + 1000 };
    revisarDia(); hoy++; ultimoEvento = { clase, t };
  }
  m.fin = t + 1000;
  tienda('marcas', 'readwrite', s => s.put(m)).catch(() => {});
}
function registrar(clase) {
  marcar(clase);
  if (!evento) empezarEvento(clase);
  if (evento.clase !== 'manual') {
    evento.visto = Date.now();
    if (clase === 'persona' || (clase === 'movimiento' && evento.clase === 'sonido')) evento.clase = clase;
  }
}

/* ---------- Copia fuera de casa (Telegram) ---------- */
const tg = () => ({ token: '', chat: '', foto: true, video: false, ...leer('telegram') });
let ultimaFoto = 0, enviando = false;
async function telegram(metodo, datos) {
  const r = await fetch(`${CONFIG.telegramApi || 'https://api.telegram.org'}/bot${tg().token}/${metodo}`,
    { method: 'POST', body: datos, signal: AbortSignal.timeout(120000) });
  const j = await r.json();
  if (!j.ok) throw Object.assign(new Error(j.description || 'Error ' + r.status), { codigo: r.status });
  return j.result;
}
async function encolar(tipo, blob, id) {
  if (!tg().token || !tg().chat) return;
  await tienda('cola', 'readwrite', s => s.put({ id: id + (tipo === 'foto' ? 0.5 : 0), tipo, blob }));
  const sobran = (await todos('cola')).sort((a, b) => b.id - a.id).slice(40);
  for (const x of sobran) await borrar('cola', x.id);
  vaciarCola();
}
function copiarFoto() {
  if (!tg().foto || Date.now() - ultimaFoto < MINUTO) return;
  ultimaFoto = Date.now();
  const v = $('video'), c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  const id = Date.now();
  c.toBlob(b => b && encolar('foto', b, id), 'image/jpeg', 0.8);
}
// Lo que no se pueda enviar (sin internet) queda pendiente y se reintenta
async function vaciarCola() {
  if (enviando || !tg().token || !tg().chat) return;
  enviando = true;
  try {
    for (const x of (await todos('cola')).sort((a, b) => a.id - b.id)) {
      const f = new FormData(), mp4 = x.blob.type.includes('mp4');
      const [metodo, campo, nombre] = x.tipo === 'foto' ? ['sendPhoto', 'photo', 'persona.jpg']
        : mp4 ? ['sendVideo', 'video', 'persona.mp4'] : ['sendDocument', 'document', 'persona.webm'];
      f.append('chat_id', tg().chat);
      f.append('caption', `Persona · ${aj.nombre} · ${new Date(x.id).toLocaleString('es')}`);
      f.append(campo, x.blob, nombre);
      try { await telegram(metodo, f); }
      catch (e) { if (e.codigo !== 400 && e.codigo !== 413) throw e; }
      await borrar('cola', x.id);
      $('tgEstado').textContent = 'Último envío correcto: ' + hora(Date.now());
    }
  } catch (e) {
    $('tgEstado').textContent = 'No se pudo enviar (' + e.message + '). Se reintentará.';
  } finally { enviando = false; }
}
function prepararTelegram() {
  const c = tg();
  $('tgToken').value = c.token; $('tgChat').value = c.chat; $('tgFoto').checked = c.foto; $('tgVideo').checked = c.video;
  if (c.token && c.chat) $('tgEstado').textContent = 'Configurado';
  setInterval(vaciarCola, 30000);
  addEventListener('online', vaciarCola);
  vaciarCola();
}
function guardarTelegram() {
  localStorage.telegram = JSON.stringify({ token: $('tgToken').value.trim(), chat: $('tgChat').value.trim(), foto: $('tgFoto').checked, video: $('tgVideo').checked });
}
for (const id of ['tgToken', 'tgChat', 'tgFoto', 'tgVideo']) $(id).onchange = guardarTelegram;
$('tgBuscar').onclick = async () => {
  guardarTelegram();
  try {
    const chat = (await telegram('getUpdates', new FormData())).map(u => u.message?.chat).filter(c => c?.type === 'private').at(-1);
    if (!chat) { $('tgEstado').textContent = 'Primero abre tu bot en Telegram, escríbele "hola" y vuelve a pulsar.'; return; }
    $('tgChat').value = chat.id; guardarTelegram();
    $('tgEstado').textContent = `Chat de ${chat.first_name} encontrado. Comprueba que eres tú y pulsa "Enviar prueba".`;
  } catch (e) { $('tgEstado').textContent = 'No se pudo: ' + e.message; }
};
$('tgProbar').onclick = async () => {
  guardarTelegram();
  const f = new FormData(); f.append('chat_id', tg().chat); f.append('text', 'Prueba de Mi Vigilancia: la copia funciona.');
  try { await telegram('sendMessage', f); $('tgEstado').textContent = 'Prueba enviada. Revisa Telegram.'; vaciarCola(); }
  catch (e) { $('tgEstado').textContent = 'No se pudo: ' + e.message; }
};

/* ---------- Detección de sonido ---------- */
let analizador, muestras, ambiente = 0.01, ruidos = 0;
function escuchar() {
  if (modo !== 'camara' || !aj.oir || !flujo.getAudioTracks().length || audio.state !== 'running') return;
  if (!analizador) {
    analizador = audio.createAnalyser(); analizador.fftSize = 2048; muestras = new Float32Array(2048);
    audio.createMediaStreamSource(flujo).connect(analizador);
  }
  analizador.getFloatTimeDomainData(muestras);
  const nivel = Math.sqrt(muestras.reduce((s, x) => s + x * x, 0) / muestras.length);
  if (sirena || !$('voz').paused && $('voz').srcObject?.active) { ruidos = 0; return; }   // no oírse a sí misma
  const fuerte = nivel > Math.max(0.14 - aj.sensibilidad * 0.012, ambiente * 3);
  ambiente = ambiente * 0.98 + nivel * 0.02;
  ruidos = fuerte ? ruidos + 1 : 0;
  if (ruidos >= 2) registrar('sonido');
}

/* ---------- Detección de personas y movimiento ---------- */
const enZona = (x, y) => !aj.zona || (x >= aj.zona[0] && x <= aj.zona[2] && y >= aj.zona[1] && y <= aj.zona[3]);
const chico = document.createElement('canvas'); chico.width = 96; chico.height = 72;
const chicoCtx = chico.getContext('2d', { willReadFrequently: true });
let anterior = null, movidas = 0, desdePersona = 0, fallos = 2, vistaPersona = 0;
function mirarCambios(v) {
  chicoCtx.drawImage(v, 0, 0, 96, 72);
  const d = chicoCtx.getImageData(0, 0, 96, 72).data, gris = new Uint8Array(96 * 72);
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
  return { luz: luzTotal / gris.length, hay: parte > 0.002 * (12 - aj.sensibilidad) && parte < 0.7, caja: [x1 / 96, y1 / 72, (x2 + 1) / 96, (y2 + 1) / 72] };
}

/* El detector trabaja aparte para no frenar el video. Si el equipo no puede, se usa en la página. */
let obrero = null, respuesta = null, detectorListo = false, detectorFallo = false;
const cargarScript = src => new Promise((ok, mal) => {
  const e = document.createElement('script'); e.src = src; e.onload = ok; e.onerror = mal; document.head.append(e);
});
async function detectorEnPagina() {
  obrero?.terminate(); obrero = null; detectorListo = false;
  try {
    await cargarScript('vendor/tf.min.js'); await cargarScript('detector.js');
    await cargarDetector(); detectorListo = true;
  } catch { detectorFallo = true; estado('No se pudo cargar el detector. Recarga la página.'); }
}
function iniciarDetector() {
  if (!window.OffscreenCanvas || !window.createImageBitmap) return detectorEnPagina();
  const fallar = () => { respuesta?.([]); respuesta = null; detectorEnPagina(); };
  obrero = new Worker('trabajador.js');
  obrero.onerror = fallar;
  obrero.onmessage = ({ data }) => {
    if (data.fallo) return fallar();
    if (data.listo) detectorListo = true;
    else { respuesta?.(data.personas); respuesta = null; }
  };
}
async function detectarEn(v, datos) {
  if (!detectorListo) return [];
  if (!obrero) return detectarPersonas(v, datos);
  const imagen = await createImageBitmap(v);
  return new Promise(ok => {
    const limite = setTimeout(() => { if (respuesta) { respuesta = null; detectorEnPagina(); ok([]); } }, 60000);
    respuesta = x => { clearTimeout(limite); ok(x); };
    obrero.postMessage({ imagen, datos }, [imagen]);
  });
}
function dibujar(personas) {
  const v = $('video'), c = $('capa');
  if (!v.videoWidth) return;
  c.width = v.videoWidth; c.height = v.videoHeight;
  const g = c.getContext('2d');
  const rect = ([a, b, x, y], color) => { g.strokeStyle = color; g.lineWidth = 3; g.strokeRect(a * c.width, b * c.height, (x - a) * c.width, (y - b) * c.height); };
  if (modo === 'camara' && aj.zona) rect(aj.zona, '#ff9a26');
  personas.forEach(p => rect(p.caja, '#ff4d4d'));
}
async function vigilar() {
  const v = $('video'), inicio = performance.now();
  let activo = false;
  try {
    if (aj.detectar && v.videoWidth && !document.hidden && !marcando) {
      const cambio = mirarCambios(v);
      const brillo = cambio.luz < 70 ? Math.min(2.5, 90 / (cambio.luz + 5)) : 1;
      const personas = await detectarEn(v, { sensibilidad: aj.sensibilidad, zona: aj.zona, brillo: Math.max(1, brillo), hayCambio: cambio.hay, caja: cambio.caja });
      dibujar(personas);
      activo = cambio.hay || personas.length > 0 || sonando;
      movidas = cambio.hay ? movidas + 1 : 0;
      const t = Date.now();
      if (personas.length) {
        // alguien nuevo solo si antes no se veía a nadie (dos lecturas y más de 2,5 s), sea rápido o lento el celular
        if (fallos >= 2 && t - vistaPersona > 2500) desdePersona = t;
        fallos = 0; vistaPersona = t;
        registrar('persona');
        // alarma solo si sigue ahí 3 segundos
        if (t - desdePersona >= ESPERA_ALARMA && aj.alarma && enHorario() && t > silencioHasta) dispararAlarma();
      } else { fallos++; if (movidas >= 2) registrar('movimiento'); }
    } else { movidas = 0; anterior = null; fallos++; }
    // si ya no se ve a nadie, la alarma se apaga sola
    if (sonando && alarmaAuto && fallos >= 3 && Date.now() - vistaPersona > SIN_NADIE) pararAlarma();
    if (evento && evento.clase !== 'manual' && Date.now() - evento.visto > COLA) pararEvento();
  } catch (e) { console.error(e); estado('Error en el detector: ' + e.message); }
  // descansa entre lecturas; más si el detector comparte el hilo con el video
  setTimeout(vigilar, Math.max(activo ? 150 : 700, (performance.now() - inicio) * (obrero ? 0.3 : 1)));
}

async function ejecutar(m) {
  if (m.cmd === 'linterna') await linterna();
  if (m.cmd === 'girar') await girar();
  if (m.cmd === 'lente' && lentes.some(l => l.id === m.id)) await elegirLente(m.id);
  if (m.cmd === 'sonar') { silencioHasta = 0; dispararAlarma(true); }
  if (m.cmd === 'callar') detenerPorUsuario();
  if (m.cmd === 'grabar') grabarManual();
  if (m.cmd === 'ajustes') {
    const limpio = {};
    for (const k in m.cambios) if (k in AJUSTES && k !== 'zona') limpio[k] = m.cambios[k];
    if (limpio.calidad && !CALIDADES[limpio.calidad]) delete limpio.calidad;
    await cambiar(limpio);
  }
  informar();
}
function quitarVisor(id, canal) {
  const v = visores.get(id);
  if (!v || (canal && v.control !== canal)) return;
  visores.delete(id);
  v.llamada?.close(); v.control?.close(); v.datos?.close();
  estado(`Vigilando · ${visores.size} visor(es)`);
}
function atender(c) {
  let v = visores.get(c.peer);
  if (!v) visores.set(c.peer, v = { visto: Date.now() });
  if (c.label === 'datos') {
    v.datos = c;
    c.on('data', async m => {
      let valor = null;
      try { valor = await responder(m.q, m.a); } catch (e) { console.error(e); }
      c.send({ r: m.r, valor });
    });
    return;
  }
  v.control = c;
  // empieza ligero para conectar rápido y sube solo; las vistas pequeñas se quedan ligeras
  v.tope = c.metadata?.mini ? 0.35 : 1;
  v.factor = c.metadata?.mini ? 0.35 : 0.6;
  c.on('open', () => {
    v.llamada = peer.call(c.peer, flujo);
    v.llamada.peerConnection.addEventListener('connectionstatechange', () => {
      const s = v.llamada?.peerConnection?.connectionState;
      if (s === 'connected') limitar(v.llamada, v.factor);
      if (s === 'failed') quitarVisor(c.peer);
    });
    estado(`Vigilando · ${visores.size} visor(es)`);
    informar();
  });
  c.on('data', m => { v.visto = Date.now(); if (m.t === 'cmd') ejecutar(m); if (m.t === 'adios') quitarVisor(c.peer); });
  c.on('close', () => quitarVisor(c.peer, c));
}
function codigoNuevo() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(16))].map(n => letras[n % letras.length]).join('');
}
function publicar() {
  const codigo = localStorage.codigo ||= codigoNuevo();
  $('codigo').textContent = codigo;
  const p = peer = crearPeer('vig-' + codigo);
  p.on('open', () => { estado(`Vigilando · ${visores.size} visor(es)`); $('monitor').classList.add('en-linea'); });
  p.on('connection', atender);
  p.on('call', llamada => {
    if (!visores.has(llamada.peer)) return llamada.close();
    llamada.answer();
    llamada.on('stream', s => { $('voz').srcObject = s; $('voz').play().catch(() => {}); });
    llamada.on('close', () => { $('voz').srcObject = null; });
  });
  p.on('error', e => {
    if (e.type === 'peer-unavailable') return;
    $('monitor').classList.remove('en-linea');
    estado(e.type === 'unavailable-id' ? 'Ese código está ocupado. Si no se libera en un minuto, elige otro.' : 'Sin conexión (' + e.type + '). Sigo vigilando.');
    setTimeout(() => { if (peer === p && (p.destroyed || e.type === 'unavailable-id')) { p.destroy(); publicar(); } }, 5000);
  });
}
const despierto = () => navigator.wakeLock?.request('screen').catch(() => {});
async function modoCamara() {
  desbloquearAudio();
  estado('Abriendo la cámara…');
  modo = 'camara';
  try { await abrirCamara(); } catch (e) { modo = null; delete localStorage.modo; estado('No pude usar la cámara: ' + e.message); return; }
  localStorage.modo = 'camara';
  if (audio.state !== 'running') $('activarAudio').hidden = false;
  abrirPanel();
  despierto();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { despierto(); if (flujo.getTracks().some(t => t.readyState === 'ended')) reabrir(); } });
  navigator.storage?.persist?.();
  navigator.getBattery?.().then(b => {
    const ver = () => { bateria = `${b.charging ? '⚡' : '🔋'} ${Math.round(b.level * 100)}%`; };
    b.onlevelchange = b.onchargingchange = ver; ver();
  });
  const medianoche = new Date().setHours(0, 0, 0, 0);
  const previas = (await todos('marcas')).filter(m => m.id >= medianoche);
  hoy = previas.length;
  if (previas.length) { const u = previas.at(-1); ultimoEvento = { clase: u.clase, t: u.id }; }
  recortar('marcas', 0, 2 * DIA * 4).catch(() => {});
  publicar();
  setInterval(() => {
    for (const [id, v] of visores) if (Date.now() - v.visto > 90000) quitarVisor(id);
    grabarContinuo();
    informar();
  }, 3000);
  setInterval(escuchar, 200);
  setInterval(adaptar, 3000);
  prepararTelegram();
  vigilar();
  iniciarDetector();
}

/* ---------- Modo visor ---------- */
let control, visorPeer, codigo = '', ultimoLatido = 0, micro, hablando, pulsado = false;
const orden = m => control?.open ? control.send({ t: 'cmd', ...m }) : estado('Sin conexión con la cámara');
function conectar() {
  visorPeer?.destroy();
  ultimoLatido = Date.now();
  estado('Conectando…');
  inicioConexion = Date.now(); tardo = 0; previo = null; llamadaVis = null; $('red').textContent = '📶 Conectando…';
  const p = visorPeer = crearPeer();
  p.on('open', () => {
    if (visorPeer !== p) return;
    const c = control = p.connect('vig-' + codigo, { reliable: true, label: 'control', metadata: { mini } });
    c.on('data', m => {
      ultimoLatido = Date.now();
      if (m.t !== 'estado' || visorPeer !== p) return;
      aj = { ...AJUSTES, ...m.aj }; mostrarAjustes(); pintarVivo(m); pintarLentes(m.lentes, m.lente);
      recordarCamara(codigo, aj.nombre);
      alerta(m.sonando);
      $('monitor').classList.add('en-linea');
      estado('Conectado');
    });
    c.on('close', () => { if (visorPeer !== p) return; alerta(false); $('monitor').classList.remove('en-linea'); ultimoLatido = 0; });
    if (mini) return;   // la vista pequeña no necesita las grabaciones
    const k = datosCanal = p.connect('vig-' + codigo, { reliable: true, label: 'datos' });
    k.on('open', () => { if (!document.querySelector('[data-panel=historial]').hidden) cargarDia(); });
    k.on('data', m => { pendientes.get(m.r)?.(m.valor); pendientes.delete(m.r); });
  });
  p.on('call', llamada => {
    llamada.answer();
    llamada.on('stream', s => {
      if (visorPeer !== p) return;
      $('video').srcObject = s; $('video').play().catch(() => {});
      llamadaVis = llamada;
      // margen pequeño: suaviza un poco sin añadir retraso
      for (const r of llamada.peerConnection.getReceivers()) if ('jitterBufferTarget' in r) r.jitterBufferTarget = 100;
    });
  });
  p.on('error', e => {
    if (visorPeer !== p) return;
    $('monitor').classList.remove('en-linea');
    estado(e.type === 'peer-unavailable' ? 'La cámara no está conectada. Reintentando…' : 'Sin conexión (' + e.type + '). Reintentando…');
    ultimoLatido = Date.now() - 22000;   // reintenta pronto
  });
}
/* ---------- Medidor de conexión ---------- */
let llamadaVis = null, inicioConexion = 0, tardo = 0, previo = null;
async function medir() {
  const pc = llamadaVis?.peerConnection;
  if (!pc || enRejilla) return;
  const datos = await pc.getStats();
  let video, par;
  datos.forEach(s => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') video = s;
    if (s.type === 'transport' && s.selectedCandidatePairId) par = datos.get(s.selectedCandidatePairId);
  });
  if (!par) datos.forEach(s => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') par = s; });
  if (!video?.bytesReceived) return;
  tardo ||= (Date.now() - inicioConexion) / 1000;
  if (previo && video.timestamp > previo.timestamp) {
    const seg = (video.timestamp - previo.timestamp) / 1000;
    const kbps = Math.round((video.bytesReceived - previo.bytesReceived) * 8 / seg / 1000);
    const fps = Math.round(((video.framesDecoded || 0) - (previo.framesDecoded || 0)) / seg);
    const perdidos = Math.max(0, video.packetsLost - previo.packetsLost), recibidos = video.packetsReceived - previo.packetsReceived;
    const perdida = Math.round(perdidos / (perdidos + recibidos || 1) * 100);
    const ruta = [par?.localCandidateId, par?.remoteCandidateId].some(id => datos.get(id)?.candidateType === 'relay') ? 'por servidor intermedio' : 'directa';
    const ida = Math.round((par?.currentRoundTripTime || 0) * 1000);
    $('red').textContent = `📶 Ruta ${ruta} · ${kbps} kbps · ${fps} imágenes/s · ${video.frameWidth || 0}×${video.frameHeight || 0} · respuesta ${ida} ms · pérdida ${perdida}% · conectó en ${tardo.toFixed(0)} s`;
  }
  previo = video;
}

function modoVisor(inicial) {
  modo = 'visor';
  codigo = inicial || localStorage.ver || '';
  $('entrada').value = codigo;
  abrirPanel();
  const usar = () => {
    codigo = $('entrada').value.trim().toLowerCase();
    if (!mini) { localStorage.ver = codigo; localStorage.modo = 'visor'; }
    conectar();
  };
  $('conectar').onsubmit = e => { e.preventDefault(); desbloquearAudio(); window.Notification?.requestPermission(); usar(); };
  if (codigo) usar();
  setInterval(medir, 3000);
  // si la imagen se queda congelada, se vuelve a conectar sola
  let posicion = 0, quieto = 0;
  setInterval(() => {
    const v = $('video');
    quieto = codigo && control?.open && v.srcObject && !v.paused && !document.hidden && v.currentTime === posicion ? quieto + 1 : 0;
    posicion = v.currentTime;
    if (quieto >= 4) { quieto = 0; conectar(); }
  }, 3000);
  setInterval(() => {
    if (control?.open) control.send({ t: 'latido' });
    if (codigo && !enRejilla && Date.now() - ultimoLatido > 25000) conectar();
  }, 3000);
  const volver = () => { if (codigo && !enRejilla && !document.hidden && Date.now() - ultimoLatido > 6000) conectar(); };
  document.addEventListener('visibilitychange', volver);
  addEventListener('online', () => codigo && !enRejilla && conectar());
  addEventListener('pagehide', () => control?.open && control.send({ t: 'adios' }));
  addEventListener('pageshow', e => e.persisted && !enRejilla && conectar());
}
async function empezarAHablar() {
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

/* ---------- Varias cámaras ---------- */
let enRejilla = false;
const camaras = () => { const l = leer('camaras'); return Array.isArray(l) ? l : []; };
const guardarCamaras = l => { localStorage.camaras = JSON.stringify(l); };
function recordarCamara(cod, nombre) {
  if (mini || !cod) return;
  const l = camaras(), c = l.find(x => x.codigo === cod);
  if (c?.nombre === nombre) return;
  if (c) c.nombre = nombre; else l.push({ codigo: cod, nombre });
  guardarCamaras(l);
}
function verCamara(cod) {
  $('entrada').value = codigo = localStorage.ver = cod;
  localStorage.modo = 'visor';
  document.querySelector('[data-vista=vivo]').click();
}
function pintarRejilla() {
  $('rejilla').replaceChildren(...camaras().map((c, i) => {
    const celda = document.createElement('div'); celda.className = 'celda';
    const marco = document.createElement('iframe');
    marco.allow = 'autoplay';
    setTimeout(() => { if (celda.isConnected) marco.src = location.pathname + '?mini=1#ver=' + encodeURIComponent(c.codigo); }, i * 1500);
    const pie = document.createElement('div'); pie.className = 'fila';
    const nombre = document.createElement('b'); nombre.textContent = c.nombre || c.codigo;
    const boton = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; return b; };
    pie.append(nombre, boton('Abrir', () => verCamara(c.codigo)),
      boton('Quitar', () => { if (confirm('¿Quitar esta cámara de la lista?')) { guardarCamaras(camaras().filter(x => x.codigo !== c.codigo)); if (c.codigo === codigo) { codigo = $('entrada').value = ''; delete localStorage.ver; } pintarRejilla(); } }));
    celda.append(marco, pie);
    return celda;
  }));
}
function mostrarRejilla(si) {
  if (modo !== 'visor' || si === enRejilla) return;
  enRejilla = si;
  if (si) {   // se suelta la conexión grande para no gastar datos dos veces
    control?.open && control.send({ t: 'adios' });
    visorPeer?.destroy(); control = null; alerta(false); $('video').srcObject = null;
    $('monitor').classList.remove('en-linea');
    pintarRejilla(); estado('Mis cámaras');
  } else { $('rejilla').replaceChildren(); if (codigo) conectar(); }
}
$('agregar').onsubmit = e => {
  e.preventDefault();
  const cod = $('nuevaCam').value.trim().toLowerCase();
  if (cod) recordarCamara(cod, cod);
  $('nuevaCam').value = ''; pintarRejilla();
};

/* ---------- Servidor intermedio ---------- */
function prepararTurn() {
  const t = leer('turn');
  $('turnUrl').value = t.url || ''; $('turnUser').value = t.user || ''; $('turnPass').value = t.pass || '';
}
$('turnGuardar').onclick = () => {
  localStorage.turn = JSON.stringify({ url: $('turnUrl').value.trim(), user: $('turnUser').value.trim(), pass: $('turnPass').value.trim() });
  $('turnEstado').textContent = 'Guardado';
  if (modo === 'camara') { [...visores.keys()].forEach(id => quitarVisor(id)); peer.destroy(); publicar(); }
  else if (codigo) conectar();
};
$('turnProbar').onclick = async () => {
  if (!leer('turn').url) { $('turnEstado').textContent = 'Primero guarda los datos del servidor'; return; }
  $('turnEstado').textContent = 'Probando…';
  const pc = new RTCPeerConnection({ iceServers: servidoresIce(), iceTransportPolicy: 'relay' });
  const ok = await new Promise(fin => {
    pc.onicecandidate = e => { if (e.candidate?.candidate.includes(' relay ')) fin(true); if (!e.candidate) fin(false); };
    pc.createDataChannel('prueba'); pc.createOffer().then(o => pc.setLocalDescription(o));
    setTimeout(() => fin(false), 15000);
  });
  pc.close();
  $('turnEstado').textContent = ok ? '✅ El servidor responde' : '❌ No responde. Revisa servidor, usuario y contraseña.';
};

/* ---------- Zona de vigilancia ---------- */
let marcando = false, inicioZona = null;
// offsetX/Y ya tienen en cuenta el giro y el zoom
const punto = e => [e.offsetX / $('capa').clientWidth, e.offsetY / $('capa').clientHeight].map(n => Math.min(1, Math.max(0, n)));
$('zona').onclick = () => { marcando = true; $('ajustes').close(); estado('Arrastra sobre la zona que quieres vigilar'); dibujar([]); };
$('sinZona').onclick = () => cambiar({ zona: null });
$('capa').onpointerdown = e => { if (marcando) { inicioZona = punto(e); $('capa').setPointerCapture(e.pointerId); } };
$('capa').onpointerup = e => {
  if (!marcando || !inicioZona) return;
  const [a, b] = inicioZona, [c, d] = punto(e);
  marcando = false; inicioZona = null; anterior = null;
  if (Math.abs(c - a) > 0.1 && Math.abs(d - b) > 0.1) cambiar({ zona: [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)] });
  estado('Zona actualizada');
};

/* ---------- Botones ---------- */
function abrirPanel() {
  $('inicio').hidden = true; $('panel').hidden = false;
  for (const id of ['salir', 'bAjustes', 'completa']) $(id).hidden = false;
  document.querySelectorAll('[data-solo]').forEach(e => { e.hidden = e.dataset.solo !== modo; });
  mostrarAjustes(); encuadrar(); prepararTurn();
}
document.querySelectorAll('[data-vista]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-vista]').forEach(x => x.classList.toggle('activo', x === b));
  document.querySelectorAll('[data-panel]').forEach(x => { x.hidden = x.dataset.panel !== b.dataset.vista; });
  mostrarRejilla(b.dataset.vista === 'camaras');
  if (b.dataset.vista === 'historial') cargarDia();
});
document.querySelectorAll('[data-aj]').forEach(e => {
  e.onchange = () => cambiar({ [e.dataset.aj]: e.type === 'checkbox' ? e.checked : e.type === 'range' ? Number(e.value) : e.value });
});
const enCamara = (aqui, cmd) => () => modo === 'camara' ? aqui() : orden({ cmd });
$('irCamara').onclick = modoCamara;
$('irVisor').onclick = () => { desbloquearAudio(); modoVisor(); };
if (mini) window.Notification = undefined;
$('salir').onclick = () => {
  if (modo === 'camara' && !confirm('¿Dejar de vigilar?')) return;
  delete localStorage.modo; location.hash = ''; location.reload();
};
$('bAjustes').onclick = () => $('ajustes').showModal();
$('completa').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('monitor').requestFullscreen?.();
$('lentes').onchange = () => modo === 'camara' ? elegirLente($('lentes').value) : orden({ cmd: 'lente', id: $('lentes').value });
$('armar').onclick = () => cambiar({ alarma: !aj.alarma });
$('sirenaOn').onclick = () => { desbloquearAudio(); cambiar({ sirena: !aj.sirena }); };
$('linterna').onclick = enCamara(linterna, 'linterna');
$('girar').onclick = enCamara(girar, 'girar');
$('grabar').onclick = enCamara(grabarManual, 'grabar');
$('probar').onclick = () => { desbloquearAudio(); modo === 'camara' ? ejecutar({ cmd: 'sonar' }) : orden({ cmd: 'sonar' }); };
$('silenciar').onclick = () => {
  if (modo === 'camara') return detenerPorUsuario();
  alerta(false); orden({ cmd: 'callar' });
};
$('activarAudio').onclick = () => { $('activarAudio').hidden = true; desbloquearAudio(); setTimeout(() => tocar(sonando && aj.sirena), 100); };
document.addEventListener('pointerdown', () => { if (modo) desbloquearAudio(); });
$('nocturno').onclick = () => $('nocturno').classList.toggle('activo', $('pantalla').classList.toggle('claro'));
$('foto').onclick = () => {
  const v = $('video');
  if (!v.videoWidth) return;
  const c = document.createElement('canvas'), lado = local.giro % 180 !== 0;
  c.width = lado ? v.videoHeight : v.videoWidth; c.height = lado ? v.videoWidth : v.videoHeight;
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2); g.rotate(local.giro * Math.PI / 180); g.drawImage(v, -v.videoWidth / 2, -v.videoHeight / 2);
  c.toBlob(b => descargarBlob(b, `foto-${sello(Date.now())}.jpg`), 'image/jpeg', 0.92);
};
$('hablar').onpointerdown = e => { e.preventDefault(); $('hablar').setPointerCapture(e.pointerId); empezarAHablar(); };
$('hablar').onpointerup = $('hablar').onpointercancel = dejarDeHablar;
$('oscurecer').onclick = () => {
  $('negro').hidden = false; document.body.classList.add('apagada');
  document.documentElement.requestFullscreen?.().catch(() => {});
  despierto();
};
$('negro').ondblclick = () => {   // dos toques, para no encenderla sin querer
  $('negro').hidden = true; document.body.classList.remove('apagada');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
};
$('sonido').onclick = () => { const v = $('video'); v.muted = !v.muted; v.play(); $('sonido').classList.toggle('activo', !v.muted); };
$('copiar').onclick = async () => {
  const t = leer('turn');   // el enlace lleva también el servidor intermedio, para no escribirlo dos veces
  const enlace = location.href.split('#')[0] + '#ver=' + localStorage.codigo + (t.url ? '&t=' + encodeURIComponent(btoa(encodeURIComponent(JSON.stringify(t)))) : '');
  try { await navigator.clipboard.writeText(enlace); estado('Enlace copiado'); } catch { prompt('Copia este enlace:', enlace); }
};
$('nuevoCodigo').onclick = () => {
  if (!confirm('Los enlaces anteriores dejarán de funcionar. ¿Cambiar el código?')) return;
  usarCodigo(codigoNuevo());
};
function usarCodigo(c) {
  localStorage.codigo = c;
  [...visores.keys()].forEach(id => quitarVisor(id));
  peer.destroy(); publicar();
}
$('guardarCodigo').onclick = () => {
  const c = $('miCodigo').value.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{6,38})[a-z0-9]$/.test(c) || !/[a-z]/.test(c) || !/[0-9]/.test(c))
    return alert('Usa de 8 a 40 caracteres: letras sin acentos y números (puedes poner guiones en medio).');
  if (!confirm('Los enlaces anteriores dejarán de funcionar. ¿Usar "' + c + '"?')) return;
  usarCodigo(c); $('miCodigo').value = '';
};
$('dia').onchange = cargarDia; $('actualizar').onclick = cargarDia; $('filtro').onchange = pintarDia;
$('bajarRepro').onclick = () => actualRepro && descargarBlob(actualRepro.blob, actualRepro.nombre);

navigator.serviceWorker?.register('sw.js').catch(() => {});
// Al abrir, vuelve solo a lo que estaba haciendo este equipo
if (location.hash.startsWith('#ver=')) {
  const datos = new URLSearchParams(location.hash.slice(1));
  if (datos.get('t') && !mini) try {
    const t = JSON.parse(decodeURIComponent(atob(datos.get('t'))));
    localStorage.turn = JSON.stringify({ url: String(t.url), user: String(t.user), pass: String(t.pass) });
  } catch {}
  modoVisor(datos.get('ver'));
}
else if (localStorage.modo === 'visor') modoVisor();
else if (localStorage.modo === 'camara') modoCamara();
