// Ajustes avanzados. Normalmente no hace falta tocar nada.
window.CONFIG = {
  // Servidor que presenta la cámara con el visor. null = servidor gratuito de PeerJS.
  servidor: null,
  // Si desde la calle no conecta, hay que añadir aquí un servidor TURN:
  // { urls: 'turn:SERVIDOR:3478', username: 'USUARIO', credential: 'CLAVE' }
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ]
};
