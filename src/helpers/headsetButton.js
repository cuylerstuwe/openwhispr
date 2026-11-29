const { spawn } = require("node:child_process");
const readline = require("node:readline");

const names = {
  "000c:00cd": "Play / pause",
  "000c:00b0": "Play",
  "000c:00b1": "Pause",
  "000c:00b5": "Next track",
  "000c:00b6": "Previous track",
  "000c:00b7": "Stop",
  "000c:00e2": "Mute speakers",
  "000c:00e9": "Volume up",
  "000c:00ea": "Volume down",
  "000b:0020": "Call button",
  "000b:0021": "Flash",
  "000b:002f": "Mute microphone",
};
const bindingPattern =
  /^(?:[a-f0-9]{4}:){2}000[bc]:[a-f0-9]{4}:[a-f0-9]{2}\/(?:000[bc]:[a-f0-9]{4}|pulse)$/;

function buttonLabel(binding) {
  if (!binding) return "";
  const usage = binding.split("/")[1];
  if (usage === "pulse") return "Unlabelled headset call-control pulse";
  return names[usage] || "Headset button " + usage;
}

// State is per live device handle and report ID. The saved binding uses the model
// and collection so it still matches after reconnecting or changing USB ports.
class ButtonReports {
  constructor(now = Date.now) {
    this.now = now;
    this.devices = new Map();
  }

  consume(line, savedPulse = "") {
    const [type, handle, collection, state] = line.split(" ");
    if (type === "device") {
      this.devices.delete(handle);
      this.devices.set(handle, { readyAt: this.now() + 1200, reports: new Map() });
      return [];
    }
    if (type !== "state" || !collection || !state) return [];
    if (!this.devices.has(handle)) this.devices.set(handle, { readyAt: 0, reports: new Map() });
    const device = this.devices.get(handle);
    const last = device.reports.get(collection) || { active: [], named: false, releaseUntil: 0 };
    const active = state.split(",").filter((v) => /^000[bc]:[a-f0-9]{4}$/.test(v));
    const nonzero = state !== "zero";
    const release = state === "zero" && last.nonzero;
    const releaseUntil = release ? this.now() + 350 : last.releaseUntil;
    device.reports.set(collection, {
      active,
      named: last.named || active.length > 0 || state === "other",
      nonzero,
      releaseUntil,
    });
    if (this.now() < device.readyAt) return [];
    const pressed = active.filter((v) => !last.active.includes(v));
    // A release (and its burst of duplicate status reports) is not a tap.
    // Later standalone pulses can drive an explicitly learned binding again.
    // Keep learning conservative on interfaces already known to send named controls.
    const acceptsPulse = !last.named || savedPulse === collection + "/pulse";
    if (
      state === "zero" &&
      !release &&
      this.now() >= releaseUntil &&
      acceptsPulse &&
      /:000b:0005:[a-f0-9]{2}$/.test(collection)
    )
      pressed.push("pulse");
    return pressed.map((v) => collection + "/" + v).filter((v) => bindingPattern.test(v));
  }
}

class HeadsetButton {
  constructor({ binary, binding, save, toggle, changed, now = Date.now }) {
    this.binary = binary;
    this.binding = bindingPattern.test(binding) ? binding : "";
    this.save = save;
    this.toggle = toggle;
    this.changed = changed;
    this.now = now;
    this.phase = "idle";
    this.notice = "";
    this.candidate = "";
    this.ignoreUntil = 0;
    this.reports = new ButtonReports(now);
  }

  status() {
    return {
      bound: buttonLabel(this.binding),
      candidate: buttonLabel(this.candidate),
      phase: this.phase,
      notice: this.notice,
    };
  }

  start() {
    if (this.child || (!this.binding && this.phase === "idle")) return;
    clearTimeout(this.retry);
    const child = spawn(this.binary, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    this.child = child;
    this.reports = new ButtonReports(this.now);
    this.ignoreUntil = this.now() + 500;
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.child !== child) return;
      if (line === "ready") {
        if (this.notice === "The headset listener is unavailable.") this.notice = "";
        this.changed(this.status());
      } else {
        this.report(line);
      }
    });
    child.on("error", () => {}); // close follows spawn errors as well as runtime exits.
    child.once("close", () => {
      if (this.child !== child) return;
      this.child = null;
      this.endLearning();
      this.notice = "The headset listener is unavailable.";
      this.changed(this.status());
      if (this.binding) this.retry = setTimeout(() => this.start(), 3000);
    });
  }

  report(line) {
    const presses = this.reports.consume(line, this.phase === "idle" ? this.binding : "");
    if (!presses.length || this.now() < this.ignoreUntil) return;
    if (this.phase === "listening" || this.phase === "repeat") {
      if (presses.length !== 1) return;
      const candidate = presses[0];
      const repeated = this.phase === "repeat" && this.candidate === candidate;
      this.candidate = candidate;
      this.phase = repeated ? "confirm" : "repeat";
      this.ignoreUntil = this.now() + 450;
      if (repeated) clearTimeout(this.timeout);
      this.changed(this.status());
    } else if (this.phase === "idle" && presses.includes(this.binding)) {
      this.ignoreUntil = this.now() + 350;
      this.toggle();
    }
  }

  endLearning() {
    clearTimeout(this.timeout);
    this.phase = "idle";
    this.candidate = "";
  }

  async action(action) {
    if (this.phase === "saving" || action === "status") return this.status();
    this.notice = "";
    if (action === "learn") {
      this.endLearning();
      this.phase = "listening";
      this.start();
      this.timeout = setTimeout(() => {
        this.endLearning();
        this.notice = "Timed out. Try the multifunction button again.";
        if (!this.binding) this.stop();
        this.changed(this.status());
      }, 45000);
    } else if (action === "cancel") {
      this.endLearning();
    } else if (action === "clear" || (action === "use" && this.phase === "confirm")) {
      const next = action === "clear" ? "" : this.candidate;
      clearTimeout(this.timeout);
      this.phase = "saving";
      try {
        await this.save(next);
        this.binding = next;
      } catch {
        this.notice = "Could not save the headset button.";
      }
      this.endLearning();
      this.ignoreUntil = this.now() + 500;
    }
    if (this.phase === "idle" && !this.binding) this.stop();
    this.changed(this.status());
    return this.status();
  }

  stop() {
    clearTimeout(this.retry);
    clearTimeout(this.timeout);
    const child = this.child;
    this.child = null;
    child?.stdin.end();
  }
}

module.exports = { HeadsetButton, ButtonReports, buttonLabel };
