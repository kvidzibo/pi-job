// Pi gives shell commands their session ID and the address of its private socket.
const { connect } = require("node:net");
const { limits } = require("./limits.cjs");

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

const address = process.env["PI_JOB_CLI_" + Buffer.from(process.env.PI_SESSION_ID ?? "").toString("hex")];
if (!address) {
  fail("Pi Job session unavailable. Use Pi's bash tool; after an update, run /reload.");
  process.exit();
}

const socket = connect(address, () => {
  socket.write(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env, limits: limits() }) + "\n");
});
let response = "";
socket.setEncoding("utf8");
socket.on("data", chunk => { response += chunk; });
socket.on("error", () => fail("Pi Job session unavailable."));
socket.on("end", () => {
  if (response.startsWith("+")) console.log(response.slice(1));
  else fail(response.slice(1) || "Pi Job session closed.");
});
