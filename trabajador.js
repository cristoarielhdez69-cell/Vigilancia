'use strict';
importScripts('vendor/tf.min.js', 'detector.js');
(async () => {
  try {
    await tf.ready();
    if (tf.getBackend() !== 'webgl') throw new Error('sin aceleración');
    await cargarDetector();
    postMessage({ listo: true });
  } catch (e) { postMessage({ fallo: e.message }); }
})();
onmessage = async ({ data }) => {
  try { postMessage({ personas: await detectarPersonas(data.imagen, data.datos) }); }
  catch (e) { postMessage({ fallo: e.message }); }
  finally { data.imagen.close(); }
};
