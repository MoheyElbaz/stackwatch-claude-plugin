#!/usr/bin/env node
// stackwatch, GPL-3.0-or-later, https://github.com/MoheyElbaz/stackwatch-claude-plugin (bundled packages and their licenses: THIRD_PARTY_NOTICES.txt)
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
import {
  LEVELS,
  UNTRUSTED_NOTE,
  VERSION,
  actionsOf,
  addComponent,
  alertIssues,
  alertLevelFor,
  alertsReport,
  clean,
  cleanUrl,
  describeProjects,
  home,
  initProject,
  loadData,
  loadRegistry,
  logFile,
  markRead,
  markUnread,
  newsReport,
  refresh,
  refreshNow,
  removeComponent,
  renderAlerts,
  setAlertLevel,
  sourcesReport,
  updateData,
  updateProjects
} from "./chunks/chunk-LDHCURVY.mjs";
import "./chunks/chunk-2T433DRY.mjs";

// src/cli.ts
import { writeSync } from "node:fs";
import { parseArgs } from "node:util";

// src/hook.ts
import { appendFileSync, mkdirSync } from "node:fs";
var STALE_MS = 60 * 6e4;
var BUDGET_MS = 2e4;
async function sessionStartHook(now = Date.now(), doRefresh = () => refresh({ timeoutMs: 6e3, quick: true })) {
  try {
    const before = loadData();
    if (!Object.keys(before.stacks).length) return null;
    if (!before.lastRefresh || now - Date.parse(before.lastRefresh) > STALE_MS) {
      await Promise.race([doRefresh().catch((error) => log(`refresh: ${error.message}`)), new Promise((r) => setTimeout(r, BUDGET_MS).unref())]);
    }
    const data = loadData();
    const issues = alertIssues(data.items, (project) => alertLevelFor(data, project));
    const unread = issues.filter((i) => !i.top.read);
    const open = issues.length - unread.length;
    if (!issues.length) return null;
    if (!unread.length) return { systemMessage: `stackwatch: ${open} security alert${open === 1 ? "" : "s"} read but still open. /stackwatch:check` };
    const names = new Map(loadRegistry().sources.map((s) => [s.id, s.name]));
    return {
      systemMessage: message(unread, open),
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: [
          "<stackwatch-alerts>",
          `stackwatch has ${unread.length} unread security alert(s) for the user's projects (at or above each project's alert level).`,
          "Mention them briefly at the start of your reply and offer the security-check skill for details and fixes. They stay unread until the user marks them read.",
          UNTRUSTED_NOTE,
          "",
          renderAlerts(unread, (id) => names.get(id) ?? id, 6),
          "</stackwatch-alerts>"
        ].join("\n")
      }
    };
  } catch (error) {
    log(`hook: ${error.stack ?? error}`);
    return null;
  }
}
function message(unread, open) {
  const top = unread[0].top;
  const m = top.matches.find((x) => !x.dev) ?? top.matches[0];
  const what = `${top.level.toUpperCase()}${top.exploited ? ", exploited" : ""}: ${m.project} \xB7 ${m.component} ${m.version}${m.fixed ? ` \u2192 ${m.fixed}` : ""}`;
  const actions = actionsOf(unread);
  return `stackwatch: ${unread.length} unread security alert${unread.length === 1 ? "" : "s"} (${actions} thing${actions === 1 ? "" : "s"} to fix)${open ? `, +${open} read but open` : ""}. ${what}. /stackwatch:check`;
}
function log(line) {
  try {
    mkdirSync(home(), { recursive: true, mode: 448 });
    appendFileSync(logFile(), `[${(/* @__PURE__ */ new Date()).toISOString()}] ${line}
`, { mode: 384 });
  } catch {
  }
}

