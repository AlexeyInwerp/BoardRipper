// PixiJS reads navigator.userAgent at module import time. Unit tests run in Node,
// so provide the minimal browser global without switching the whole suite to jsdom.
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Node.js test environment' },
  });
}
