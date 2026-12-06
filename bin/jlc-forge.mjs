#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { detectClient, doctor, formatValidate } from '../src/cli/lceda-cli.mjs';
import { parseEprj3Project } from '../src/eprj3/parser.mjs';

function printHelp() {
  console.log(`jlc-forge — JLC-Forge (立创智板) CLI

Usage:
  jlc-forge <command> [options]

Commands:
  doctor                          Detect local lceda-pro client and check CLI/bridge status
  inspect <eprj3-path> [--json]   Parse .eprj3 project and summarize schematics, nets, and PCB geometry
  validate <eprj3-path> [options] Run official lceda-pro format validate on all .esch2/.epcb2 files
    --lenient                     Downgrade missing newer schema fields to warnings
    --json                        Print full JSON output
  --help                          Show this help message`);
}

function parseFlags(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] || '', rest: positionals.slice(1), flags };
}

function cmdDoctor(flags) {
  const client = detectClient();
  let docRes = null;
  let docError = null;
  if (client.found) {
    try {
      docRes = doctor({ bin: client.bin });
    } catch (err) {
      docError = err.message;
    }
  }
  const output = {
    ok: client.found && Boolean(docRes?.ok),
    client,
    doctor: docRes,
    error: docError,
  };
  if (flags.pretty) {
    console.log(`Client: ${client.found ? `${client.product} ${client.version} (${client.bin})` : 'NOT FOUND'}`);
    console.log(`Doctor: ${docRes?.ok ? `OK (connected=${docRes.value?.connected}, endpoint=${docRes.value?.endpoint})` : docError || 'FAILED'}`);
  } else {
    console.log(JSON.stringify(output, null, 2));
  }
  if (!client.found) process.exitCode = 1;
}

function cmdInspect(target, flags) {
  if (!target) {
    console.error('Error: missing <eprj3-path>');
    process.exitCode = 1;
    return;
  }
  const project = parseEprj3Project(target);
  if (flags.json) {
    console.log(JSON.stringify(project, null, 2));
    return;
  }
  console.log(`Project: ${project.name} (${project.projectPath})`);
  console.log(`Summary: ${JSON.stringify(project.summary)}`);
  for (const s of project.schematics) {
    console.log(`  Sheet [${s.title}]: ${s.components.length} components, ${s.powerFlags.length} powerFlags, ${s.wires.length} wires, ${s.nets.length} nets, ${s.unconnectedPins.length} unconnectedPins`);
  }
  for (const p of project.pcbs) {
    const size = p.boardOutline ? `${p.boardOutline.width}x${p.boardOutline.height} mil` : 'none';
    console.log(`  PCB   [${p.title}]: outline=${size}, ${p.components.length} components, ${p.nets.length} nets, ${p.tracks.length} tracks, ${p.vias.length} vias, ${p.pours.length} pours, ${p.regions.length} regions`);
  }
}

function cmdValidate(target, flags) {
  if (!target) {
    console.error('Error: missing <eprj3-path>');
    process.exitCode = 1;
    return;
  }
  const project = parseEprj3Project(target);
  const files = [
    ...project.schematics.map((s) => ({ kind: 'schematic', title: s.title, filePath: s.filePath })),
    ...project.pcbs.map((p) => ({ kind: 'pcb', title: p.title, filePath: p.filePath })),
  ].filter((f) => fs.existsSync(f.filePath));

  const lenient = Boolean(flags.lenient);
  const results = files.map((f) => {
    const res = formatValidate(f.filePath, { lenient });
    return {
      kind: f.kind,
      title: f.title,
      filePath: path.relative(project.projectPath, f.filePath),
      ok: res.ok,
      summary: res.summary,
      problems: res.problems,
      durationMs: res.durationMs,
    };
  });

  const allOk = results.every((r) => r.ok);
  const totalErrors = results.reduce((n, r) => n + (r.summary?.error || 0), 0);
  const totalWarnings = results.reduce((n, r) => n + (r.summary?.warning || 0), 0);

  if (flags.json) {
    console.log(JSON.stringify({ ok: allOk, project: project.name, totalErrors, totalWarnings, results }, null, 2));
  } else {
    console.log(`Validate [${project.name}] (lenient=${lenient}): ok=${allOk}, errors=${totalErrors}, warnings=${totalWarnings}`);
    for (const r of results) {
      console.log(`  - ${r.kind} ${r.filePath}: ok=${r.ok}, error=${r.summary.error}, warning=${r.summary.warning}, info=${r.summary.info} (${r.durationMs}ms)`);
    }
  }
  if (!allOk) process.exitCode = 1;
}

function main() {
  const { command, rest, flags } = parseFlags(process.argv.slice(2));
  if (!command || command === '--help' || flags.help) {
    printHelp();
    return;
  }
  if (command === 'doctor') {
    cmdDoctor(flags);
  } else if (command === 'inspect') {
    cmdInspect(rest[0], flags);
  } else if (command === 'validate') {
    cmdValidate(rest[0], flags);
  } else {
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exitCode = 1;
  }
}

main();
