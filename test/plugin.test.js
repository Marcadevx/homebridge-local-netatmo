import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
// Use the same HAP implementation as the installed Homebridge test host.
const { HomebridgeAPI } = await import(new URL('./api.js', import.meta.resolve('homebridge')));
import register, { LocalNetatmoPlatform } from '../dist/index.js';
import { parseConfig, parseSnapshot, readModules } from '../dist/client.js';
import { syncSensors } from '../dist/sensors.js';

const log = { info() {}, warn() {}, error: assert.fail };
const reading = (serviceId, metric, value, status = 0) => ({ serviceId, metric, value, status });
const indoor = (temperature = 22) => ({
  id: 1, name: 'Indoor', readings: [
    reading(1, 'temperature', temperature), reading(2, 'humidity', 48),
    reading(3, 'carbonDioxide', 1250), reading(3, 'carbonDioxideDetected', 0),
    reading(4, 'airQuality', 2),
  ],
});
const outdoor = {
  id: 2, name: 'Outdoor', readings: [
    reading(10, 'temperature', -4.5), reading(11, 'humidity', 80),
    reading(12, 'battery', 70), reading(12, 'batteryLow', 0), reading(12, 'chargingState', 2),
  ],
};
const snapshot = () => ({
  source: 'homekit', readAt: new Date().toISOString(), accessories: [indoor(), outdoor],
});

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

function setup() {
  const api = new HomebridgeAPI();
  const platform = new LocalNetatmoPlatform(log, {}, api);
  const registered = [];
  api.on('registerPlatformAccessories', items => registered.push(...items));
  return { api, platform, registered, S: api.hap.Service, C: api.hap.Characteristic };
}

test('Homebridge UI alias matches the platform registered by the entry point', async () => {
  const api = new HomebridgeAPI();
  const registration = once(api, 'registerPlatform');
  register(api);
  const [name, plugin] = await registration;
  const schema = JSON.parse(readFileSync(new URL('../config.schema.json', import.meta.url)));
  assert.equal(name, schema.pluginAlias);
  assert.equal(plugin, LocalNetatmoPlatform);
});

test('base paths work and invalid configurations fail before sending requests', () => {
  assert.equal(parseConfig({ baseUrl: 'https://host/proxy/' }).url.pathname, '/proxy/api/readings');
  assert.equal(parseConfig({}).interval, 30000);
  for (const baseUrl of ['file:///tmp', 'http://name:secret@host', 'http://host/?key=x', 'abc']) {
    assert.throws(() => parseConfig({ baseUrl }));
  }
  for (const pollInterval of [-1, 0, 9, 10000, '30', 10.3]) {
    assert.throws(() => parseConfig({ pollInterval }));
  }
});

test('rejects stale, duplicate or malformed snapshots', () => {
  assert.deepEqual(parseSnapshot(snapshot()), [indoor(), outdoor]);
  for (const overrides of [
    { readAt: 'invalid' }, { readAt: new Date(Date.now() - 180000).toISOString() },
    { accessories: [indoor(), indoor()] }, { accessories: [indoor('22')] }, { source: 'wrong' },
  ]) assert.throws(() => parseSnapshot({ ...snapshot(), ...overrides }));
});

test('launch reads the authenticated API and registers real Homebridge services', { timeout: 5000 }, async t => {
  const baseUrl = await serve(t, (req, res) => {
    assert.equal(req.url, '/api/readings');
    assert.equal(req.headers.authorization, 'Bearer test-only');
    res.end(JSON.stringify(snapshot()));
  });
  const api = new HomebridgeAPI();
  const { Service: S, Characteristic: C } = api.hap;
  new LocalNetatmoPlatform(log, { baseUrl, apiToken: 'test-only' }, api);
  t.after(() => api.emit('shutdown'));
  const registered = [];
  api.on('registerPlatformAccessories', items => registered.push(...items));
  const ready = once(api, 'registerPlatformAccessories');
  api.emit('didFinishLaunching');
  await ready;
  const [inside, outside] = registered;
  assert.equal(registered.length, 2);
  assert.equal(inside.getService(S.HumiditySensor).getCharacteristic(C.CurrentRelativeHumidity).value, 48);
  assert.equal(inside.getService(S.AirQualitySensor).getCharacteristic(C.AirQuality).value, 2);
  const co2 = inside.getService(S.CarbonDioxideSensor);
  assert.equal(co2.getCharacteristic(C.CarbonDioxideLevel).value, 1250);
  assert.equal(co2.getCharacteristic(C.CarbonDioxideDetected).value, 0);
  assert.equal(outside.getService(S.TemperatureSensor).getCharacteristic(C.CurrentTemperature).value, -4.5);
  const battery = outside.getService(S.Battery);
  assert.equal(battery.getCharacteristic(C.BatteryLevel).value, 70);
  assert.equal(battery.getCharacteristic(C.StatusLowBattery).value, 0);
  assert.equal(battery.getCharacteristic(C.ChargingState).value, 2);
});

