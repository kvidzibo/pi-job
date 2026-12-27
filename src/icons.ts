import type { ExtensionUIContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { deleteKittyImage, getCapabilities } from "@earendil-works/pi-tui";
import { randomInt } from "node:crypto";
import { deflateSync, gunzipSync } from "node:zlib";

// 36 px high alpha masks. Each cell is 18 px wide. All but the clock match Pi Child.
const masks: Record<string, string> = {
  "◷": "H4sIAAAAAAACA5WUvUtCURTADzzxLdUQ5FxT77W45QdFBaEStCUkgkZqrlZzVP+Bb0ktqQya25oaUxdHTV2aXhBBW6BgcDvnvqfe93wOneWejx/33HvPORfg3zKrbGwoM9PjrjVNZ1y+HnZlRyLzwQTR09IEEnxjNmkFbMhBn/vb2nE8fqx1uNFPWpBL8g2KytBWSgPyXIi7kOPVILxeg6qSb7xTkBLdGjfJMZbjinxH6YZnklpoVUyjzljdVG/ogC5Dz1Ci4Xs0GGuYqlzDQMpQ8V0GyzDJgIoH192k7SBdACcGShgKk1JERXFmVAxdkYKp2uDMQBeTUaWRzU9j8hj0ACzjcjKNyWLQB7CFy76FGWijBtrDYAhgE5fYmHmiErxHrAzlOh0zSw1e80ePmGsOF02or3TyQ9D3OhmacWa6e8fSKIvPBL0Id7e9IZfYJ2Nl8Q0jqJRsbTl/djZjVj5EtptqqjiNwcrvsKaQRrrqMCtyfdQbIDWFHhOkLPQYBKhX7207yRV09vwjO0mXrakiolIilhA8F3x2SiNKveazc27ZOWnMYDefjUaP8l1u9BK2AwZa9llu+iZuIaV0y59wKDk9mTtcML8O/Srknv4Hefzb26sL///b4A8cwZ7/EAUAAA==",
  "✔": "H4sIAAAAAAAAA5XTO0gDQRAG4D93mMTOBwkWIYigghZiJRgbG+EKOxs7BRubw85KCAaxEIIEbMROsBCxEKwkTQQDUdOZQu1MoYURDsWoya1kZ9dgc5nd6gbmY29mZwDmmb9plFLcZHWGz4UQwkuYmK5MXcjjGqDBohDGauFNI/4fWjvaiHt2NyJH2nyko1zUV9DojN+/gYoydTfERvE7XdEk26D3VqFijI96rhU67eaj6KVCuxYfhQ414htgS6F9fvOAZYUOTND0N6HjwJpSpX87F68SugrsXsJrTXRSh/YFocfgd3JlUk6HGUKvo8FlkHrvp8hpyrDpBCMkf2Tehgxiz3TVZgcE0Ba9yOJPCOXtjmrCl5mrAFYIPXEmlrr2YGPIk1+NGQbCHN2wZKuZ3eYggHapuk6oHOapRUqn+j7HeQhWWbTPGhMBThsVDPYwr9HXGB9hylcqbYD+hqISMVIjchX9WSME5FpqzxAhnK3Vspz3/QVY25dZmAcAAA==",
  "✘": "H4sIAAAAAAAAA2NgIAqw9b1718eGX7z//////1cyoithXAkS74dw3oLY/1vR1bSChd8iq/mfiKok8T+ymn4I75cTshKnXxBRqF0cRyHcjzoIJRrvIGKnuKACIrchAvfEGXCKYOjCZjKD3Q+I4ComsK+XQF3oguKLBIgoJATaoJx0tNBAEkdRjxKqcPNR7UUBHMcgUu+g7j/GgaEE4V8MXyMDWAhg+BoZwFyC4WtkkAhTk4hTCdzXGCFDkl1EuJkIvxMRhsTEBRFxSkTaICKNEZFWiUjzxOQdYvIgMXmZmDKBmLKFmDKKIAAAeMydAxAFAAA=",
  "⚠": "H4sIAAAAAAAAA7XSPSxDURQH8KOIFgkibSK+2wFpEMEmTIgYSISBRSKWGtTAYJKIRYh0sFhq0EmCxYCoj8F3wkYsYhBBkFY0Qdu/856+19e+vmcQZ3nn5PzuvefePKL/iaTfQJHH/3nWpUtKnyDEiJ7xigRfFdqkjfsz7a/AqiYxnANXKTTGskHL9HOzk8h4Cxxp3E7uCbYjsRmVzoicmSCyn4E1osoWE7WzHkxkpoGgnRzASTJtA3cZapL/DiwQ7fEWZVQfBsbVxg0ECokO2VQRLQN+SzypDAJTJBvrBzAXb9aBl5yooXngwxZLGrnlJIWx+IGlGJJ0ANykKQ1NAOFapenmTh/FmMx7wKsgKZfAhUFMN9gUi9kQZ81R44iWTY9frp8s9VpeGNl2Rx7NKGU9vLJXKlTjxV+EyOwDPFLDfno3rHyQSBHzXFtAyCoV/LBPWUJi+wRc8gHHvLZaKqpCwKSQ8D/hM8um9Q3u6EiLwIPws20Cs4pJM/IURTnvWsLfFWCv3Jo4nGxy2QxANw7F99zXI4E68dD0OZ+WCO3WSKMZCjTmMalf/0/xDSUNUlAQBQAA",
};

// KITTY_WINDOW_ID alone can leak into other terminals or multiplexer panes.
function directKitty() {
  const { TERM, TERM_PROGRAM, KITTY_WINDOW_ID, TMUX, STY, ZELLIJ } = process.env;
  return process.stdout.isTTY && KITTY_WINDOW_ID && TERM === "xterm-kitty" && (!TERM_PROGRAM || TERM_PROGRAM.toLowerCase() === "kitty") &&
    !TMUX && !STY && !ZELLIJ && getCapabilities().images === "kitty";
}

export function upload(id: number, glyph: string, rgb: number[]) {
  const alpha = gunzipSync(Buffer.from(masks[glyph], "base64"));
  const rgba = Buffer.alloc(4 * alpha.length);
  alpha.forEach((a, i) => {
    rgba.set(rgb, i * 4);
    rgba[i * 4 + 3] = a;
  });
  const width = alpha.length / 36, cols = width / 18;
  return { cols, data: `\x1b_Ga=T,U=1,q=2,i=${id},f=32,s=${width},v=36,o=z,c=${cols},r=1;${deflateSync(rgba).toString("base64")}\x1b\\` };
}

const screen = "pi-job-icon-screen";

// Only text belongs in setStatus: Pi redraws the whole screen for image lines.
export function icons(ui: ExtensionUIContext) {
  const firstId = randomInt(65536, 0x1000000 - 16);
  const cache = new Map<string, { id: number; tint: string; text: string; data: string }>();

  // Kitty stores graphics separately on the normal and alternate screens.
  function watchScreen() {
    ui.setWidget(screen, tui => {
      let mode = tui.mode;
      return { invalidate() {}, render() {
        if (mode !== tui.mode) {
          mode = tui.mode;
          for (const { data } of cache.values()) process.stdout.write(data);
        }
        return [];
      } };
    }, { placement: "belowEditor" });
  }

  return {
    render(color: ThemeColor, glyph: string) {
      const tint = ui.theme.getFgAnsi(color);
      const rgb = tint.match(/38;2;(\d+);(\d+);(\d+)m/);
      if (!rgb || !directKitty()) return ui.theme.fg(color, glyph);
      const key = glyph + color;
      const cached = cache.get(key);
      if (cached?.tint === tint) return cached.text;
      if (!cache.size) watchScreen();
      const id = cached?.id ?? firstId + cache.size;
      const { cols, data } = upload(id, glyph, rgb.slice(1).map(Number));
      process.stdout.write(data);
      // Kitty reads the image ID from the placeholder's foreground color.
      const text = `\x1b[38;2;${id >> 16};${(id >> 8) & 255};${id & 255}m` + "\u{10eeee}".repeat(cols) + "\x1b[39m";
      cache.set(key, { id, tint, text, data });
      return text;
    },
    clear() {
      if (cache.size) ui.setWidget(screen, undefined);
      for (const { id } of cache.values()) process.stdout.write(deleteKittyImage(id));
      cache.clear();
    },
  };
}
