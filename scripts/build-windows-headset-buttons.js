const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function buildHeadsetButtons(destination) {
  const source = path.join(__dirname, "..", "resources", "windows-headset-buttons.cs");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (process.platform === "win32") {
    const compiler = path.join(
      process.env.SystemRoot,
      "Microsoft.NET",
      "Framework",
      "v4.0.30319",
      "csc.exe"
    );
    execFileSync(
      compiler,
      [
        "/nologo",
        "/optimize+",
        "/target:exe",
        "/platform:anycpu",
        "/reference:System.Windows.Forms.dll",
        "/out:" + destination,
        source,
      ],
      { stdio: "inherit" }
    );
  } else {
    execFileSync(
      "mcs",
      ["-optimize+", "-r:System.Windows.Forms.dll", "-out:" + destination, source],
      { stdio: "inherit" }
    );
  }
}

if (require.main === module) {
  buildHeadsetButtons(
    path.join(__dirname, "..", "resources", "bin", "windows-headset-buttons.exe")
  );
}

module.exports = { buildHeadsetButtons };
