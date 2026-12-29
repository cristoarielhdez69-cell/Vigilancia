'use strict';
// Detección de personas. Funciona en segundo plano (worker) o, si el equipo no puede, en la propia página.
(() => {
  let rapido, modelo, porLento = false, ultimoLento = 0, p;

  const enZona = c => {
    if (!p.zona) return true;
    const x = (c[0] + c[2]) / 2, y = (c[1] + c[3]) / 2;
    return x >= p.zona[0] && x <= p.zona[2] && y >= p.zona[1] && y <= p.zona[3];
  };

  async function cuerpos(v) {
    const salida = tf.tidy(() => {
      const img = tf.browser.fromPixels(v).toFloat().mul(p.brillo).clipByValue(0, 255);
      const [h, w] = img.shape;
      const lado = n => Math.max(32, Math.round(n * 320 / Math.max(h, w) / 32) * 32);
      return rapido.execute(tf.image.resizeBilinear(img, [lado(h), lado(w)]).expandDims(0).toInt());
    });
    const filas = (await salida.array())[0];
    salida.dispose();
    const min = Math.max(0.1, 0.4 - p.sensibilidad * 0.033);
    // cada fila: 17 puntos del cuerpo (y, x, confianza) y después la caja y su confianza
    return filas.filter(f => f[55] >= min && f.slice(0, 51).filter((n, i) => i % 3 === 2 && n > 0.25).length >= 5)
      .map(f => ({ caja: [f[52], f[51], f[54], f[53]] })).filter(x => enZona(x.caja));
  }
  async function segundo(v, [a, b, c, d]) {
    const salida = tf.tidy(() => {
      const img = tf.browser.fromPixels(v).toFloat();
      const [h, w] = img.shape, x = Math.floor(a * w), y = Math.floor(b * h);
      const parte = img.slice([y, x, 0], [Math.max(8, Math.floor(d * h) - y), Math.max(8, Math.floor(c * w) - x), 3]);
      return modelo.execute(tf.image.resizeBilinear(parte.mul(p.brillo).clipByValue(0, 255), [512, 512]).expandDims(0), 'tower_0/detections');
    });
    const filas = (await salida.array())[0];
    salida.dispose();
    const min = 0.6 - p.sensibilidad * 0.035;
    return filas.filter(f => f[5] === 0 && f[4] >= min)
      .map(f => ({ caja: [a + f[0] / 512 * (c - a), b + f[1] / 512 * (d - b), a + f[2] / 512 * (c - a), b + f[3] / 512 * (d - b)] }))
      .filter(x => enZona(x.caja));
  }
  function ampliar([a, b, c, d]) {
    const lado = Math.min(1, Math.max(0.45, (c - a) * 1.6, (d - b) * 1.3));
    const x = Math.min(1 - lado, Math.max(0, (a + c - lado) / 2)), y = Math.min(1 - lado, Math.max(0, (b + d - lado) / 2));
    return [x, y, x + lado, y + lado];
  }

  self.cargarDetector = async () => {
    rapido = await tf.loadGraphModel('modelo/movenet-multipose.json');
    modelo = await tf.loadGraphModel('modelo/centernet.json');
    // primera pasada en vacío: así la primera persona real no tiene que esperar
    const vacia = new ImageData(640, 480);
    p = { sensibilidad: 6, brillo: 1, zona: null };
    await cuerpos(vacia); await segundo(vacia, [0, 0, 1, 1]);
  };
  self.detectarPersonas = async (v, datos) => {
    p = datos;
    let personas = await cuerpos(v);
    // segunda opinión: cuando hay movimiento, o cada 5 s por si alguien está quieto y lejos
    if (!personas.length && (p.hayCambio || porLento || Date.now() - ultimoLento > 5000)) {
      ultimoLento = Date.now();
      personas = await segundo(v, [0, 0, 1, 1]);
      if (!personas.length && p.hayCambio) personas = await segundo(v, ampliar(p.caja));
      porLento = personas.length > 0;
    } else porLento = false;
    return personas;
  };
})();