// src/notify.ts
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync as mkdirSync2, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
var LABEL = "dev.stackwatch.check";
async function notifyNew() {
  if (!loadData().settings?.notifications) return "Notifications are off. Turn them on with `stackwatch notifications on`.";
  const result = await refresh({ timeoutMs: 2e4 });
  const data = loadData();
  const fresh = alertIssues(data.items, (p) => alertLevelFor(data, p)).filter((i) => !i.top.read && !i.items.some((x) => x.notifiedAt));
  if (!fresh.length) return `No new alerts.${result.problems.length ? ` (${result.problems.length} source problem(s))` : ""}`;
  const text = summary(fresh);
  desktop(fresh.length === 1 ? headline(fresh[0]) : `${fresh.length} new security alerts. ${headline(fresh[0])}`);
  const command = data.settings?.notifyCommand;
  let sent = "";
  if (command) sent = await runCommand(command, text);
  const at = (/* @__PURE__ */ new Date()).toISOString();
  const ids = new Set(fresh.flatMap((i) => i.items.map((x) => x.id)));
  updateData((d) => {
    d.items = d.items.map((i) => ids.has(i.id) ? { ...i, notifiedAt: at } : i);
  });
  return `Announced ${fresh.length} new alert${fresh.length === 1 ? "" : "s"}${sent}.

${text}`;
}
function headline(issue) {
  const m = issue.top.matches.find((x) => !x.dev) ?? issue.top.matches[0];
  return `${issue.top.level.toUpperCase()}${issue.top.exploited ? " (exploited)" : ""}: ${m ? `${m.project} \xB7 ${m.component} ${m.version}${m.fixed ? ` \u2192 ${m.fixed}` : ""}` : clean(issue.top.title, 80)}`;
}
function summary(issues) {
  return issues.map((i) => `${headline(i)}
  ${clean(i.top.title)}
  ${[...i.top.cves.slice(0, 3).map((c) => clean(c, 40)), cleanUrl(i.top.url)].filter(Boolean).join(" \xB7 ")}`).join("\n\n");
}
function desktop(message2) {
  if (platform() === "darwin") {
    spawnSync("osascript", ["-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "stackwatch" sound name "Basso"', "-e", "end run", clean(message2, 200)]);
  } else if (platform() === "linux") {
    spawnSync("notify-send", ["stackwatch", clean(message2, 200)]);
  }
}
function runCommand(command, text) {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => err += d);
    child.on("error", (e) => resolve(` (notify command failed: ${e.message})`));
    child.on("close", (code) => resolve(code === 0 ? " and sent it with your notify command" : ` (notify command exited ${code}: ${err.trim().slice(0, 200)})`));
    child.stdin.end(`stackwatch: new security alerts

${text}
`);
  });
}
function setNotifyCommand(command) {
  return updateData((data) => {
    data.settings = { ...data.settings };
    if (command) data.settings.notifyCommand = command;
    else delete data.settings.notifyCommand;
    return command ? `New alerts will also be piped to: ${command}` : "Notify command removed; desktop notifications only.";
  });
}
function notifications(action, script) {
  if (action === "status") {
    const data = loadData();
    const on = !!data.settings?.notifications;
    return [
      `Notifications are ${on ? "on" : "off"}.`,
      on ? schedule("status", script) : "Turn them on with `stackwatch notifications on` (hourly check, desktop notification).",
      data.settings?.notifyCommand ? `Notify command: ${data.settings.notifyCommand}` : 'No notify command (set one with `stackwatch notify-command "<cmd>"`).'
    ].join("\n");
  }
  updateData((data) => {
    data.settings = { ...data.settings, notifications: action === "on" };
  });
  return action === "on" ? `Notifications on. ${schedule("install", script)}` : `Notifications off. ${schedule("remove", script)}`;
}
var plistPath = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
function schedule(action, script) {
  const everyHour = `0 * * * * ${process.execPath} ${script} notify >> ${join(home(), "schedule.log")} 2>&1`;
  if (platform() !== "darwin") {
    if (action === "status") return "Scheduling is set up by you on this system. Add this line with `crontab -e`:\n" + everyHour;
    return `On this system, add (or remove) this line with \`crontab -e\`:
${everyHour}`;
  }
  const domain = `gui/${process.getuid?.() ?? 501}`;
  if (action === "status") {
    const loaded2 = spawnSync("launchctl", ["print", `${domain}/${LABEL}`], { encoding: "utf8" }).status === 0;
    return loaded2 ? `Scheduled: checks every hour (${plistPath()}).` : "Not scheduled. Run `stackwatch schedule install`.";
  }
  spawnSync("launchctl", ["bootout", `${domain}/${LABEL}`]);
  if (action === "remove") {
    if (existsSync(plistPath())) rmSync(plistPath());
    return "Hourly check removed.";
  }
  mkdirSync2(join(homedir(), "Library", "LaunchAgents"), { recursive: true });
  mkdirSync2(home(), { recursive: true, mode: 448 });
  const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  writeFileSync(plistPath(), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(process.execPath)}</string><string>${xml(script)}</string><string>notify</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(join(home(), "schedule.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(home(), "schedule.log"))}</string>
</dict>
</plist>
`);
  const loaded = spawnSync("launchctl", ["bootstrap", domain, plistPath()], { encoding: "utf8" });
  if (loaded.status !== 0) return `Wrote ${plistPath()} but launchctl refused it: ${loaded.stderr.trim()}`;
  return `Scheduled: every hour, new alerts become a desktop notification${loadData().settings?.notifyCommand ? " and go to your notify command" : ""}. Log: ${join(home(), "schedule.log")}`;
}

// src/cli.ts
var HELP = `stackwatch ${VERSION}: security news and alerts for the tech your projects run on

  alerts [project] [--read]               unread critical/high alerts (--read: also read but still open)
  news [--all] [--source id] [--project p] [--product p] [--min level] [--limit n]
                                          everything the sources said, unread first
  read <id...> | --alerts | --source id | --all  [--note text]
                                          mark items read
  unread <id...>                          mark items unread
  refresh                                 read every source now
  sources                                 list the sources (sources.json + ~/.stackwatch/sources.json)

  init [path] [--name n] [--exclude a,b] [--ssh user@host] [--port n] [--identity key] [--level l]
                                          register a project: its files, its server's versions, a first check
  update [project]                        re-scan files and server, show what changed, check again
  add <project> <name> <version> --product p [--note t]
                                          add what neither can see, by hand
  remove <project> <name>                 remove one added by hand
  level <critical|high|medium|low> [project]
                                          lowest level that raises an alert (default high)
  list                                    projects with their risk

  notifications on|off|status             alerts outside Claude, off by default: on = hourly check + desktop notification
  notify-command "<cmd>" | --clear        with notifications on, also pipe new alerts to your command ("mail -s stackwatch you@example.com")
  notify                                  what the hourly check runs: refresh, announce each new alert once

  hook                                    Claude Code SessionStart hook
  mcp                                     run the MCP server on stdio

Levels: ${LEVELS.join(", ")}. Data: ~/.stackwatch/data.json (STACKWATCH_HOME to move it).`;
async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      exclude: { type: "string" },
      product: { type: "string" },
      note: { type: "string" },
      ssh: { type: "string" },
      port: { type: "string" },
      identity: { type: "string" },
      level: { type: "string" },
      source: { type: "string" },
      project: { type: "string" },
      min: { type: "string" },
      limit: { type: "string" },
      all: { type: "boolean" },
      alerts: { type: "boolean" },
      read: { type: "boolean" },
      clear: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" }
    }
  });
  const [command, ...args] = positionals;
  if (values.version) return print(VERSION);
  if (values.help || !command || command === "help") return print(HELP);
  switch (command) {
    case "alerts": {
      const report = await alertsReport({ project: args[0], includeRead: values.read });
      print(report.text);
      return report.items.some((i) => !i.read) ? 2 : 0;
    }
    case "news": {
      const min = values.min;
      if (min && !LEVELS.includes(min)) throw new Error(`--min must be one of ${LEVELS.join(", ")}`);
      return print(await newsReport({ all: values.all, source: values.source, project: values.project, product: values.product, min, limit: values.limit ? Number(values.limit) : void 0 }));
    }
    case "read":
      return print(markRead({ ids: args, all: values.all, source: values.source, alerts: values.alerts, note: values.note }));
    case "unread":
      if (!args.length) throw new Error("usage: stackwatch unread <id...>");
      return print(markUnread(args));
    case "refresh":
      return print(await refreshNow());
    case "sources":
      return print(sourcesReport());
    case "init": {
      const level = values.level;
      if (level && !LEVELS.includes(level)) throw new Error(`--level must be one of ${LEVELS.join(", ")}`);
      return print(await initProject(args[0] ?? process.cwd(), {
        name: values.name,
        exclude: values.exclude?.split(",").map((s) => s.trim()).filter(Boolean),
        ...values.ssh ? { ssh: { target: values.ssh, ...values.port ? { port: Number(values.port) } : {}, ...values.identity ? { identity: values.identity } : {} } } : {},
        ...level ? { alertLevel: level } : {}
      }));
    }
    case "update":
      return print(await updateProjects(args[0]));
    case "level":
      if (!args[0]) throw new Error("usage: stackwatch level <critical|high|medium|low> [project]");
      return print(setAlertLevel(args[0], args[1]));
    case "add": {
      const [project, name, version] = args;
      if (!project || !name || !version) throw new Error("usage: stackwatch add <project> <name> <version> --product p");
      return print(addComponent(project, { name, version, ...values.product ? { product: values.product } : {}, ...values.note ? { note: values.note } : {} }));
    }
    case "remove":
      if (!args[0] || !args[1]) throw new Error("usage: stackwatch remove <project> <name>");
      return print(removeComponent(args[0], args[1]));
    case "list":
      return print(describeProjects());
    case "notify":
      return print(await notifyNew());
    case "notify-command":
      if (!values.clear && !args[0]) throw new Error('usage: stackwatch notify-command "<command>" | --clear');
      return print(setNotifyCommand(values.clear ? null : args.join(" ")));
    case "notifications": {
      const action = args[0] ?? "status";
      if (!["on", "off", "status"].includes(action)) throw new Error("usage: stackwatch notifications on|off|status");
      return print(notifications(action, process.argv[1]));
    }
    case "hook": {
      const output = await sessionStartHook();
      if (output) writeSync(1, JSON.stringify(output));
      process.exit(0);
    }
    case "mcp": {
      const { startMcpServer } = await import("./chunks/mcp-5663WPSG.mjs");
      await startMcpServer(VERSION);
      return -1;
    }
    default:
      throw new Error(`unknown command "${command}"

${HELP}`);
  }
}
function print(text) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}
`);
  return 0;
}
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`stackwatch: ${error.message}
`);
    process.exitCode = 1;
  }
);
