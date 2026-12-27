import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { deleteKittyImage, getCapabilities } from "@earendil-works/pi-tui";
import { randomInt } from "node:crypto";
import { deflateSync, gunzipSync } from "node:zlib";
import { statusMark } from "./card.ts";
import { elapsed, type Jobs } from "./jobs.ts";

// A 36 px alpha mask of a clock, two cells wide.
const mask = "H4sIAAAAAAACA5WUvUtCURTADzzxLdUQ5FxT77W45QdFBaEStCUkgkZqrlZzVP+Bb0ktqQya25oaUxdHTV2aXhBBW6BgcDvnvqfe93wOneWejx/33HvPORfg3zKrbGwoM9PjrjVNZ1y+HnZlRyLzwQTR09IEEnxjNmkFbMhBn/vb2nE8fqx1uNFPWpBL8g2KytBWSgPyXIi7kOPVILxeg6qSb7xTkBLdGjfJMZbjinxH6YZnklpoVUyjzljdVG/ogC5Dz1Ci4Xs0GGuYqlzDQMpQ8V0GyzDJgIoH192k7SBdACcGShgKk1JERXFmVAxdkYKp2uDMQBeTUaWRzU9j8hj0ACzjcjKNyWLQB7CFy76FGWijBtrDYAhgE5fYmHmiErxHrAzlOh0zSw1e80ePmGsOF02or3TyQ9D3OhmacWa6e8fSKIvPBL0Id7e9IZfYJ2Nl8Q0jqJRsbTl/djZjVj5EtptqqjiNwcrvsKaQRrrqMCtyfdQbIDWFHhOkLPQYBKhX7207yRV09vwjO0mXrakiolIilhA8F3x2SiNKveazc27ZOWnMYDefjUaP8l1u9BK2AwZa9llu+iZuIaV0y59wKDk9mTtcML8O/Srknv4Hefzb26sL///b4A8cwZ7/EAUAAA==";
const key = "pi-job";
const screen = "pi-job-icon-screen";

// KITTY_WINDOW_ID alone can leak into other terminals or multiplexer panes.
function directKitty() {
  const { TERM, TERM_PROGRAM, KITTY_WINDOW_ID, TMUX, STY, ZELLIJ } = process.env;
  return process.stdout.isTTY && KITTY_WINDOW_ID && TERM === "xterm-kitty" && (!TERM_PROGRAM || TERM_PROGRAM.toLowerCase() === "kitty") &&
    !TMUX && !STY && !ZELLIJ && getCapabilities().images === "kitty";
}

export function upload(id: number, rgb: number[]) {
  const alpha = gunzipSync(Buffer.from(mask, "base64"));
  const rgba = Buffer.alloc(4 * alpha.length);
  alpha.forEach((a, i) => {
    rgba.set(rgb, i * 4);
    rgba[i * 4 + 3] = a;
  });
  return `\x1b_Ga=T,U=1,q=2,i=${id},f=32,s=36,v=36,o=z,c=2,r=1;${deflateSync(rgba).toString("base64")}\x1b\\`;
}

export function span(ms: number) {
  const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60);
  if (!minutes) return seconds + "s";
  return minutes < 60 ? minutes + "m" : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function footer(ui: ExtensionUIContext, jobs: Jobs) {
  const id = randomInt(65536, 0x1000000);
  let tint: string | undefined, data = "", status: string | undefined, timer: NodeJS.Timeout | undefined;

  // Only text belongs in setStatus: Pi redraws the whole screen for image lines.
  function icon() {
    const color = ui.theme.getFgAnsi("accent");
    const rgb = color.match(/38;2;(\d+);(\d+);(\d+)m/);
    if (!rgb || !directKitty()) return ui.theme.fg("accent", "◷");
    if (color !== tint) {
      // Kitty stores graphics separately on the normal and alternate screens.
      if (!tint) ui.setWidget(screen, tui => {
        let mode = tui.mode;
        return { invalidate() {}, render() {
          if (mode !== tui.mode) {
            mode = tui.mode;
            process.stdout.write(data);
          }
          return [];
        } };
      }, { placement: "belowEditor" });
      tint = color;
      data = upload(id, rgb.slice(1).map(Number));
      process.stdout.write(data);
    }
    // Kitty reads the image ID from the placeholder's foreground color.
    return `\x1b[38;2;${id >> 16};${(id >> 8) & 255};${id & 255}m` + "\u{10eeee}".repeat(2) + "\x1b[39m";
  }

  function paint(show: boolean) {
    const { running } = jobs;
    clearInterval(timer);
    let next: string | undefined;
    if (show && running.length) {
      timer = setInterval(() => paint(show), 1000).unref();
      const { theme } = ui;
      next = statusMark + icon() + " " + theme.fg("text", `${running.length} job${running.length > 1 ? "s" : ""}`) +
        theme.fg("dim", " · ") + theme.fg("muted", span(Math.max(...running.map(elapsed)))) + statusMark;
    }
    if (next === status) return;
    status = next;
    ui.setStatus(key, next);
  }

  return { paint, clear() {
    paint(false);
    if (!tint) return;
    ui.setWidget(screen, undefined);
    process.stdout.write(deleteKittyImage(id));
  } };
}
