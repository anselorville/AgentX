import { GrokPlugin } from "../plugins/grok/index.mjs";
import { HermesPlugin } from "../plugins/hermes/index.mjs";
import { MusePlugin } from "../plugins/muse/index.mjs";

const PLUGINS = {
  hermes: HermesPlugin,
  grok: GrokPlugin,
  muse: MusePlugin
};

export function listPlugins() {
  return Object.keys(PLUGINS);
}

export function createPlugin(name, options) {
  const key = String(name || "").toLowerCase();
  const PluginClass = PLUGINS[key];
  if (!PluginClass) {
    throw new Error(`不支持的插件类型: ${name} (可用: ${listPlugins().join(", ")})`);
  }
  return new PluginClass(options);
}
