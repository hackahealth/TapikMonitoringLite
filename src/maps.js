/** Inverter maps, generated from the main server by sync.js. */
const MAPS = require('./shared/inverterMaps.json');
const byId = new Map(MAPS.map(m => [m.id, m]));
module.exports = {
  list: () => MAPS.map(m => ({ id: m.id, name: m.name, protocol: m.protocol, notes: m.notes,
    keys: m.registers.map(r => ({ key: r.key, name: r.name, unit: r.unit })) })),
  get: id => byId.get(id) || null,
};