test('a temperature crossing generates a HAP change without a Home app read', () => {
  const { platform, registered, S, C } = setup();
  platform.sync([indoor(24)]);
  const temperature = registered[0].getService(S.TemperatureSensor).getCharacteristic(C.CurrentTemperature);
  const events = [];
  temperature.on('change', ({ oldValue, newValue }) => events.push([oldValue, newValue]));
  platform.sync([indoor(26)]);
  platform.sync([indoor(23)]);
  assert.deepEqual(events, [[24, 26], [26, 23]]);
  assert.equal(registered.length, 1);
});

test('cache restore, changed order, loss and recovery preserve identities', async () => {
  const first = setup();
  first.platform.sync([indoor(), outdoor]);
  const { api, platform, registered, S, C } = setup();
  const restored = first.registered.map(a => api.platformAccessory.deserialize(
    JSON.parse(JSON.stringify(api.platformAccessory.serialize(a))),
  ));
  for (const item of restored) platform.configureAccessory(item);
  const temp = restored[0].getService(S.TemperatureSensor).getCharacteristic(C.CurrentTemperature);
  await assert.rejects(temp.handleGetRequest(), err => err === api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  platform.sync([outdoor, indoor(21)]);
  assert.equal(await temp.handleGetRequest(), 21);
  platform.sync([outdoor]);
  await assert.rejects(temp.handleGetRequest());
  platform.sync([{ ...indoor(25), name: 'Renamed' }]);
  assert.equal(await temp.handleGetRequest(), 25);
  assert.equal(registered.length, 0);
});

test('failed readings and faults affect only their service, never produce fake zeroes', async () => {
  const { platform, registered, S, C } = setup();
  platform.sync([indoor()]);
  const sensor = registered[0].getService(S.TemperatureSensor).getCharacteristic(C.CurrentTemperature);
  const humidity = registered[0].getService(S.HumiditySensor).getCharacteristic(C.CurrentRelativeHumidity);
  for (const failed of [reading(1, 'temperature', null, -70402), reading(1, 'temperature', 500), reading(1, 'statusFault', 1)]) {
    const data = indoor();
    if (failed.metric === 'statusFault') data.readings.push(failed);
    else data.readings[0] = failed;
    platform.sync([data]);
    await assert.rejects(sensor.handleGetRequest());
    assert.equal(await humidity.handleGetRequest(), 48);
  }
  platform.sync([indoor(0)]);
  assert.equal(await sensor.handleGetRequest(), 0);
});

test('separate services of the same type survive reordering, battery-only modules are ignored', () => {
  const { api, platform, registered, S, C } = setup();
  const data = indoor();
  data.readings.push(reading(8, 'temperature', 16));
  platform.sync([data, { id: 4, name: 'Rain', readings: [reading(4, 'battery', 23)] }]);
  assert.equal(registered.length, 1);
  data.readings.reverse();
  assert.equal(syncSensors(api, registered[0], data), false);
  const other = registered[0].getServiceById(S.TemperatureSensor, 'netatmo-8');
  assert.equal(other.getCharacteristic(C.CurrentTemperature).value, 16);
});

test('HTTP failures never log API tokens or server response bodies, redirects are refused', async t => {
  let code = 401;
  let requests = 0;
  const baseUrl = await serve(t, (_req, res) => {
    requests++;
    res.writeHead(code, { Location: '/other' });
    res.end('sensitive');
  });
  const settings = parseConfig({ baseUrl, apiToken: 'private-test-value' });
  const error = await readModules(settings, new AbortController().signal).catch(e => e);
  assert.match(error.message, /401/);
  assert.doesNotMatch(error.message, /private-test-value|sensitive/);
  code = 302;
  await assert.rejects(readModules(settings, new AbortController().signal));
  assert.equal(requests, 2);
});

test('failure after success marks readings unavailable, retries recover and shutdown stops polling', async t => {
  const { api, registered, S, C } = setup();
  const warnings = [];
  const messages = [];
  let status = 502;
  const baseUrl = await serve(t, (_req, res) => {
    res.writeHead(status);
    res.end(JSON.stringify(snapshot()));
  });
  const config = { baseUrl };
  const platform = new LocalNetatmoPlatform({
    warn: msg => warnings.push(msg), info: msg => messages.push(msg),
  }, config, api);
  t.after(() => api.emit('shutdown'));
  platform.sync([indoor()]);
  const temp = registered[0].getService(S.TemperatureSensor).getCharacteristic(C.CurrentTemperature);
  const settings = parseConfig(config);
  const cycle = async () => {
    await platform.poll(settings);
    clearTimeout(platform.timer);
  };
  await cycle();
  await assert.rejects(temp.handleGetRequest());
  await cycle();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /502/);
  status = 200;
  await platform.poll(settings);
  assert.equal(await temp.handleGetRequest(), 22);
  assert.ok(messages.some(msg => msg.includes('restored')));
  api.emit('shutdown');
  assert.ok(platform.shutdown.signal.aborted);
});
