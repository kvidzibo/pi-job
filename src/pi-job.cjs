// Copied into the owning session's private directory. No install or PATH changes.
const { join } = require("node:path");
const { connect } = require("node:net");

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

const socket = connect(join(__dirname, "ipc"), () => {
  socket.write(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + "\n");
});
let response = "";
socket.setEncoding("utf8");
socket.on("data", chunk => { response += chunk; });
socket.on("error", () => fail("Pi Job session unavailable."));
socket.on("end", () => {
  if (response.startsWith("+")) console.log(response.slice(1));
  else fail(response.slice(1) || "Pi Job session closed.");
});
