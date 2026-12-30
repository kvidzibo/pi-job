import { DynamicBorder, getSettingsListTheme, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Container, SettingsList, Text } from "@earendil-works/pi-tui";
import type { BarItem } from "./bar.ts";
import { barEditor } from "./bar-editor.ts";
import { views, type Settings, type View } from "./config.ts";

const names: Record<View, string> = { mixed: "Mixed", compact: "Compact", detailed: "Detailed" };

export function menu(ui: ExtensionUIContext, settings: Settings, change: (patch: Partial<Settings>) => void, preview: (items: BarItem[]) => void) {
  let { bottomBar } = settings;
  return ui.custom<void>((_tui, theme, _keys, done) => {
    const list = new SettingsList([
      { id: "timeoutMinutes", label: "Time limit (minutes)", currentValue: String(settings.timeoutMinutes),
        values: ["15", "30", "60", "120", "240", "480"], description: "Used when a job sets no limit of its own." },
      { id: "quietMinutes", label: "Silence reminder (minutes)", currentValue: String(settings.quietMinutes || "Off"),
        values: ["Off", "5", "10", "15", "20", "30", "60"], description: "Wake the agent once after this long without new output. The job keeps running." },
      { id: "logLines", label: "Log lines on wake", currentValue: String(settings.logLines),
        values: ["10", "20", "50", "100"], description: "How much of the log the agent sees in reminders and results." },
      { id: "descriptionWords", label: "Description limit (words)", currentValue: String(settings.descriptionWords || "Off"),
        values: ["Off", "10", "15", "20", "30"], description: "The most words the agent may use to describe a new job. Off: new jobs show only their command." },
      { id: "jobList", label: "Job list", currentValue: names[settings.jobList], values: views.map(view => names[view]),
        description: "Mixed: details for running jobs, one line for finished ones. Compact: one line per job, click for details. Detailed: details for every job." },
      { id: "bottomBar", label: "Bottom bar", currentValue: "Customize", description: "Choose what the footer shows, and in which order.",
        submenu: (_value, close) => barEditor(theme, bottomBar, preview, items => {
          if (items) change({ bottomBar: bottomBar = items });
          preview(bottomBar);
          close();
        }) },
    ], 10, getSettingsListTheme(), (id, value) => change(id === "jobList"
      ? { jobList: views.find(view => names[view] === value) } : { [id]: value === "Off" ? 0 : Number(value) }), () => done());
    const box = new Container();
    const rule = () => new DynamicBorder(text => theme.fg("border", text));
    box.addChild(rule());
    box.addChild(new Text(theme.fg("accent", theme.bold("Pi Job")) + theme.fg("muted", " · Settings"), 1, 0));
    box.addChild(list);
    box.addChild(rule());
    return Object.assign(box, { capturesViewportInput: true, handleInput: (data: string) => list.handleInput(data) });
  }, { blocked: { kind: "question", message: "Pi Job settings" } });
}
