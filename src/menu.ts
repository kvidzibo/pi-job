import { DynamicBorder, getSettingsListTheme, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Container, SettingsList, Text } from "@earendil-works/pi-tui";
import type { Settings } from "./config.ts";

export function menu(ui: ExtensionUIContext, settings: Settings, change: (patch: Partial<Settings>) => void) {
  return ui.custom<void>((_tui, theme, _keys, done) => {
    const list = new SettingsList([
      { id: "timeoutMinutes", label: "Time limit (minutes)", currentValue: String(settings.timeoutMinutes),
        values: ["15", "30", "60", "120", "240", "480"], description: "Used when a job sets no limit of its own." },
      { id: "logLines", label: "Log lines on wake", currentValue: String(settings.logLines),
        values: ["10", "20", "50", "100"], description: "How much of the log the agent sees when a job ends." },
      { id: "bottomBar", label: "Bottom bar", currentValue: settings.bottomBar ? "On" : "Off",
        values: ["On", "Off"], description: "Show running jobs in the footer." },
    ], 10, getSettingsListTheme(), (id, value) => change({ [id]: id === "bottomBar" ? value === "On" : Number(value) }), () => done());
    const box = new Container();
    const rule = () => new DynamicBorder(text => theme.fg("border", text));
    box.addChild(rule());
    box.addChild(new Text(theme.fg("accent", theme.bold("Pi Job")) + theme.fg("muted", " · Settings"), 1, 0));
    box.addChild(list);
    box.addChild(rule());
    return Object.assign(box, { capturesViewportInput: true, handleInput: (data: string) => list.handleInput(data) });
  }, { blocked: { kind: "question", message: "Pi Job settings" } });
}
