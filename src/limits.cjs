const { readFileSync } = require("node:fs");
const { getPriority } = require("node:os");

/** This process's CPU limits. Only Linux has a CPU list. */
exports.limits = () => {
  let cpus;
  try {
    cpus = /^Cpus_allowed_list:\s*(\S+)$/m.exec(readFileSync("/proc/self/status", "utf8"))?.[1];
  } catch { /* Not Linux. */ }
  return { nice: getPriority(), cpus };
};
