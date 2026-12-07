// Narrow bridge between the windows and the main process.
const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED = /^(app|gate|audio|seg|speaker|settings|display|engine|lexicon|session|sessions|world|map):/;
const guard = (ch) => {
  if (!ALLOWED.test(ch)) throw new Error(`Blocked IPC channel: ${ch}`);
  return ch;
};

contextBridge.exposeInMainWorld('cs', {
  invoke: (ch, payload) => ipcRenderer.invoke(guard(ch), payload),
  send: (ch, payload) => ipcRenderer.send(guard(ch), payload),
  on: (ch, cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on(guard(ch), fn);
    return () => ipcRenderer.removeListener(ch, fn);
  },
});
