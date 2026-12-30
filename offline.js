// Offline support: keeps imported files and named save games on the device (IndexedDB)
(() => {
  const $ = id => document.getElementById(id);
  let restoring = false;
  const dbp = new Promise((res, rej) => {
    const r = indexedDB.open('fallout-companion', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('files'); r.result.createObjectStore('saves'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  async function tx(store, mode, fn) {
    const t = (await dbp).transaction(store, mode), req = fn(t.objectStore(store));
    return new Promise((res, rej) => { t.oncomplete = () => res(req?.result); t.onerror = t.onabort = () => rej(t.error); });
  }
  const put = (store, key, value) => tx(store, 'readwrite', s => s.put(value, key));
  const all = async store => {
    const keys = await tx(store, 'readonly', s => s.getAllKeys()), values = await tx(store, 'readonly', s => s.getAll());
    return keys.map((k, i) => [k, values[i]]);
  };
  const fail = err => showToast(`Could not store on this device: ${err?.message || err}`, 'danger');

  // Remember card and scenario data whenever the app accepts it
  for (const [fn, key] of [['acceptCardData', 'json:card'], ['loadScenarioData', 'json:scenario']]) {
    const original = window[fn];
    window[fn] = function (data, ...rest) {
      const copy = JSON.stringify(data), result = original.call(this, data, ...rest);
      if (!restoring) Promise.resolve(result).then(() => put('files', key, copy)).catch(fail);
      return result;
    };
  }
  // Remember images and MP3s as they are selected
  const inputs = { img: $('images-folder-input'), mp3: $('audio-folder-input') };
  for (const [kind, input] of Object.entries(inputs)) {
    input.addEventListener('change', () => {
      if (restoring) return;
      const files = [...input.files].filter(f => kind === 'img' ? f.type.startsWith('image/') : /\.mp3$/i.test(f.name));
      Promise.all(files.map(f => put('files', `${kind}:${f.name.toLowerCase()}`, f))).then(refresh).catch(fail);
    }, true);
  }
  function feed(input, files) {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
    delete input.files;
  }

  const panel = document.createElement('section');
  panel.className = 'terminal-card rounded-xl p-4 text-sm';
  const btn = 'border border-pip-green text-pip-green rounded px-3';
  panel.innerHTML = `<h2 class="text-pip-green font-mono mb-2">// ON THIS DEVICE</h2>
    <p id="stored-status" class="text-pip-muted mb-2"></p>
    <div class="flex flex-wrap gap-2 mb-3">
      <button id="pick-img" class="${btn}">Add image files</button><button id="pick-mp3" class="${btn}">Add MP3 files</button>
      <input id="pick-img-input" type="file" accept="image/*" multiple class="hidden"><input id="pick-mp3-input" type="file" accept=".mp3,audio/mpeg" multiple class="hidden">
    </div>
    <h2 class="text-pip-amber font-mono mb-2">// SAVED GAMES</h2>
    <div class="flex gap-2 mb-2"><input id="slot-name" class="flex-1 bg-black text-pip-green border border-pip-border rounded p-2" placeholder="Name this save"><button id="slot-save" class="${btn}">SAVE</button></div>
    <div id="slot-list" class="flex flex-col gap-2"></div>`;
  $('tab-setup').prepend(panel);

  // Pick individual files, for when folder selection is unavailable
  for (const kind of ['img', 'mp3']) {
    const picker = $(`pick-${kind}-input`);
    $(`pick-${kind}`).onclick = () => picker.click();
    picker.onchange = () => { feed(inputs[kind], [...picker.files]); picker.value = ''; };
  }

  async function refresh() {
    const keys = await tx('files', 'readonly', s => s.getAllKeys());
    const n = p => keys.filter(k => k.startsWith(p)).length;
    $('stored-status').textContent = `Stored: card data ${n('json:card') ? 'yes' : 'no'}, scenario data ${n('json:scenario') ? 'yes' : 'no'}, ${n('img:')} images, ${n('mp3:')} MP3s.`;
    const saves = (await all('saves')).sort((a, b) => b[1].when - a[1].when);
    $('slot-list').replaceChildren(...saves.map(([name, save]) => {
      const row = document.createElement('div'); row.className = 'flex items-center gap-2';
      const label = document.createElement('span'); label.className = 'flex-1';
      label.textContent = `${name} · ${new Date(save.when).toLocaleString()}`;
      const load = Object.assign(document.createElement('button'), { className: btn, textContent: 'LOAD' });
      load.onclick = () => {
        if (!confirm(`Load "${name}"? It replaces the current game.`)) return;
        try { applySavePayload(JSON.parse(save.data)); showTab('play'); } catch (err) { showToast(`Could not load save: ${err.message}`, 'danger'); }
      };
      const del = Object.assign(document.createElement('button'), { className: 'border border-pip-danger text-pip-danger rounded px-3', textContent: 'DELETE' });
      del.onclick = async () => { if (confirm(`Delete "${name}"?`)) { await tx('saves', 'readwrite', s => s.delete(name)); refresh(); } };
      row.append(label, load, del); return row;
    }));
  }
  $('slot-save').onclick = async () => {
    const name = $('slot-name').value.trim() || `Game ${new Date().toLocaleString()}`;
    const exists = await tx('saves', 'readonly', s => s.getKey(name));
    if (exists && !confirm(`Overwrite "${name}"?`)) return;
    try { await put('saves', name, { when: Date.now(), data: JSON.stringify(getSavePayload()) }); $('slot-name').value = ''; showToast('Game saved.', 'green'); refresh(); }
    catch (err) { fail(err); }
  };

  async function restore() {
    restoring = true;
    try {
      const stored = await all('files'), get = key => stored.find(([k]) => k === key)?.[1];
      if (get('json:card')) await acceptCardData(JSON.parse(get('json:card')), 'this device');
      if (get('json:scenario')) loadScenarioData(JSON.parse(get('json:scenario')));
      for (const [kind, input] of Object.entries(inputs)) {
        const files = stored.filter(([k]) => k.startsWith(`${kind}:`)).map(([, f]) => f);
        if (files.length) feed(input, files);
      }
      if (get('json:card') && session.scenario) showTab('play');
    } catch (err) { showToast(`Could not restore stored files: ${err.message}`, 'danger'); }
    restoring = false;
    refresh();
  }
  const wait = () => sessionInitializing ? setTimeout(wait, 50) : restore();
  wait();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
