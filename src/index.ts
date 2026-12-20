import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import { ApiError, parseConfig, readModules, type Module } from './client.js';
import { hasSensors, syncSensors } from './sensors.js';

const PLUGIN = 'homebridge-local-netatmo';
const PLATFORM = 'LocalNetatmo';

export default function register(api: API) {
  api.registerPlatform(PLATFORM, LocalNetatmoPlatform);
}

export class LocalNetatmoPlatform implements DynamicPlatformPlugin {
  private readonly accessories = new Map<string, PlatformAccessory>();
  private readonly shutdown = new AbortController();
  private timer?: NodeJS.Timeout;
  private lastError?: string;

  constructor(private readonly log: Logging, config: PlatformConfig, private readonly api: API) {
    try {
      const settings = parseConfig(config);
      api.on('didFinishLaunching', () => { void this.poll(settings); });
      api.on('shutdown', () => {
        this.shutdown.abort();
        clearTimeout(this.timer);
      });
    } catch (error) {
      log.error(error instanceof ApiError ? error.message : 'Invalid Local-Netatmo configuration.');
    }
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.accessories.set(accessory.UUID, accessory);
    syncSensors(this.api, accessory);
  }

  private async poll(settings: ReturnType<typeof parseConfig>) {
    const { signal } = this.shutdown;
    try {
      const modules = await readModules(settings, signal);
      if (signal.aborted) return;
      this.sync(modules);
      if (this.lastError) this.log.info('Local-Netatmo connection restored.');
      this.lastError = undefined;
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof ApiError ? error.message : 'Local-Netatmo read failed. Check connectivity and API response.';
      if (message !== this.lastError) this.log.warn(message);
      this.lastError = message;
      this.sync([]);
    } finally {
      // Schedule only after completion so slow station reads never overlap.
      if (!signal.aborted) this.timer = setTimeout(() => void this.poll(settings), settings.interval);
    }
  }

  private sync(modules: Module[]) {
    const { hap } = this.api;
    const missing = new Set(this.accessories.keys());
    for (const module of modules) {
      const uuid = hap.uuid.generate(PLUGIN + ':' + module.id);
      let accessory = this.accessories.get(uuid);
      if (!accessory && !hasSensors(module)) continue;
      missing.delete(uuid);
      if (!accessory) {
        accessory = new this.api.platformAccessory(module.name || 'Netatmo ' + module.id, uuid, hap.Categories.SENSOR);
        accessory.getService(hap.Service.AccessoryInformation)!
          .setCharacteristic(hap.Characteristic.Manufacturer, 'Netatmo')
          .setCharacteristic(hap.Characteristic.Model, 'Weather Station Module')
          .setCharacteristic(hap.Characteristic.SerialNumber, 'LocalNetatmo-' + module.id);
        syncSensors(this.api, accessory, module);
        this.api.registerPlatformAccessories(PLUGIN, PLATFORM, [accessory]);
        this.accessories.set(uuid, accessory);
        this.log.info('Added Netatmo module ' + module.id);
      } else if (syncSensors(this.api, accessory, module)) {
        this.api.updatePlatformAccessories([accessory]);
      }
    }
    for (const uuid of missing) syncSensors(this.api, this.accessories.get(uuid)!);
  }
}
