// What the server (server.js) needs of connectors, from the store (connectors/store.js) and the host
// (connectors/host.js): whether one is there, its actions, running them, and its state for the
// shards that may read it (permissions.connectors), with one listener on the host for every watcher.
const { EventEmitter } = require('events');

function createConnectorHub({ store, host }) {
  const watchers = new Set(); // { ids, cb }
  const notify = (id) => { for (const w of watchers) if (w.ids.includes(id)) w.cb(); };
  host.on('state', notify);
  host.on('status', notify);
  const entry = (id) => store.get(id);
  // Installed and enabled: what a shard's action can use
  const has = (id) => !!(entry(id) && entry(id).enabled);
  const events = new EventEmitter();

  return {
    has,
    name: (id) => (entry(id) ? entry(id).manifest.name || id : id),
    // The connector's action as its manifest declares it, or null
    action: (id, actionId) => (entry(id) ? entry(id).manifest.actions.find((a) => a.id === actionId) || null : null),
    invoke: (id, actionId, opts) => (has(id) ? host.invoke(id, actionId, opts) : Promise.resolve({ ok: false, reason: 'missing' })),
    // { connectors: { id: state }, connectorStatus: { id: status } } for these connectors. A status
    // is the host's (running, connected, connecting, disconnected, error, starting, restarting,
    // crashed, stopped), 'disabled', or 'missing' when it isn't installed.
    values(ids) {
      const connectors = {};
      const connectorStatus = {};
      for (const id of ids) {
        const e = entry(id);
        connectors[id] = e && e.enabled ? host.state(id) : {};
        connectorStatus[id] = !e ? 'missing' : !e.enabled ? 'disabled' : host.status(id).status;
      }
      return { connectors, connectorStatus };
    },
    // cb() whenever the state or status of one of these connectors changes; returns stop()
    watch(ids, cb) {
      const w = { ids: [...ids], cb };
      watchers.add(w);
      return () => watchers.delete(w);
    },
    // Installed, removed, turned on or off (main.js calls it): watchers see the new status
    changed() {
      for (const w of watchers) w.cb();
      events.emit('changed');
    },
    close() {
      host.off('state', notify);
      host.off('status', notify);
      watchers.clear();
    },
  };
}

module.exports = { createConnectorHub };
