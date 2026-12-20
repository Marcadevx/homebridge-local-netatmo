import type { API, Characteristic, PlatformAccessory, Service } from 'homebridge';
import type { Module, Reading } from './client.js';

const definitions = [
  ['TemperatureSensor', 'Temperature', [
    ['temperature', 'CurrentTemperature', -270, 100],
  ]],
  ['HumiditySensor', 'Humidity', [
    ['humidity', 'CurrentRelativeHumidity', 0, 100],
  ]],
  ['AirQualitySensor', 'Air Quality', [
    ['airQuality', 'AirQuality', 0, 5],
  ]],
  ['CarbonDioxideSensor', 'CO2', [
    ['carbonDioxideDetected', 'CarbonDioxideDetected', 0, 1],
    ['carbonDioxide', 'CarbonDioxideLevel', 0, 100000],
  ]],
  ['Battery', 'Battery', [
    ['batteryLow', 'StatusLowBattery', 0, 1],
    ['battery', 'BatteryLevel', 0, 100],
    ['chargingState', 'ChargingState', 0, 2],
  ]],
] as const;

export function hasSensors(module: Module) {
  return module.readings.some(r => definitions.some(([kind, , fields]) =>
    kind !== 'Battery' && fields.some(([metric]) => r.metric === metric)));
}

function validValue(reading: Reading | undefined, min: number, max: number) {
  if (!reading || reading.status !== 0 || reading.value === null ||
      reading.value < min || reading.value > max ||
      (max <= 5 && !Number.isInteger(reading.value))) {
    return undefined;
  }
  return reading.value;
}

// A hardware module may expose multiple services of the same kind. Match on the
// original service ID as well as the HAP type, never on array order or names.
export function syncSensors(api: API, accessory: PlatformAccessory, module?: Module) {
  const { Service: S, Characteristic: C, HapStatusError, HAPStatus } = api.hap;
  const offline = new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  const updated = new Set<Characteristic>();
  let changed = false;
  const groups = new Map<number, Map<string, Reading>>();
  for (const reading of module?.readings ?? []) {
    const group = groups.get(reading.serviceId) ?? new Map<string, Reading>();
    group.set(reading.metric, reading);
    groups.set(reading.serviceId, group);
  }

  for (const [id, group] of groups) {
    const fault = group.get('statusFault');
    for (const [kind, label, fields] of definitions) {
      const primary = fields.find(([metric]) => group.has(metric));
      if (!primary) continue;
      const subtype = 'netatmo-' + id;
      let service: Service | undefined = accessory.getServiceById(S[kind], subtype);
      if (!service) {
        const name = group.get(primary[0])?.serviceName || accessory.displayName + ' ' + label;
        service = accessory.addService(S[kind], name, subtype);
        changed = true;
      }
      for (const [metric, key, min, max] of fields) {
        const reading = group.get(metric);
        if (!reading) continue;
        if (!service.testCharacteristic(C[key])) changed = true;
        const characteristic = service.getCharacteristic(C[key]);
        const value = fault && validValue(fault, 0, 1) !== 0
          ? undefined : validValue(reading, min, max);
        characteristic.updateValue(value ?? offline);
        updated.add(characteristic);
      }
    }
  }

  // Keep missing services registered for automations. Never present a cached
  // temperature or a default alarm state as a fresh observation.
  for (const service of accessory.services) {
    if (!service.subtype?.startsWith('netatmo-')) continue;
    for (const characteristic of service.characteristics) {
      if (characteristic.UUID !== C.Name.UUID && !updated.has(characteristic)) {
        characteristic.updateValue(offline);
      }
    }
  }
  return changed;
}
