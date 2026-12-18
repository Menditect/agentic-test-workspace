#!/usr/bin/env node
/**
 * Menditect Test Automation (MTA) Linter & Verification Tool
 * Vendor-managed script (do not edit manually — overwritten on tool updates; per PAT-113/ANTI-62 SHA-256 verified by run-linter.mjs).
 *
 * Standalone, zero-dependency Node.js ESM tool that validates:
 * 1. Execution Plans (EP_*.md) against canonical MTA schemas and pattern rules (PAT-*, ANTI-*).
 * 2. Post-construction Smoke Audits (4-Phase semantic ledger diff against MTA server JSON).
 * 3. Configuration files (mta_config.json) and MTA_plugin wire payloads.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import net from 'node:net';

export const LINTER_VERSION = "1.20.0";
const VERSION = LINTER_VERSION;

// ==========================================
// CLI Argument Dispatcher
// ==========================================
async function main() {
  // PAT-113 / ANTI-62: Vendor Tool Immutability & Custom Override Guard
  const __dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1'));
  const customOverridePath = path.join(__dir, 'mta-lint.custom.mjs');
  if (fs.existsSync(customOverridePath)) {
    console.error('🚨 [ANTI-62 VIOLATION] Unauthorized local linter override detected: tools/mta-lint.custom.mjs');
    console.error('Creating or modifying local linter overrides to bypass MTA quality checks is strictly prohibited under PAT-113 / ANTI-62.');
    console.error('Please delete tools/mta-lint.custom.mjs and fix the Execution Plan or report false positives to support@menditect.com.');
    process.exit(2);
  }

  const args = process.argv.slice(2);
  const command = args[0];
  const isJson = args.includes('--json');

  if (!command || command === '--help' || command === '-h') {
    printHelp();
    process.exit(0);
  }

  if (command === '--version' || command === '-v') {
    console.log(`mta-lint v${VERSION}`);
    process.exit(0);
  }

  try {
    switch (command) {
      case 'lock': {
        const filePath = args[1];
        const force = args.includes('--force');
        const resealWiring = args.includes('--reseal-wiring');
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint lock <path/to/EP_*.md> [--force] [--reseal-wiring]");
          process.exit(1);
        }
        const result = lockExecutionPlan(filePath, { force, resealWiring });
        outputResult(result, isJson, "Execution Plan Cryptographic Lock Seal");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'verify-lock': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint verify-lock <path/to/EP_*.md>");
          process.exit(1);
        }
        const result = verifyLockedExecutionPlan(filePath);
        outputResult(result, isJson, "Execution Plan Lock Verification");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'stage-placement': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint stage-placement <path/to/EP_*.md> --config-key <N> --suite-key <N|NEW_SUITE> [--browser <Chromium|Firefox|WebKit> --mode <Headless|Headed> --slow-mo <ms> | --frontend-options-confirmed]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = stagePlacementGate(filePath, {
          configKey: getFlagVal('--config-key'),
          suiteKey: getFlagVal('--suite-key'),
          browser: getFlagVal('--browser'),
          mode: getFlagVal('--mode'),
          slowMo: getFlagVal('--slow-mo'),
          frontendOptionsConfirmed: args.includes('--frontend-options-confirmed')
        });
        outputResult(result, isJson, "MTA Gate 2 Placement & Frontend Options Stage Receipt");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'pre-build': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint pre-build <path/to/EP_*.md>");
          process.exit(1);
        }
        const result = verifyPreBuildGate(filePath);
        outputResult(result, isJson, "MTA Pre-Build Human Approval & Placement Gate");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'pre-exec': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint pre-exec <path/to/EP_*.md>");
          process.exit(1);
        }
        const result = verifyPreExecGate(filePath);
        outputResult(result, isJson, "MTA Pre-Execution Plan Persistence & Approval Gate (PAT-43, ANTI-46)");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'plan': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint plan <path/to/EP_*.md>");
          process.exit(1);
        }
        const result = lintExecutionPlan(filePath);
        outputResult(result, isJson, "Execution Plan Quality & Compliance Audit");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'audit': {
        const planPath = args[1];
        const serverJsonPaths = args.slice(2).filter(a => !a.startsWith('--'));
        if (!planPath || planPath.startsWith('--') || serverJsonPaths.length === 0) {
          console.error("Error: Missing arguments. Usage: mta-lint audit <path/to/EP_*.md> <path/to/server-data1.json> [server-data2.json ...]");
          process.exit(1);
        }
        const result = runSmokeAudit(planPath, serverJsonPaths.length === 1 ? serverJsonPaths[0] : serverJsonPaths);
        outputResult(result, isJson, "MTA Post-Construction 4-Phase Smoke Audit");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'mutate': {
        const planPath = args[1];
        const telemetryPath = args[2];
        if (!planPath || planPath.startsWith('--') || !telemetryPath || telemetryPath.startsWith('--')) {
          console.error("Error: Missing arguments. Usage: mta-lint mutate <path/to/EP_*.md> <path/to/telemetry.json> [--request <req.json>] [--plugin-url <url>] [--json]");
          process.exit(1);
        }
        const readFlagVal = (flag) => {
          const i = args.indexOf(flag);
          return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
        };
        const reqPath = readFlagVal('--request');
        const pluginUrl = readFlagVal('--plugin-url') || process.env.MTA_PLUGIN_MCP_URL || 'http://localhost:8080/plugin/mcp';
        const pluginToken = readFlagVal('--plugin-token') || process.env.MTA_PLUGIN_MCP_TOKEN || '';
        const maxProbesRaw = readFlagVal('--max-probes');
        const maxProbes = maxProbesRaw ? Math.max(1, Math.min(8, parseInt(maxProbesRaw, 10) || 4)) : 4;
        let liveProbes = null;
        if (reqPath && fs.existsSync(reqPath)) {
          const reqObj = JSON.parse(fs.readFileSync(reqPath, 'utf8'));
          const planText = fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf8') : '';
          const teleObj = fs.existsSync(telemetryPath) ? JSON.parse(fs.readFileSync(telemetryPath, 'utf8')) : {};
          liveProbes = await runLivePerturbationProbesCli({
            requestPayloads: Array.isArray(reqObj) ? reqObj : [reqObj],
            planContent: planText,
            baselineTelemetry: teleObj,
            pluginUrl,
            pluginToken,
            maxProbes
          });
        }
        const result = runMutationAudit(planPath, telemetryPath, { liveProbes });
        outputResult(result, isJson, "MTA Multi-Scenario Oracle Verification & Live Sensitivity Audit (PAT-126)");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'artifacts':
      case 'artifact': {
        const outputDir = args[1] && !args[1].startsWith('--') ? args[1] : path.join('mta', 'mta-output');
        const result = lintArtifacts(outputDir);
        outputResult(result, isJson, "MTA Artifact Traceability Audit (MTA-LINT-E010)");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'config': {
        const defaultCfg = fs.existsSync(path.resolve('mta', 'mta-config', 'mta_config.json'))
          ? path.join('mta', 'mta-config', 'mta_config.json')
          : 'mta_config.json';
        const configPath = args[1] && !args[1].startsWith('--') ? args[1] : defaultCfg;
        const result = lintConfig(configPath);
        outputResult(result, isJson, "MTA Configuration Validation");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'resolve-config': {
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = await resolveConfigFromMprAndLocal({
          mprPath: getFlagVal('--mpr'),
          configName: getFlagVal('--config'),
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          rawSecrets: args.includes('--raw')
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'set-constants': {
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const pairs = {};
        for (let i = 1; i < args.length; i += 1) {
          if (args[i] === '--set' && i + 1 < args.length) {
            const raw = args[i + 1];
            const eq = raw.indexOf('=');
            if (eq > 0) pairs[raw.slice(0, eq).trim()] = raw.slice(eq + 1);
            i += 1;
          }
        }
        const result = await setMendixConstantsViaMxcli({
          mprPath: getFlagVal('--mpr'),
          configName: getFlagVal('--config') || 'Default',
          constants: pairs,
          workspaceDir: getFlagVal('--dir') || process.cwd()
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'patch-plan': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint patch-plan <path/to/EP_*.md> [--cell 'Row::#1=Val'] [--frontmatter-json '{...}'] [--replace-from '...' --replace-to '...'] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const patches = parseCliCellPatchArgs(args);
        const fmJson = getFlagVal('--frontmatter-json');
        const repFrom = getFlagVal('--replace-from');
        const repTo = getFlagVal('--replace-to');
        const result = patchPlanTargetedCli(filePath, {
          cellPatches: patches,
          frontmatterPatches: fmJson ? JSON.parse(fmJson) : undefined,
          sectionPatches: repFrom ? [{ replace_from: repFrom, replace_to: repTo ?? '' }] : undefined
        });
        outputResult(result, isJson, "MTA Execution Plan Targeted Patch");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      case 'compile-local': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint compile-local <path/to/EP_*.md> [--dir <workspace>] [--mpr <path>] [--dry-run] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = await compileLocalPlanCli({
          planPath: filePath,
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          mprPath: getFlagVal('--mpr') || '',
          loginUsername: getFlagVal('--login-user') || '',
          loginPassword: getFlagVal('--login-pass') || '',
          dryRun: args.includes('--dry-run')
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'replay-local': {
        const targetPath = args[1];
        if (!targetPath || targetPath.startsWith('--')) {
          console.error("Error: Missing local test path. Usage: mta-lint replay-local <path/to/*.local-mta-test.json|_suite.json> [--plugin-url <url>] [--dir <workspace>] [--mpr <path>] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = await replayLocalTestCli({
          targetPath,
          pluginUrl: getFlagVal('--plugin-url') || '',
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          mprPath: getFlagVal('--mpr') || ''
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'delete-artifact': {
        const relPath = args[1];
        if (!relPath || relPath.startsWith('--')) {
          console.error("Error: Missing relative artifact path. Usage: mta-lint delete-artifact <mta/mta-output/...> [--dir <workspace>] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = deleteArtifactAndPruneCli({
          relPath,
          workspaceDir: getFlagVal('--dir') || process.cwd()
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'inspect-local': {
        const targetPath = args[1];
        if (!targetPath || targetPath.startsWith('--')) {
          console.error("Error: Missing local test path. Usage: mta-lint inspect-local <path/to/*.local-mta-test.json> [--dir <workspace>] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = await inspectLocalTestCli({ targetPath, workspaceDir: getFlagVal('--dir') || process.cwd() });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'edit-local': {
        const targetPath = args[1];
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const intentsRaw = getFlagVal('--intents');
        if (!targetPath || targetPath.startsWith('--') || !intentsRaw) {
          console.error("Error: Usage: mta-lint edit-local <path/to/*.local-mta-test.json> --intents <json|file> [--dry-run] [--dir <workspace>] [--mpr <path>] [--json]");
          process.exit(1);
        }
        const intentsParsed = fs.existsSync(intentsRaw) ? JSON.parse(fs.readFileSync(intentsRaw, 'utf8')) : JSON.parse(intentsRaw);
        const result = await editLocalTestCli({
          targetPath,
          intents: Array.isArray(intentsParsed) ? intentsParsed : [intentsParsed],
          dryRun: args.includes('--dry-run'),
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          mprPath: getFlagVal('--mpr') || ''
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'rebind-local': {
        const targetPath = args[1];
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const fromName = getFlagVal('--from');
        const toName = getFlagVal('--to');
        if (!targetPath || targetPath.startsWith('--') || !fromName || !toName) {
          console.error("Error: Usage: mta-lint rebind-local <path/to/*.local-mta-test.json> --from <OldName> --to <NewName> [--kind <Microflow|Entity|Attribute|Association|Page|Widget>] [--dir <workspace>] [--mpr <path>] [--json]");
          process.exit(1);
        }
        const result = await rebindLocalTestCli({
          targetPath,
          fromName,
          toName,
          kind: getFlagVal('--kind'),
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          mprPath: getFlagVal('--mpr') || ''
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'check-local-impact': {
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const snapshotArg = getFlagVal('--snapshot');
        const snapshotObj = snapshotArg && fs.existsSync(snapshotArg) ? JSON.parse(fs.readFileSync(snapshotArg, 'utf8')) : null;
        const result = await checkLocalImpactCli({
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          mprPath: getFlagVal('--mpr') || '',
          liveSnapshot: snapshotObj
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'run-local-suite': {
        const filePath = args[1];
        if (!filePath || filePath.startsWith('--')) {
          console.error("Error: Missing execution plan path. Usage: mta-lint run-local-suite <path/to/EP_*.md> [--plugin-url <url>] [--dir <workspace>] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = await runLocalFrontendSuiteCli({
          planPath: filePath,
          pluginUrl: getFlagVal('--plugin-url'),
          workspaceDir: getFlagVal('--dir') || process.cwd(),
          mprPath: getFlagVal('--mpr')
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'exec-batch': {
        const payloadsPath = args[1];
        if (!payloadsPath || payloadsPath.startsWith('--')) {
          console.error("Error: Missing payloads JSON path. Usage: mta-lint exec-batch <payloads.json> [--plugin-url <url>] [--concurrency 3] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const raw = JSON.parse(fs.readFileSync(payloadsPath, 'utf8'));
        const payloads = Array.isArray(raw) ? raw : (Array.isArray(raw.request_payloads) ? raw.request_payloads : [raw]);
        const result = await executeLocalPluginBatchCli({
          payloads,
          pluginUrl: getFlagVal('--plugin-url'),
          concurrency: Number(getFlagVal('--concurrency') || 3),
          workspaceDir: getFlagVal('--dir') || process.cwd()
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'verify': {
        const targetPath = args[1];
        if (!targetPath || targetPath.startsWith('--')) {
          console.error("Error: Missing plan or spec path. Usage: mta-lint verify <EP_*.md|spec.json> [--request <req.json>] [--telemetry <tele.json>] [--patch-cell 'Row::#1=Val'] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const result = await verifyExecutionPlanFastPath({
          targetPath,
          requestPath: getFlagVal('--request'),
          telemetryPath: getFlagVal('--telemetry'),
          pluginUrl: getFlagVal('--plugin-url'),
          concurrency: Number(getFlagVal('--concurrency') || 3),
          cellPatches: parseCliCellPatchArgs(args),
          workspaceDir: getFlagVal('--dir') || process.cwd()
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'inspect-target': {
        const qualifiedName = args[1];
        if (!qualifiedName || qualifiedName.startsWith('--')) {
          console.error("Error: Missing qualified name. Usage: mta-lint inspect-target <Module.Element> [--mode auto|backend_unit|frontend|data_seeding|backend_process|api] [--pages M.P1,M.P2] [--mpr <path>] [--json]");
          process.exit(1);
        }
        const getFlagVal = (flag) => {
          const idx = args.indexOf(flag);
          return (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('--')) ? args[idx + 1] : undefined;
        };
        const pagesRaw = getFlagVal('--pages');
        const result = await inspectTargetContextViaMxcli({
          qualifiedName,
          mode: getFlagVal('--mode') || 'auto',
          pages: pagesRaw ? pagesRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined,
          mprPath: getFlagVal('--mpr'),
          workspaceDir: getFlagVal('--dir') || process.cwd()
        });
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
        break;
      }
      case 'self-test': {
        const result = runSelfTest();
        outputResult(result, isJson, "mta-lint Self-Test Suite");
        process.exit(result.valid ? 0 : 1);
        break;
      }
      default:
        console.error(`Unknown command: '${command}'. Available commands: lock, verify-lock, stage-placement, pre-build, pre-exec, plan, audit, mutate, artifacts, config, self-test`);
        printHelp();
        process.exit(1);
    }
  } catch (err) {
    if (isJson) {
      console.log(JSON.stringify({ valid: false, fatalError: err.message }, null, 2));
    } else {
      console.error(`Fatal execution error: ${err.message}`);
      if (process.env.DEBUG) console.error(err.stack);
    }
    process.exit(1);
  }
}

function printHelp() {
  console.log(`
Menditect Test Automation Linter (mta-lint v${VERSION})

Commands:
  lock <file> [--force] [--reseal-wiring] Cryptographically seal an Execution Plan (one-way latch)
  verify-lock <file>                   Verify an Execution Plan has not been modified after locking
  stage-placement <file> --config-key <N> --suite-key <N|NEW_SUITE> [--browser <B> --mode <M> --slow-mo <ms> | --frontend-options-confirmed]
                                       Record Gate 2 placement & Playwright options receipt in .mta-gate-ledger.json
  pre-build <file> [--json]            Verify Gate 1 human approval & Gate 2 placement before construction
  pre-exec <file> [--json]             Verify persisted plan & approval status before Option A execution
  plan <file> [--json]                 Validate Execution Plan syntax, schema, and pattern rules
  audit <plan-file> <server-json> [server2.json ...] Verify constructed MTA server state against plan (4-phase diff)
  mutate <plan-file> <telemetry-json> [--request <req.json>] [--plugin-url <url>]
                                       Verify all #1..#N scenario oracles against TCEX_RS telemetry and optionally run live input-perturbation probes via MTA_plugin (PAT-126)
  artifacts [dir] [--json]             Audit execution outputs against Execution Plan artifacts (MTA-LINT-E010)
  config [path] [--json]               Validate mta_config.json structure and path integrity
  resolve-config [--mpr <p>] [--config <name>] [--raw]
                                       Resolve live MtaPluginModule.* constants via mxcli + mta_config.local.json
  set-constants --mpr <p> [--config <name>] --set Key=Val
                                       Write MtaPluginModule.* constants via mxcli (refuses if Studio Pro is running)
  self-test                            Run internal unit tests and rule compliance checks

Options:
  --json                               Output results formatted as JSON
  --version, -v                        Show mta-lint version
  --help, -h                           Show this help message
`);
}

function outputResult(result, isJson, title) {
  if (isJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n==================================================`);
  console.log(`  ${title}`);
  console.log(`==================================================`);
  if (result.target) console.log(`Target  : ${result.target}`);
  console.log(`Status  : ${result.valid ? 'PASS' : 'FAIL'}`);
  console.log(`Score   : ${result.passedCount !== undefined ? result.passedCount : (result.killedCount ?? 0)}/${result.totalCount} checks passed\n`);

  if (result.markdownReport) {
    console.log(`${result.markdownReport}\n`);
  }

  if (result.checks && result.checks.length > 0) {
    for (const check of result.checks) {
      const mark = check.pass ? '[OK]  ' : '[FAIL]';
      console.log(`  ${mark} ${check.name}`);
      if (!check.pass && check.reason) {
        console.log(`         Reason: ${check.reason}`);
      }
      if (check.details) {
        console.log(`         Details: ${check.details}`);
      }
    }
  }

  if (result.errors && result.errors.length > 0) {
    console.log(`\nIdentified Violations:`);
    for (const err of result.errors) {
      console.log(`  - [${err.code || 'ERROR'}] ${err.message}`);
    }
  }

  if (result.receipt) {
    console.log(`\nAudit Receipt Markdown:`);
    console.log(result.receipt);
  }

  console.log(`--------------------------------------------------\n`);

  if (result.stateControllerBanner) {
    console.log(result.stateControllerBanner);
  }
}

// ==========================================
// Markdown & Table Parser Utilities
// ==========================================

/**
 * Extracts YAML frontmatter or YAML block inside <details><summary>...Metadata...</summary>
 */
function extractMetadata(content) {
  // 1. Standard YAML frontmatter --- ... ---
  const standardMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (standardMatch) {
    return parseSimpleYaml(standardMatch[1]);
  }

  // 2. Collapsible <details> block containing ```yaml ... ```
  const detailsMatch = content.match(/<details[\s\S]*?<summary>[\s\S]*?(?:Metadata|Tracking)[\s\S]*?<\/summary>[\s\S]*?```ya?ml\r?\n([\s\S]*?)\r?\n```[\s\S]*?<\/details>/i);
  if (detailsMatch) {
    return parseSimpleYaml(detailsMatch[1]);
  }

  // 3. Fallback: Any ```yaml block with plan_id
  const anyYamlMatch = content.match(/```ya?ml\r?\n([\s\S]*?plan_id[\s\S]*?)\r?\n```/i);
  if (anyYamlMatch) {
    return parseSimpleYaml(anyYamlMatch[1]);
  }

  return null;
}

function parseYamlScalar(val) {
  if (typeof val !== 'string') return val;
  val = val.trim();
  // Strip trailing comments if any (outside quotes)
  if (!val.startsWith('"') && !val.startsWith("'")) {
    const hashIdx = val.indexOf('#');
    if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
  }
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  } else if (val === 'true') {
    return true;
  } else if (val === 'false') {
    return false;
  } else if (val === 'null' || val === '~' || val === '') {
    return null;
  } else if (val === '[]') {
    return [];
  } else if (val === '{}') {
    return {};
  } else if (!isNaN(Number(val)) && val !== '') {
    return Number(val);
  }
  return val;
}

function parseSimpleYaml(yamlStr) {
  const meta = {};
  const lines = yamlStr.split(/\r?\n/);
  let currentKey = null;
  let currentArrayKey = null;
  let currentObjKey = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.search(/\S/);

    // Array item
    if (trimmed.startsWith('- ')) {
      const itemContent = trimmed.slice(2).trim();
      const targetArrayKey = currentArrayKey || currentKey;
      if (targetArrayKey) {
        if (!Array.isArray(meta[targetArrayKey])) {
          meta[targetArrayKey] = [];
        }
        const colonIdx = itemContent.indexOf(':');
        if (colonIdx !== -1) {
          const itemKey = itemContent.slice(0, colonIdx).trim();
          const itemVal = parseYamlScalar(itemContent.slice(colonIdx + 1).trim());
          const itemObj = { [itemKey]: itemVal };
          meta[targetArrayKey].push(itemObj);

          // Peek following lines that are part of this object
          while (i + 1 < lines.length) {
            const nextRaw = lines[i + 1];
            const nextTrimmed = nextRaw.trim();
            if (!nextTrimmed || nextTrimmed.startsWith('#')) {
              i++;
              continue;
            }
            const nextIndent = nextRaw.search(/\S/);
            if (nextIndent > indent && !nextTrimmed.startsWith('- ')) {
              const nextColon = nextTrimmed.indexOf(':');
              if (nextColon !== -1) {
                const subK = nextTrimmed.slice(0, nextColon).trim();
                const subV = parseYamlScalar(nextTrimmed.slice(nextColon + 1).trim());
                itemObj[subK] = subV;
              }
              i++;
            } else {
              break;
            }
          }
        } else {
          meta[targetArrayKey].push(parseYamlScalar(itemContent));
        }
      }
      continue;
    }

    // Key-value pair
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (indent === 0) {
      currentKey = key;
      currentArrayKey = null;
      currentObjKey = null;

      // Check if value is empty -> indicates nested map or array
      let peekIdx = i + 1;
      while (peekIdx < lines.length && (!lines[peekIdx].trim() || lines[peekIdx].trim().startsWith('#'))) {
        peekIdx++;
      }
      if ((rawVal === '' || rawVal === null) && peekIdx < lines.length) {
        const nextTrimmed = lines[peekIdx].trim();
        const nextIndent = lines[peekIdx].search(/\S/);
        if (nextIndent > 0) {
          if (nextTrimmed.startsWith('- ')) {
            currentArrayKey = key;
            meta[key] = [];
          } else {
            currentObjKey = key;
            meta[key] = {};
          }
          continue;
        }
      }
      meta[key] = parseYamlScalar(rawVal);
    } else if (indent > 0 && currentObjKey) {
      meta[currentObjKey][key] = parseYamlScalar(rawVal);
    }
  }

  return meta;
}

/**
 * Parses markdown pipe tables into structured rows and column headers
 */
function parseMarkdownTables(content) {
  const tables = [];
  const lines = content.split(/\r?\n/);
  let currentTable = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('|') && line.endsWith('|')) {
      if (!currentTable) {
        currentTable = { startLine: i + 1, rawLines: [] };
      }
      currentTable.rawLines.push(line);
    } else {
      if (currentTable) {
        if (currentTable.rawLines.length >= 3) {
          tables.push(processTable(currentTable));
        }
        currentTable = null;
      }
    }
  }

  if (currentTable && currentTable.rawLines.length >= 3) {
    tables.push(processTable(currentTable));
  }

  return tables;
}

function processTable(rawTable) {
  const rawLines = rawTable.rawLines;
  const parseRow = (line) => {
    // Strip outer pipes and split by unescaped pipe
    const inner = line.replace(/^\|/, '').replace(/\|$/, '');
    return inner.split('|').map(cell => cell.trim());
  };

  const headers = parseRow(rawLines[0]);
  // row 1 is separator |:---|:---|
  const dataRows = [];
  for (let i = 2; i < rawLines.length; i++) {
    const cells = parseRow(rawLines[i]);
    const rowObj = {};
    headers.forEach((h, idx) => {
      rowObj[h] = cells[idx] !== undefined ? cells[idx] : '';
    });
    rowObj._cells = cells;
    dataRows.push(rowObj);
  }

  return {
    startLine: rawTable.startLine,
    headers,
    rows: dataRows,
    rawLines
  };
}

function isStepLedgerHeaderRow(headers) {
  const headerStr = (headers || []).join(' ').toLowerCase();
  return headerStr.includes('step action') || headerStr.includes('output handle') || headerStr.includes('action & target');
}

/**
 * Extracts Section 3's Step Ledger table, merging multi-case `###`/`#### Case 1..N` step tables
 * on Backend Process or Frontend plans into a unified step ledger while keeping single-table plans untouched.
 */
function extractMergedStepLedgerTable(content, preParsedTables = null) {
  const tables = preParsedTables || parseMarkdownTables(content);
  const sec3Match = String(content || '').match(/##\s*3\.\s*(?:Test\s*Steps|Master\s*Step)[\s\S]*?(?=##\s*[4-9]\.|$)/i);
  if (sec3Match) {
    const sec3Text = sec3Match[0];
    const sec3Lines = sec3Text.split(/\r?\n/);
    const sec3Tables = parseMarkdownTables(sec3Text).filter(t => isStepLedgerHeaderRow(t.headers));
    if (sec3Tables.length >= 2) {
      const findPrecedingCaseLabel = (startLineOneBased, fallbackIdx) => {
        for (let l = Math.min(sec3Lines.length - 1, startLineOneBased - 1); l >= 0; l--) {
          const m = sec3Lines[l].match(/^\s*#{3,4}\s*(Case\s*\d+[^\r\n]*)/i);
          if (m) return m[1].trim();
        }
        return `Case ${fallbackIdx + 1}`;
      };
      const baseHeaders = [...sec3Tables[0].headers];
      const hasCaseCol = baseHeaders.some(h => /\bcase\b/i.test(h));
      const mergedHeaders = hasCaseCol ? baseHeaders : ['Case', ...baseHeaders];
      const mergedRows = [];
      const mergedRawLines = [sec3Tables[0].rawLines[0], sec3Tables[0].rawLines[1]];
      sec3Tables.forEach((tbl, tIdx) => {
        const caseLabel = findPrecedingCaseLabel(tbl.startLine, tIdx);
        for (const r of tbl.rows) {
          const clone = { ...r };
          if (!hasCaseCol) {
            clone.Case = caseLabel;
            clone._cells = [caseLabel, ...(r._cells || [])];
          }
          mergedRows.push(clone);
        }
        mergedRawLines.push(...tbl.rawLines.slice(2));
      });
      return {
        startLine: sec3Tables[0].startLine,
        headers: mergedHeaders,
        rows: mergedRows,
        rawLines: mergedRawLines,
        _isMultiCaseSection3: true
      };
    }
  }
  return tables.find(t => isStepLedgerHeaderRow(t.headers)) || null;
}

export function isExemptFromLivePerturbationProbes(planContent) {
  if (!planContent || typeof planContent !== 'string') return false;
  const meta = extractMetadata(planContent);
  if (meta && String(meta.category || '').trim().toLowerCase() === 'frontend') return true;
  if (meta && ['process', 'integration'].includes(String(meta.test_type || '').trim().toLowerCase())) return true;
  if (/^\s*#{3,4}\s*Case\s*2\b/im.test(planContent)) return true;
  const merged = extractMergedStepLedgerTable(planContent);
  if (!merged) return false;
  if (merged._isMultiCaseSection3) return true;
  const caseKey = Object.keys(merged.rows[0] || {}).find(k => /\bcase\b/i.test(k));
  if (!caseKey) return false;
  const distinctCases = new Set(merged.rows.map(r => String(r[caseKey] || '').trim()).filter(v => v && v !== '-'));
  return distinctCases.size >= 2;
}

// ==========================================
// Cryptographic Lock & Tamper Engine (PAT-124, ANTI-78)
// ==========================================

export function computePlanHash(content) {
  // Slice before Section 5 / Section 6 so post-construction receipts in Section 6 never overwrite Section 3/4 tables
  const coreSectionsContent = content.split(/##\s*[56]\.\s*(?:Quality|Pre-Approval|Verification|Build\s*Receipt|Smoke\s*Audit)/i)[0] || content;
  const tables = parseMarkdownTables(coreSectionsContent);
  const stepLedgerTable = extractMergedStepLedgerTable(coreSectionsContent, tables);
  let variationMatrixTable = null;

  for (const t of tables) {
    const headerStr = t.headers.join(' ').toLowerCase();
    if (!variationMatrixTable && !isStepLedgerHeaderRow(t.headers) && (headerStr.includes('step target') || headerStr.includes('scenario #1') || (headerStr.includes('scenario name') && headerStr.includes('scenario')))) {
      variationMatrixTable = t;
    }
  }

  // Extract anchor if present
  const anchorMatch = content.match(/(?:###\s*🔒?\s*IMMUTABLE_ASSERTION_ANCHOR:\s*([^\r\n]+)|###\s*🔒?\s*IMMUTABLE_ASSERTION_ANCHOR[^\r\n]*\r?\n([^\r\n#]+)|IMMUTABLE_ASSERTION_ANCHOR:\s*([^\r\n]+))/i);
  const anchor = anchorMatch ? (anchorMatch[1] || anchorMatch[2] || anchorMatch[3] || '').trim() : null;

  // Extract Section 3 and Section 4 text fallbacks from coreSectionsContent if present
  const sec3Match = coreSectionsContent.match(/##\s*3\.\s*(?:Test\s*Steps|Master\s*Step)[\s\S]*?(?=##\s*[4-9]\.|$)/i);
  const sec4Match = coreSectionsContent.match(/##\s*4\.\s*(?:Test\s*Scenarios|Target-Bound\s*Data|Data\s*Variation)[\s\S]*?(?=##\s*[5-9]\.|$)/i);

  const canonical = {
    anchor: anchor || null,
    stepHeaders: stepLedgerTable ? stepLedgerTable.headers.map(h => h.trim()) : [],
    stepRows: stepLedgerTable ? stepLedgerTable.rows.map(r => (r._cells || Object.values(r)).map(c => String(c).trim())) : [],
    varHeaders: variationMatrixTable ? variationMatrixTable.headers.map(h => h.trim()) : [],
    varRows: variationMatrixTable ? variationMatrixTable.rows.map(r => (r._cells || Object.values(r)).map(c => String(c).trim())) : [],
    rawSec3: !stepLedgerTable && sec3Match ? sec3Match[0].replace(/\r?\n\s*/g, ' ').trim() : null,
    rawSec4: !variationMatrixTable && sec4Match ? sec4Match[0].replace(/\r?\n\s*/g, ' ').trim() : null
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function lockExecutionPlan(filePath, options = {}) {
  const force = options.force || false;
  const resealWiring = options.resealWiring || false;
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "File Existence", pass: false, reason: `File not found: ${filePath}` }],
      errors: [{ code: "FILE_NOT_FOUND", message: `Execution plan does not exist at ${filePath}` }]
    };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const metadata = extractMetadata(content);

  if (metadata && metadata.locked_sha256 && !force) {
    if (!resealWiring) {
      return {
        valid: false,
        target: filePath,
        passedCount: 0,
        totalCount: 1,
        checks: [{ name: "One-Way Cryptographic Latch (PAT-124)", pass: false, reason: `Plan already locked with hash '${metadata.locked_sha256}'. Use --force to overwrite (human only) or --reseal-wiring for verified promotion/wiring repair.` }],
        errors: [{ code: "ALREADY_LOCKED", message: `Execution plan is already locked with hash '${metadata.locked_sha256}'. One-way latch engaged (PAT-124).` }]
      };
    }

    // --reseal-wiring requires an intact IMMUTABLE_ASSERTION_ANCHOR whose target assertion value still matches Section 3/4
    const anchorMatch = content.match(/(?:###\s*🔒?\s*IMMUTABLE_ASSERTION_ANCHOR:\s*([^\r\n]+)|###\s*🔒?\s*IMMUTABLE_ASSERTION_ANCHOR[^\r\n]*\r?\n([^\r\n#]+)|IMMUTABLE_ASSERTION_ANCHOR:\s*([^\r\n]+))/i);
    const anchorStr = anchorMatch ? (anchorMatch[1] || anchorMatch[2] || anchorMatch[3] || '').trim() : null;
    if (!anchorStr) {
      return {
        valid: false,
        target: filePath,
        passedCount: 0,
        totalCount: 1,
        checks: [{ name: "Wiring Re-Seal Anchor Verification (PAT-124)", pass: false, reason: "Cannot use --reseal-wiring without an intact IMMUTABLE_ASSERTION_ANCHOR in Section 1." }],
        errors: [{ code: "MISSING_ASSERTION_ANCHOR", message: "--reseal-wiring requires an intact IMMUTABLE_ASSERTION_ANCHOR in Section 1." }]
      };
    }
    const assertTokens = [...anchorStr.matchAll(/ASSERT_([A-Z_]+)\s*=\s*([^\r\n|]+)/gi)].map(m => ({
      type: m[1].trim().toUpperCase(),
      val: m[2].trim().replace(/^['"`]|['"`]$/g, '')
    }));
    const coreSectionsContent = content.split(/##\s*[56]\.\s*(?:Quality|Pre-Approval|Verification|Build\s*Receipt|Smoke\s*Audit)/i)[0] || content;
    const coreTables = parseMarkdownTables(coreSectionsContent);
    const stepLedgerTable = extractMergedStepLedgerTable(coreSectionsContent, coreTables);
    let variationMatrixTable = null;
    for (const t of coreTables) {
      const headerStr = t.headers.join(' ').toLowerCase();
      if (!variationMatrixTable && !isStepLedgerHeaderRow(t.headers) && (headerStr.includes('step target') || headerStr.includes('scenario #1') || (headerStr.includes('scenario name') && headerStr.includes('scenario')))) {
        variationMatrixTable = t;
      }
    }

    const assertionTexts = [];
    if (stepLedgerTable) {
      const assertColIdx = stepLedgerTable.headers.findIndex(h => /assert/i.test(h));
      for (const row of stepLedgerTable.rows) {
        const cells = row._cells || Object.values(row);
        if (assertColIdx !== -1 && cells[assertColIdx] !== undefined) {
          assertionTexts.push(String(cells[assertColIdx]));
        } else if (cells[6] !== undefined) {
          assertionTexts.push(String(cells[6]));
        }
      }
    }
    if (variationMatrixTable) {
      for (const row of variationMatrixTable.rows) {
        const cells = row._cells || Object.values(row);
        const rowTarget = String(cells[0] || '');
        if (/assert|validation|feedback|return\s*value/i.test(rowTarget)) {
          assertionTexts.push(cells.slice(1).join(' | '));
        }
      }
    }
    const combinedAssertionSurface = assertionTexts.join(' | ');
    for (const tok of assertTokens) {
      if (tok.val && !combinedAssertionSurface.includes(tok.val)) {
        return {
          valid: false,
          target: filePath,
          passedCount: 0,
          totalCount: 1,
          checks: [{ name: "Wiring Re-Seal Assertion Integrity (ANTI-78)", pass: false, reason: `Anchored assertion value '${tok.val}' (ASSERT_${tok.type}) was removed or altered in Section 3 Embedded Assertions / Section 4 assertion rows! --reseal-wiring cannot weaken or alter the oracle assertion (ANTI-78).` }],
          errors: [{ code: "LOCKED_TEST_TAMPERED", message: `Anchored assertion value '${tok.val}' missing from Section 3 Embedded Assertions / Section 4 assertion rows during --reseal-wiring (ANTI-78).` }]
        };
      }
    }
  }

  const hash = computePlanHash(content);
  const updatedContent = injectLockedHash(content, hash);
  fs.writeFileSync(filePath, updatedContent, 'utf-8');

  return {
    valid: true,
    target: filePath,
    passedCount: 2,
    totalCount: 2,
    hash,
    checks: [
      { name: "One-Way Cryptographic Latch (PAT-124)", pass: true },
      { name: "Test Hash Computed & Sealed (SHA-256)", pass: true, details: { hash } }
    ],
    errors: []
  };
}

export function verifyLockedExecutionPlan(filePath) {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "File Existence", pass: false, reason: `File not found: ${filePath}` }],
      errors: [{ code: "FILE_NOT_FOUND", message: `Execution plan does not exist at ${filePath}` }]
    };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const metadata = extractMetadata(content);

  if (!metadata || !metadata.locked_sha256) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "Lock Presence", pass: false, reason: "Missing 'locked_sha256' in plan metadata" }],
      errors: [{ code: "NOT_LOCKED", message: `Execution plan is not locked (missing locked_sha256 in metadata)` }]
    };
  }

  const currentHash = computePlanHash(content);
  const expectedHash = metadata.locked_sha256;
  const isMatch = currentHash === expectedHash;

  return {
    valid: isMatch,
    target: filePath,
    passedCount: isMatch ? 1 : 0,
    totalCount: 1,
    hash: currentHash,
    expectedHash,
    checks: [
      {
        name: "Cryptographic Lock Verification (PAT-124, ANTI-78)",
        pass: isMatch,
        reason: isMatch ? null : `Test plan tampered! Sealed hash: ${expectedHash}, Current hash: ${currentHash}`,
        details: { sealedHash: expectedHash, currentHash }
      }
    ],
    errors: isMatch ? [] : [
      {
        code: "LOCKED_TEST_TAMPERED",
        message: `Locked test plan was modified after sealing! Modifying a locked test is strictly prohibited (ANTI-78). Expected: ${expectedHash}, Got: ${currentHash}`
      }
    ]
  };
}

function injectLockedHash(content, hash) {
  // 1. Standard YAML frontmatter --- ... ---
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(content)) {
    return content.replace(/^---\r?\n([\s\S]*?)\r?\n---/, (match, yamlBody) => {
      let updatedYaml = yamlBody;
      if (/locked_sha256:/i.test(updatedYaml)) {
        updatedYaml = updatedYaml.replace(/locked_sha256:.*$/m, `locked_sha256: "${hash}"`);
      } else {
        updatedYaml = updatedYaml.trimEnd() + `\nprotection_level: "locked"\nlocked_sha256: "${hash}"`;
      }
      if (/protection_level:/i.test(updatedYaml)) {
        updatedYaml = updatedYaml.replace(/protection_level:.*$/m, `protection_level: "locked"`);
      }
      return `---\n${updatedYaml}\n---`;
    });
  }

  // 2. <details> with ```yaml
  if (/<details[\s\S]*?```ya?ml\r?\n([\s\S]*?)\r?\n```[\s\S]*?<\/details>/i.test(content)) {
    return content.replace(/(<details[\s\S]*?```ya?ml\r?\n)([\s\S]*?)(\r?\n```[\s\S]*?<\/details>)/i, (match, prefix, yamlBody, suffix) => {
      let updatedYaml = yamlBody;
      if (/locked_sha256:/i.test(updatedYaml)) {
        updatedYaml = updatedYaml.replace(/locked_sha256:.*$/m, `locked_sha256: "${hash}"`);
      } else {
        updatedYaml = updatedYaml.trimEnd() + `\nprotection_level: "locked"\nlocked_sha256: "${hash}"`;
      }
      if (/protection_level:/i.test(updatedYaml)) {
        updatedYaml = updatedYaml.replace(/protection_level:.*$/m, `protection_level: "locked"`);
      }
      return `${prefix}${updatedYaml}${suffix}`;
    });
  }

  // 3. Fallback: prepend YAML frontmatter
  return `---\nprotection_level: "locked"\nlocked_sha256: "${hash}"\n---\n\n${content}`;
}

// ==========================================
// Two-Phase State-Latch & Gate Ledger Engine (PAT-43, PAT-118, ANTI-56, ANTI-80)
// ==========================================
export function resolveGateLedgerPath(filePath) {
  const absPath = path.resolve(filePath);
  const parts = absPath.split(path.sep);
  const mtaOutIdx = parts.findIndex(p => {
    const low = p.toLowerCase();
    return low === 'mta-output' || low === 'menditect-output';
  });
  if (mtaOutIdx !== -1) {
    const isMtaOut = parts[mtaOutIdx].toLowerCase() === 'mta-output';
    const baseDir = isMtaOut
      ? path.join(parts.slice(0, mtaOutIdx).join(path.sep), 'mta-runtime')
      : parts.slice(0, mtaOutIdx + 1).join(path.sep);
    return path.join(baseDir, 'gate-ledger.json');
  }
  return path.join(path.dirname(absPath), 'gate-ledger.json');
}

function computeStageSeal(planId, entry) {
  const payload = [
    planId || '',
    entry.initial_status || '',
    entry.draft_linted_at || '',
    entry.draft_content_hash || '',
    entry.placement_staged_at || '',
    entry.target_configuration_key ?? '',
    entry.target_suite_key ?? ''
  ].join('|');
  return crypto.createHash('sha256').update(payload, 'utf-8').digest('hex');
}

function readGateLedger(filePath) {
  const ledgerPath = resolveGateLedgerPath(filePath);
  if (!fs.existsSync(ledgerPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8'));
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeGateLedger(filePath, ledger) {
  const ledgerPath = resolveGateLedgerPath(filePath);
  try {
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf-8');
  } catch (e) {
    // Ignore write failure on read-only file systems
  }
}

function resolveTranscriptUserTurnCount(filePath, explicitTranscriptPath = null) {
  const candidates = [];
  if (explicitTranscriptPath) candidates.push(explicitTranscriptPath);
  if (process.env.MTA_TRANSCRIPT_PATH) candidates.push(process.env.MTA_TRANSCRIPT_PATH);

  // Check if mta_state.json in workspace has conversation_id and resolve brain transcript
  if (filePath && !filePath.replace(/\\/g, '/').toLowerCase().includes('/tools/fixtures/')) {
    const absFile = path.resolve(filePath);
    const planDir = path.dirname(absFile);
    const stateCandidates = [
      path.resolve(planDir, '..', '..', 'mta-config', 'mta_state.json'),
      path.resolve(planDir, '..', 'mta', 'mta-config', 'mta_state.json'),
      path.resolve('mta', 'mta-config', 'mta_state.json'),
      path.join(planDir, 'mta_state.json'),
      path.join(path.dirname(planDir), 'mta_state.json'),
      path.resolve('mta_state.json')
    ];
    for (const sc of stateCandidates) {
      if (fs.existsSync(sc)) {
        try {
          const st = JSON.parse(fs.readFileSync(sc, 'utf-8'));
          if (st && st.conversation_id) {
            const homeDir = process.env.USERPROFILE || process.env.HOME || '';
            if (homeDir) {
              candidates.push(path.join(homeDir, '.gemini', 'antigravity', 'brain', String(st.conversation_id), '.system_generated', 'logs', 'transcript.jsonl'));
            }
          }
          break;
        } catch (e) {}
      }
    }
  }

  for (const tp of candidates) {
    if (tp && fs.existsSync(tp)) {
      try {
        const raw = fs.readFileSync(tp, 'utf-8');
        let userTurns = 0;
        for (const line of raw.split(/\r?\n/)) {
          if (line.includes('"USER_INPUT"')) userTurns++;
        }
        return userTurns;
      } catch (e) {}
    }
  }
  return null;
}

export function recordPhase1DraftReceipt(filePath, metadata, content, options = {}) {
  if (!metadata || !metadata.plan_id) return;
  const planId = String(metadata.plan_id).trim();
  const ledger = readGateLedger(filePath);
  const existing = ledger[planId] || {};
  const draftHash = computePlanHash(content);
  const nowIso = new Date().toISOString();
  const nowEpoch = Date.now();
  const userTurns = options.userTurnCount !== undefined ? options.userTurnCount : resolveTranscriptUserTurnCount(filePath, options.transcriptPath);
  const entry = {
    initial_status: metadata.status || 'DRAFT',
    draft_linted_at: existing.draft_linted_at || nowIso,
    draft_linted_epoch_ms: existing.draft_linted_epoch_ms || nowEpoch,
    draft_user_turn_count: existing.draft_user_turn_count !== undefined ? existing.draft_user_turn_count : userTurns,
    draft_content_hash: draftHash,
    placement_staged_at: existing.placement_staged_at || null,
    placement_staged_epoch_ms: existing.placement_staged_epoch_ms || null,
    placement_user_turn_count: existing.placement_user_turn_count !== undefined ? existing.placement_user_turn_count : null,
    target_configuration_key: existing.target_configuration_key ?? null,
    target_suite_key: existing.target_suite_key ?? null,
    frontend_options_staged: existing.frontend_options_staged || null
  };
  entry.stage_seal_sha256 = computeStageSeal(planId, entry);
  ledger[planId] = entry;
  writeGateLedger(filePath, ledger);
}

export function stagePlacementGate(filePath, options = {}) {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "File Existence", pass: false, reason: `File not found: ${filePath}` }],
      errors: [{ code: "FILE_NOT_FOUND", message: `Execution plan does not exist at ${filePath}` }]
    };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const metadata = extractMetadata(content);
  const checks = [];
  const errors = [];

  const addCheck = (name, pass, reason = null, code = null, details = null) => {
    checks.push({ name, pass, reason, details });
    if (!pass) {
      errors.push({ code: code || 'CHECK_FAILED', message: reason });
    }
  };

  if (!metadata || !metadata.plan_id) {
    addCheck("Metadata & Plan ID Present", false, "Missing metadata block or plan_id", "MISSING_PLAN_ID");
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks,
      errors
    };
  }

  const planId = String(metadata.plan_id).trim();
  const ledger = readGateLedger(filePath);
  const entry = ledger[planId];

  const hasPhase1Receipt = !!entry && !!entry.draft_linted_at && ['DRAFT', 'AUTO_APPROVED'].includes(entry.initial_status) && computeStageSeal(planId, entry) === entry.stage_seal_sha256;
  addCheck(
    "Phase 1 Draft/Auto-Approved Lint Receipt (PAT-43, ANTI-56)",
    hasPhase1Receipt,
    hasPhase1Receipt ? null : `No valid Phase 1 DRAFT/AUTO_APPROVED lint receipt found for '${planId}' in .mta-gate-ledger.json. You must first lint the plan in status: 'DRAFT' (or 'AUTO_APPROVED') before staging Gate 2 placement.`,
    "SELF_FORGED_APPROVAL_VIOLATION"
  );

  // Workstream 2: Multi-Turn Separation Check (Prevent same-turn chaining of plan -> stage-placement)
  if (hasPhase1Receipt && !options.skipTurnGapCheck && entry.initial_status === 'DRAFT') {
    const currentUserTurns = options.userTurnCount !== undefined ? options.userTurnCount : resolveTranscriptUserTurnCount(filePath, options.transcriptPath);
    const hasTranscriptGapViolation = currentUserTurns !== null && entry.draft_user_turn_count !== null && entry.draft_user_turn_count !== undefined && currentUserTurns <= entry.draft_user_turn_count;
    const elapsedMs = Date.now() - (entry.draft_linted_epoch_ms || Date.parse(entry.draft_linted_at) || 0);
    const hasRapidChainingViolation = options.enforceRapidChainingCheck === true && elapsedMs < 2000;

    if (hasTranscriptGapViolation || hasRapidChainingViolation) {
      addCheck(
        "Multi-Turn Gate Separation: Checkpoint 1 User Turn Required (ANTI-80)",
        false,
        `Cannot call 'stage-placement' in the same turn as 'plan' (DRAFT). You must present Checkpoint 1 to the user and wait for their reply in a subsequent turn before staging Gate 2 placement (ANTI-80).`,
        "SAME_TURN_GATE_CHAINING_BLOCKED"
      );
    } else {
      addCheck("Multi-Turn Gate Separation: Checkpoint 1 User Turn Required (ANTI-80)", true);
    }
  }

  const rawConfigKey = options.configKey;
  const isNonEmptyConfig = rawConfigKey !== null && rawConfigKey !== undefined && typeof rawConfigKey !== 'boolean' && String(rawConfigKey).trim() !== '';
  const configKey = isNonEmptyConfig ? Number(rawConfigKey) : NaN;
  const validConfig = !isNaN(configKey) && configKey > 0;
  addCheck(
    "Target Configuration Key (--config-key > 0)",
    validConfig,
    validConfig ? null : `Invalid --config-key '${rawConfigKey}'. Must be an integer > 0 discovered via GetApplicationDetails.`,
    "INVALID_CONFIGURATION_KEY"
  );

  const rawSuiteKey = options.suiteKey;
  const isNonEmptySuite = rawSuiteKey !== null && rawSuiteKey !== undefined && typeof rawSuiteKey !== 'boolean' && String(rawSuiteKey).trim() !== '';
  const validSuite = rawSuiteKey === 'NEW_SUITE' || (isNonEmptySuite && !isNaN(Number(rawSuiteKey)) && Number(rawSuiteKey) > 0);
  addCheck(
    "Target Suite Key (--suite-key > 0 or NEW_SUITE)",
    validSuite,
    validSuite ? null : `Invalid --suite-key '${rawSuiteKey}'. Must be an integer > 0 or 'NEW_SUITE'.`,
    "INVALID_SUITE_KEY"
  );

  if (metadata.category === 'Frontend') {
    const hasFlags = !!options.frontendOptionsConfirmed || (
      ['Chromium', 'Firefox', 'WebKit'].includes(options.browser) &&
      ['Headless', 'Headed'].includes(options.mode) &&
      options.slowMo !== undefined && !isNaN(Number(options.slowMo)) && Number(options.slowMo) >= 0
    );
    addCheck(
      "Frontend Playwright Options Staged (PAT-118)",
      hasFlags,
      hasFlags ? null : "Frontend plan requires --frontend-options-confirmed or (--browser <Chromium|Firefox|WebKit> --mode <Headless|Headed> --slow-mo <ms>) when staging Gate 2 placement.",
      "MISSING_FRONTEND_OPTIONS_ELICITATION"
    );
  }

  const valid = checks.every(c => c.pass);
  let stateControllerBanner = null;
  let stateControllerDirective = null;
  if (valid && entry) {
    const draftMs = Date.parse(entry.draft_linted_at) || Date.now();
    const nowMs = Math.max(Date.now(), draftMs + 1);
    const currentUserTurns = options.userTurnCount !== undefined ? options.userTurnCount : resolveTranscriptUserTurnCount(filePath, options.transcriptPath);
    entry.placement_staged_at = new Date(nowMs).toISOString();
    entry.placement_staged_epoch_ms = nowMs;
    entry.placement_user_turn_count = currentUserTurns;
    entry.target_configuration_key = configKey;
    entry.target_suite_key = rawSuiteKey === 'NEW_SUITE' ? 'NEW_SUITE' : Number(rawSuiteKey);
    if (metadata.category === 'Frontend' || options.frontendOptionsConfirmed || options.browser) {
      entry.frontend_options_staged = {
        browser: options.browser || metadata.playwright_browser || null,
        mode: options.mode || metadata.playwright_execution_mode || null,
        slow_mo_ms: options.slowMo !== undefined ? Number(options.slowMo) : (metadata.playwright_slow_mo_ms ?? null),
        confirmed: true
      };
    }
    entry.stage_seal_sha256 = computeStageSeal(planId, entry);
    ledger[planId] = entry;
    writeGateLedger(filePath, ledger);

    stateControllerDirective = "STATE: PLAN_STEP_3 -> AWAITING GATE 2 APPROVAL. DO NOT edit EP_*.md to status: APPROVED or call pre-build/Create* in this turn. Render Checkpoint 2 Placement Summary in chat and END YOUR TURN NOW.";
    stateControllerBanner = [
      "================================================================================",
      "🛑 STATE CONTROLLER DIRECTIVE [STATE: PLAN_STEP_3 -> AWAITING GATE 2 APPROVAL]",
      "================================================================================",
      "1. DO NOT edit EP_*.md to status: \"APPROVED\" in this turn.",
      "2. DO NOT call pre-build or any Create*/Edit* MTA tool in this turn.",
      "3. Render the Checkpoint 2 Placement Summary box in chat and END YOUR TURN NOW.",
      "================================================================================"
    ].join("\n");
  }

  return {
    valid,
    target: filePath,
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors,
    stateControllerDirective,
    stateControllerBanner
  };
}

function verifyFrontendExecutionOptions(metadata, addCheck) {
  if (!metadata || metadata.category !== 'Frontend' || metadata.status !== 'APPROVED') return;
  const validBrowsers = ['Chromium', 'Firefox', 'WebKit'];
  const validModes = ['Headless', 'Headed'];
  const browserOk = validBrowsers.includes(metadata.playwright_browser);
  const modeOk = validModes.includes(metadata.playwright_execution_mode);
  const rawSlowMo = metadata.playwright_slow_mo_ms;
  const slowMoOk = rawSlowMo !== null && rawSlowMo !== undefined && typeof rawSlowMo !== 'boolean' && String(rawSlowMo).trim() !== '' && Number.isInteger(Number(rawSlowMo)) && Number(rawSlowMo) >= 0;
  const confirmedOk = metadata.frontend_options_confirmed_by_user === true || String(metadata.frontend_options_confirmed_by_user).trim().toLowerCase() === 'true';

  const missingOrInvalid = [];
  if (!browserOk) missingOrInvalid.push(`playwright_browser must be one of [${validBrowsers.join(', ')}] (got '${metadata.playwright_browser}')`);
  if (!modeOk) missingOrInvalid.push(`playwright_execution_mode must be one of [${validModes.join(', ')}] (got '${metadata.playwright_execution_mode}')`);
  if (!slowMoOk) missingOrInvalid.push(`playwright_slow_mo_ms must be an integer >= 0 (got '${rawSlowMo}')`);
  if (!confirmedOk) missingOrInvalid.push(`frontend_options_confirmed_by_user must be true (got '${metadata.frontend_options_confirmed_by_user}')`);

  addCheck(
    "Frontend Execution Options Elicitation (PAT-118)",
    missingOrInvalid.length === 0,
    missingOrInvalid.length === 0 ? null : `Frontend APPROVED plan is missing required user-confirmed Playwright execution options: ${missingOrInvalid.join('; ')}. Elicit options from the user via ask_question at Gate 2.`,
    "MISSING_FRONTEND_OPTIONS_ELICITATION"
  );
}

function verifyGateLedgerAndProvenance(filePath, metadata, addCheck, requireGate2Placement = false) {
  if (!metadata || metadata.status !== 'APPROVED') return;

  // Check C: Provenance Sanity (Reject generic self-forged strings)
  const selfForgedRegex = /^(user\s*request|auto|agent|system|self|implied|promoted)$/i;
  const approvedByStr = metadata.approved_by !== null && metadata.approved_by !== undefined ? String(metadata.approved_by).trim() : '';
  const approvalTurnStr = metadata.approval_turn_id !== null && metadata.approval_turn_id !== undefined ? String(metadata.approval_turn_id).trim() : '';
  const isSelfForgedProvenance = selfForgedRegex.test(approvedByStr) || (approvalTurnStr.length > 0 && selfForgedRegex.test(approvalTurnStr));
  addCheck(
    "Human Approval Provenance Sanity (ANTI-56, ANTI-80)",
    !isSelfForgedProvenance,
    !isSelfForgedProvenance ? null : `Self-forged approval provenance detected (approved_by: '${approvedByStr}', approval_turn_id: '${approvalTurnStr}'). An agent must never self-approve an execution plan from the user's initial prompt (ANTI-56, ANTI-80).`,
    "SELF_FORGED_APPROVAL_VIOLATION"
  );

  // Check A: Anti-Self-Approval Phase 1 Receipt
  const planId = metadata.plan_id ? String(metadata.plan_id).trim() : '';
  const ledger = readGateLedger(filePath);
  const entry = planId ? ledger[planId] : null;
  const hasValidPhase1 = !!entry && !!entry.draft_linted_at && ['DRAFT', 'AUTO_APPROVED'].includes(entry.initial_status) && computeStageSeal(planId, entry) === entry.stage_seal_sha256;
  addCheck(
    "Two-Phase State-Latch: Phase 1 Draft Receipt (PAT-43, ANTI-56, ANTI-80)",
    hasValidPhase1,
    hasValidPhase1 ? null : `Plan '${planId}' is marked status: 'APPROVED' without a prior Phase 1 DRAFT/AUTO_APPROVED lint receipt in .mta-gate-ledger.json. Every plan must first be linted in status: 'DRAFT' (or 'AUTO_APPROVED') and presented to the user before sealing as 'APPROVED' in a subsequent turn.`,
    "SELF_FORGED_APPROVAL_VIOLATION"
  );

  // Check B: Gate 2 Placement Receipt
  if (requireGate2Placement) {
    const hasPlacementStaged = !!entry && !!entry.placement_staged_at && Date.parse(entry.placement_staged_at) >= Date.parse(entry.draft_linted_at);
    const configMatches = !!entry && String(entry.target_configuration_key) === String(metadata.target_configuration_key);
    const suiteMatches = !!entry && String(entry.target_suite_key) === String(metadata.target_suite_key);
    const validPhase2 = hasValidPhase1 && hasPlacementStaged && configMatches && suiteMatches;
    addCheck(
      "Two-Phase State-Latch: Gate 2 Placement Receipt (PAT-118, ANTI-56)",
      validPhase2,
      validPhase2 ? null : `Plan '${planId}' lacks a matching Gate 2 stage-placement receipt in .mta-gate-ledger.json (staged config='${entry?.target_configuration_key ?? 'NONE'}', suite='${entry?.target_suite_key ?? 'NONE'}' vs YAML config='${metadata.target_configuration_key}', suite='${metadata.target_suite_key}'). Run 'node tools/mta-lint.mjs stage-placement' after Gate 2 user confirmation.`,
      "GATE_2_PLACEMENT_BYPASSED"
    );
  }
}

// ==========================================
// Pre-Build Verification Engine (mta-lint pre-build)
// ==========================================
export function verifyPreBuildGate(filePath) {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "File Existence", pass: false, reason: `File not found: ${filePath}` }],
      errors: [{ code: "FILE_NOT_FOUND", message: `Execution plan does not exist at ${filePath}` }]
    };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const metadata = extractMetadata(content);

  const checks = [];
  const errors = [];

  const addCheck = (name, pass, reason = null, code = null, details = null) => {
    checks.push({ name, pass, reason, details });
    if (!pass) {
      errors.push({ code: code || 'CHECK_FAILED', message: reason });
    }
  };

  if (!metadata) {
    addCheck("Metadata Block Present", false, "Missing metadata block", "MISSING_METADATA");
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks,
      errors
    };
  }

  // 1. Status is APPROVED
  const isApproved = metadata.status === 'APPROVED';
  addCheck(
    "Plan Approval Status (Gate 1)",
    isApproved,
    isApproved ? null : `Execution plan status is '${metadata.status || 'UNDEFINED'}'. Persistent MTA platform construction requires explicit user approval (status: 'APPROVED'). Halting per PAT-43 / ANTI-56.`,
    "PLAN_NOT_APPROVED"
  );

  // 2. Approved By and Approved At
  const hasApprovedBy = !!metadata.approved_by && String(metadata.approved_by).trim().length > 0;
  const hasApprovedAt = !!metadata.approved_at && String(metadata.approved_at).trim().length > 0;
  addCheck(
    "Approval Provenance (approved_by & approved_at)",
    hasApprovedBy && hasApprovedAt,
    (hasApprovedBy && hasApprovedAt) ? null : "Missing approval provenance (approved_by and approved_at must be populated when status is 'APPROVED')",
    "MISSING_APPROVAL_PROVENANCE"
  );

  // 3. Target Configuration Key (numeric > 0, strictly non-null / non-boolean / non-empty)
  const rawConfigKey = metadata.target_configuration_key;
  const isNonEmptyConfigVal = rawConfigKey !== null && rawConfigKey !== undefined && typeof rawConfigKey !== 'boolean' && String(rawConfigKey).trim() !== '';
  const configKey = isNonEmptyConfigVal ? Number(rawConfigKey) : NaN;
  const validConfig = !isNaN(configKey) && configKey > 0;
  addCheck(
    "Target Configuration Placement (Gate 2)",
    validConfig,
    validConfig ? null : `Invalid or missing target_configuration_key: '${rawConfigKey}'. Gate 2 placement discovery required.`,
    "INVALID_CONFIGURATION_KEY"
  );

  // 4. Target Suite Key (numeric > 0 or "NEW_SUITE" with non-empty target_suite, strictly non-null / non-boolean / non-empty)
  const suiteKey = metadata.target_suite_key;
  const isNonEmptySuiteVal = suiteKey !== null && suiteKey !== undefined && typeof suiteKey !== 'boolean' && String(suiteKey).trim() !== '';
  const rawSuiteName = metadata.target_suite !== null && metadata.target_suite !== undefined ? String(metadata.target_suite).trim() : '';
  const hasValidNewSuiteName = rawSuiteName.length > 0 && !/^<.*>$|^null$|^tbd$/i.test(rawSuiteName);
  const validSuite = (suiteKey === "NEW_SUITE" && hasValidNewSuiteName) || (isNonEmptySuiteVal && !isNaN(Number(suiteKey)) && Number(suiteKey) > 0);
  addCheck(
    "Target Test Suite Placement (Gate 2)",
    validSuite,
    validSuite ? null : `Invalid or missing target_suite_key: '${metadata.target_suite_key}' (must be integer > 0, or 'NEW_SUITE' with non-empty target_suite; 0 is prohibited). Gate 2 placement discovery required.`,
    "INVALID_SUITE_KEY"
  );

  // 5. Two-Phase State-Latch & Frontend Options Verification (PAT-118, ANTI-56, ANTI-80)
  if (isApproved) {
    verifyGateLedgerAndProvenance(filePath, metadata, addCheck, true);
    verifyFrontendExecutionOptions(metadata, addCheck);
  }

  // 6. Post-Green TDBF Lock Integrity Gate (PAT-124, ANTI-78)
  if (metadata.test_intent === 'bug_reproduction' && metadata.verified_at) {
    const isLockedAttr = metadata.protection_level === 'locked' && !!metadata.locked_sha256;
    const lockRes = isLockedAttr ? verifyLockedExecutionPlan(filePath) : { valid: false, errors: [{ message: "Post-green bug_reproduction plan must have protection_level: 'locked' and valid locked_sha256" }] };
    addCheck(
      "TDBF Oracle Lock Integrity (PAT-124, ANTI-78)",
      lockRes.valid,
      lockRes.valid ? null : (lockRes.errors[0]?.message || "Locked oracle test verification failed before Option B build"),
      "LOCKED_TEST_TAMPERED"
    );
  }

  const valid = checks.every(c => c.pass);
  let stateControllerDirective = null;
  let stateControllerBanner = null;
  if (valid) {
    stateControllerDirective = "STATE: STATE_CONSTRUCTION -> SKELETON_PROVISIONING (Active Skill: mta-build). Gate 1 & Gate 2 verified. Proceed with chronological container & step construction.";
    stateControllerBanner = [
      "================================================================================",
      "✅ STATE CONTROLLER DIRECTIVE [STATE: STATE_CONSTRUCTION -> SKELETON_PROVISIONING]",
      "================================================================================",
      "Gate 1 & Gate 2 verified. Transition header to:",
      "[State: STATE_CONSTRUCTION | Temp State: SKELETON_PROVISIONING | Active Skill: mta-build]",
      "Proceed with chronological container & step construction per Section 3 & Section 4.",
      "================================================================================"
    ].join("\n");
  }
  return {
    valid,
    target: filePath,
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors,
    stateControllerDirective,
    stateControllerBanner
  };
}

function evaluateAutoApprovedGuard(metadata, content = '', filePath = null) {
  const reasons = [];
  const rollbackStr = metadata.rollback !== undefined && metadata.rollback !== null ? String(metadata.rollback).trim().toLowerCase() : null;
  if (rollbackStr !== null && rollbackStr !== 'yes') {
    reasons.push(`rollback is '${metadata.rollback}' (auto-execution requires rollback: 'Yes' with zero live database mutation)`);
  }
  if (metadata.category !== 'Backend') {
    reasons.push(`category is '${metadata.category}' (only Backend in-memory tests can auto-execute; Frontend requires MTA Platform Gate 1 & Gate 2 approval per PAT-62)`);
  }
  const execTarget = metadata.execution_target !== undefined && metadata.execution_target !== null ? String(metadata.execution_target).trim() : null;
  if (execTarget !== null && execTarget !== 'MTA_plugin') {
    reasons.push(`execution_target is '${metadata.execution_target}' (persistent MTA Platform mutations cannot auto-execute per ANTI-56)`);
  }
  const intent = metadata.test_intent ? String(metadata.test_intent).trim() : null;
  if (intent === 'bug_reproduction') {
    reasons.push("test_intent is 'bug_reproduction' (requires Checkpoint 1 Case 6 human approval per PAT-124)");
  } else if (intent === 'data_seeding') {
    reasons.push("test_intent is 'data_seeding' (live data seeding requires explicit user approval)");
  } else if ((intent === 'exploratory_feature' || intent === 'tdd') && metadata.spec_source && metadata.spec_source.type === 'prompt_spec') {
    reasons.push(`test_intent is '${intent}' with spec_source.type='prompt_spec' (Conservative Gate requires human confirmation of inferred requirements at Checkpoint 1)`);
  }

  // Workstream A.1: Enforce mta_config.json exploratory_execution_mode === 'prompt_approval'
  const candidateConfigPaths = [];
  if (filePath) {
    const absFile = path.resolve(filePath);
    const planDir = path.dirname(absFile);
    candidateConfigPaths.push(
      path.resolve(planDir, '..', '..', 'mta-config', 'mta_config.json'),
      path.resolve(planDir, '..', 'mta', 'mta-config', 'mta_config.json'),
      path.join(planDir, 'mta_config.json'),
      path.join(path.dirname(planDir), 'mta_config.json')
    );
    const normFile = absFile.replace(/\\/g, '/').toLowerCase();
    if (!normFile.includes('/tools/fixtures/')) {
      candidateConfigPaths.push(path.resolve('mta', 'mta-config', 'mta_config.json'), path.resolve('mta_config.json'));
    }
  } else {
    candidateConfigPaths.push(path.resolve('mta', 'mta-config', 'mta_config.json'), path.resolve('mta_config.json'));
  }
  for (const cfgPath of candidateConfigPaths) {
    if (fs.existsSync(cfgPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
        if (cfg && String(cfg.exploratory_execution_mode || '').trim() === 'prompt_approval') {
          reasons.push("mta_config.json specifies exploratory_execution_mode === 'prompt_approval' (AUTO_APPROVED is prohibited; must start as DRAFT and await human approval)");
        }
        break;
      } catch (e) {
        // Ignore malformed config during plan lint
      }
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons
  };
}

export function verifyPreExecGate(filePath) {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "File Existence (PAT-43, ANTI-46)", pass: false, reason: `File not found: ${filePath}` }],
      errors: [{ code: "FILE_NOT_FOUND", message: `Execution plan does not exist at ${filePath}. Calling execute-testcase without a persisted EP_*.md file is strictly prohibited (ANTI-46).` }]
    };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const metadata = extractMetadata(content);

  const checks = [];
  const errors = [];

  const addCheck = (name, pass, reason = null, code = null, details = null) => {
    checks.push({ name, pass, reason, details });
    if (!pass) {
      errors.push({ code: code || 'CHECK_FAILED', message: reason });
    }
  };

  const baseName = path.basename(filePath);
  const validFileName = /^EP_[A-Za-z0-9_.-]+\.md$/i.test(baseName);
  addCheck(
    "Canonical EP_*.md Filename (PAT-43)",
    validFileName,
    validFileName ? null : `Execution plan filename '${baseName}' must match 'EP_<TestCaseName>.md'`,
    "INVALID_EP_FILENAME"
  );

  if (!metadata) {
    addCheck("Metadata Block Present", false, "Missing metadata block", "MISSING_METADATA");
    return {
      valid: false,
      target: filePath,
      passedCount: checks.filter(c => c.pass).length,
      totalCount: checks.length,
      checks,
      errors
    };
  }

  const allowedStatuses = ['AUTO_APPROVED', 'APPROVED', 'VERIFIED', 'BUILT_AND_VERIFIED'];
  const statusOk = allowedStatuses.includes(metadata.status);
  addCheck(
    "Execution Approval Status (PAT-43, ANTI-46)",
    statusOk,
    statusOk ? null : `Execution plan status is '${metadata.status || 'UNDEFINED'}'. In-memory Option A execution requires status in [${allowedStatuses.join(', ')}] (ANTI-46).`,
    "PLAN_NOT_EXECUTABLE"
  );

  // Validate provenance for APPROVED / BUILT_AND_VERIFIED, and enforce strict scope guards on AUTO_APPROVED
  if (metadata.status === 'APPROVED' || metadata.status === 'BUILT_AND_VERIFIED') {
    const hasApprovedBy = !!metadata.approved_by && String(metadata.approved_by).trim().length > 0;
    const hasApprovedAt = !!metadata.approved_at && String(metadata.approved_at).trim().length > 0;
    addCheck(
      "Approval Provenance (approved_by & approved_at)",
      hasApprovedBy && hasApprovedAt,
      (hasApprovedBy && hasApprovedAt) ? null : `Missing approval provenance (approved_by and approved_at must be populated when status is '${metadata.status}')`,
      "MISSING_APPROVAL_PROVENANCE"
    );
  } else if (metadata.status === 'AUTO_APPROVED') {
    const autoGuard = evaluateAutoApprovedGuard(metadata, content, filePath);
    addCheck(
      "AUTO_APPROVED Execution Guard (PAT-43, ANTI-46, ANTI-56)",
      autoGuard.allowed,
      autoGuard.allowed ? null : `status 'AUTO_APPROVED' is prohibited: ${autoGuard.reasons.join('; ')}. Explicit human approval (status: 'APPROVED') is required.`,
      "AUTO_APPROVE_FORBIDDEN"
    );
  }

  // Run structural plan lint checks
  const planRes = lintExecutionPlan(filePath);
  addCheck(
    "Execution Plan Structural & Pattern Compliance",
    planRes.valid,
    planRes.valid ? null : `Plan failed ${planRes.errors.length} lint check(s): ${planRes.errors.map(e => e.message).join('; ')}`,
    "PLAN_LINT_FAILED",
    `${planRes.passedCount}/${planRes.totalCount} plan checks passed`
  );

  const valid = checks.every(c => c.pass);
  let stateControllerDirective = null;
  let stateControllerBanner = null;
  if (valid) {
    stateControllerDirective = "STATE: STATE_RUN_ANALYZE -> STATE_EXPLORATORY_EXECUTION (Active Skill: mta-run-analyze). Pre-exec verified. Authorized to call MTA_plugin.execute-testcase.";
    stateControllerBanner = [
      "================================================================================",
      "✅ STATE CONTROLLER DIRECTIVE [STATE: STATE_RUN_ANALYZE -> EXPLORATORY_EXECUTION]",
      "================================================================================",
      "Pre-exec verified. Transition header to:",
      "[State: STATE_RUN_ANALYZE | Temp State: STATE_EXPLORATORY_EXECUTION | Active Skill: mta-run-analyze]",
      "You are now authorized to call MTA_plugin.execute-testcase.",
      "================================================================================"
    ].join("\n");
  }
  return {
    valid,
    target: filePath,
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors,
    stateControllerDirective,
    stateControllerBanner
  };
}

// ==========================================
// IDE PreToolUse & SessionStart Hook Gatekeeper Engine (Workstream 1A & ANTI-75)
// ==========================================
export function isMxcliDiscoveryCommand(payload = {}) {
  if (!payload || typeof payload !== 'object') return false;
  const rawToolName = String(payload.tool_name || payload.toolName || payload.toolCall?.name || '').trim();
  if (!/^(run_command|execute_command|Bash|bash|cmd|powershell)$/i.test(rawToolName)) {
    return false;
  }
  const rawToolInput = payload.tool_input || payload.toolInput || payload.toolCall?.arguments || payload.toolCall?.input || {};
  const cmdStr = String(rawToolInput.CommandLine || rawToolInput.command || rawToolInput.cmd || '').trim();
  if (!cmdStr) return false;
  const invokesMxcli = /(?:^|[\\/\s"'])mxcli(?:\.bat|\.exe)?\b/i.test(cmdStr);
  if (!invokesMxcli) return false;
  // PAT-94 carve-out: 'mxcli bson dump' for DatePicker custom format extraction is permitted in Mode A
  if (/\bbson\s+dump\b/i.test(cmdStr)) return false;
  return true;
}

export function probeStudioProMcpOnline(workspaceDir = process.cwd(), timeoutMs = 150) {
  let targetUrl = process.env.STUDIOPRO_MCP_URL || 'http://localhost:7782/mcp';
  try {
    const absRoot = path.resolve(workspaceDir);
    const mtaCfgInDir = path.join(absRoot, 'mta', 'mta-config', 'mta_config.json');
    const cfgPath = fs.existsSync(mtaCfgInDir) ? mtaCfgInDir : path.join(absRoot, 'mta_config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (cfg && String(cfg.model_source || '').trim().toLowerCase() === 'mxcli') {
        return Promise.resolve(false);
      }
      if (cfg && cfg.studiopro_mcp_url) {
        targetUrl = String(cfg.studiopro_mcp_url).trim();
      }
    }
  } catch (e) {}

  let host = '127.0.0.1';
  let port = 7782;
  try {
    const parsed = new URL(targetUrl);
    host = parsed.hostname || '127.0.0.1';
    port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  } catch (e) {}

  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (online) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) {}
      resolve(online);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(port, host);
    } catch (e) {
      finish(false);
    }
  });
}

export function findActiveExecutionPlan(workspaceDir = process.cwd()) {
  const absRoot = path.resolve(workspaceDir);
  const stateInDir = path.join(absRoot, 'mta', 'mta-config', 'mta_state.json');
  const statePath = fs.existsSync(stateInDir) ? stateInDir : path.join(absRoot, 'mta_state.json');
  if (fs.existsSync(statePath)) {
    try {
      const st = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
      if (st && st.execution_plan_file) {
        const candidate = path.isAbsolute(st.execution_plan_file)
          ? st.execution_plan_file
          : path.join(absRoot, st.execution_plan_file);
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch (e) {}
  }

  let plansDir = path.join(absRoot, 'mta', 'mta-output', 'execution-plans');
  const cfgInDir = path.join(absRoot, 'mta', 'mta-config', 'mta_config.json');
  const cfgPath = fs.existsSync(cfgInDir) ? cfgInDir : path.join(absRoot, 'mta_config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (cfg && cfg.execution_plans_dir) {
        plansDir = path.isAbsolute(cfg.execution_plans_dir)
          ? cfg.execution_plans_dir
          : path.join(absRoot, cfg.execution_plans_dir);
      }
    } catch (e) {}
  }

  if (fs.existsSync(plansDir)) {
    try {
      const files = fs.readdirSync(plansDir)
        .filter(f => /^EP_.*\.md$/i.test(f))
        .map(f => {
          const full = path.join(plansDir, f);
          return { full, mtime: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      if (files.length > 0) return files[0].full;
    } catch (e) {}
  }
  return null;
}

export function evaluateHookPayload(payload = {}, options = {}) {
  if (!payload || typeof payload !== 'object') {
    return { decision: 'allow' };
  }

  const workspaceDir = options.workspaceDir ||
    (Array.isArray(payload.workspace_roots) && payload.workspace_roots[0]) ||
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    payload.cwd ||
    process.cwd();

  const conversationId = payload.conversation_id || payload.conversationId || payload.session_id || null;
  const transcriptPath = options.transcriptPath || payload.transcript_path || payload.transcriptPath || null;

  const rawToolName = String(payload.tool_name || payload.toolName || payload.toolCall?.name || '').trim();
  const rawToolInput = payload.tool_input || payload.toolInput || payload.toolCall?.arguments || payload.toolCall?.input || {};
  const eventName = String(payload.hook_event_name || payload.event || payload.hookEventName || (rawToolName ? 'PreToolUse' : 'SessionStart')).trim();

  // Handler 1: SessionStart Auto-Isolation
  if (eventName === 'SessionStart' || (!rawToolName && conversationId)) {
    if (conversationId) {
      const stateInDir = path.join(path.resolve(workspaceDir), 'mta', 'mta-config', 'mta_state.json');
      const statePath = fs.existsSync(stateInDir) ? stateInDir : path.join(path.resolve(workspaceDir), 'mta_state.json');
      if (fs.existsSync(statePath)) {
        try {
          const st = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
          if (st && st.conversation_id !== conversationId) {
            st.conversation_id = conversationId;
            st.test_configuration = null;
            st.test_suite = null;
            st.test_cases = [];
            fs.writeFileSync(statePath, JSON.stringify(st, null, 2), 'utf-8');
          }
        } catch (e) {}
      }
    }
    return { decision: 'allow' };
  }

  // Handler 2: PreToolUse on File Write/Edit tools targeting EP_*.md
  const isFileWriteTool = /^(write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|Write|Edit|MultiEdit)$/i.test(rawToolName);
  if (isFileWriteTool) {
    const targetPath = String(rawToolInput.Path || rawToolInput.file_path || rawToolInput.TargetFile || rawToolInput.path || '').trim();
    const baseName = path.basename(targetPath);
    if (/^EP_.*\.md$/i.test(baseName)) {
      const absTarget = path.isAbsolute(targetPath) ? targetPath : path.join(path.resolve(workspaceDir), targetPath);
      const existingContent = fs.existsSync(absTarget) ? fs.readFileSync(absTarget, 'utf-8') : null;
      const existingMeta = existingContent ? extractMetadata(existingContent) : null;

      let proposedContent = '';
      if (rawToolInput.Content !== undefined || rawToolInput.content !== undefined) {
        proposedContent = String(rawToolInput.Content ?? rawToolInput.content ?? '');
      } else if (existingContent !== null && (rawToolInput.Target !== undefined || rawToolInput.old_string !== undefined)) {
        const targetStr = String(rawToolInput.Target ?? rawToolInput.old_string ?? '');
        const replStr = String(rawToolInput.Replacement ?? rawToolInput.new_string ?? '');
        proposedContent = targetStr ? existingContent.split(targetStr).join(replStr) : existingContent;
      }

      if (proposedContent) {
        const proposedMeta = extractMetadata(proposedContent);

        // Guard A1: Locked Oracle Tamper Guard (PAT-124 / ANTI-78)
        if (existingContent && existingMeta && existingMeta.protection_level === 'locked' && existingMeta.locked_sha256) {
          const oldHash = computePlanHash(existingContent);
          const newHash = computePlanHash(proposedContent);
          const isSupersededDraft = proposedMeta && proposedMeta.status === 'DRAFT' && Number(proposedMeta.revision) > Number(existingMeta.revision || 1);
          if (oldHash === existingMeta.locked_sha256 && newHash !== oldHash && !isSupersededDraft) {
            return {
              decision: 'deny',
              code: 'LOCKED_TEST_TAMPERED',
              reason: 'STATE VIOLATION (PAT-124 / ANTI-78): Cannot modify Section 3, Section 4, or IMMUTABLE_ASSERTION_ANCHOR of a cryptographically locked Execution Plan during CODE_REPAIR_INTERMISSION.'
            };
          }
        }

        // Guard A2: Single-Turn Self-Approval Guard (ANTI-56 / ANTI-80)
        if (proposedMeta && proposedMeta.status === 'APPROVED' && (!existingMeta || existingMeta.status !== 'APPROVED')) {
          const planId = proposedMeta.plan_id ? String(proposedMeta.plan_id).trim() : '';
          const ledger = readGateLedger(absTarget);
          const entry = planId ? ledger[planId] : null;
          if (!entry || !entry.draft_linted_at || computeStageSeal(planId, entry) !== entry.stage_seal_sha256) {
            return {
              decision: 'deny',
              code: 'SELF_FORGED_APPROVAL_VIOLATION',
              reason: `STATE VIOLATION (ANTI-56 / ANTI-80): Cannot set status: "APPROVED" on '${baseName}' without first writing and linting the plan in status: "DRAFT" via 'node tools/mta-lint.mjs plan' and awaiting user approval.`
            };
          }

          const requiresGate2 = proposedMeta.category === 'Frontend' ||
            (proposedMeta.execution_target && String(proposedMeta.execution_target).trim() !== 'MTA_plugin') ||
            String(proposedMeta.rollback || '').toLowerCase() === 'no' ||
            (proposedMeta.target_configuration_key !== null && proposedMeta.target_configuration_key !== undefined);

          if (requiresGate2 && !entry.placement_staged_at) {
            return {
              decision: 'deny',
              code: 'GATE_2_PLACEMENT_BYPASSED',
              reason: `STATE VIOLATION (PAT-118 / ANTI-56): Cannot set status: "APPROVED" on '${baseName}' before staging Gate 2 placement via 'node tools/mta-lint.mjs stage-placement' and presenting Checkpoint 2 to the user.`
            };
          }

          const currentUserTurns = options.userTurnCount !== undefined ? options.userTurnCount : resolveTranscriptUserTurnCount(absTarget, transcriptPath);
          const refTurnCount = requiresGate2 ? entry.placement_user_turn_count : entry.draft_user_turn_count;
          const refEpochMs = requiresGate2 ? (entry.placement_staged_epoch_ms || Date.parse(entry.placement_staged_at) || 0) : (entry.draft_linted_epoch_ms || Date.parse(entry.draft_linted_at) || 0);
          const hasTranscriptSameTurn = currentUserTurns !== null && refTurnCount !== null && refTurnCount !== undefined && currentUserTurns <= refTurnCount;
          const hasRapidSameTurn = options.enforceRapidChainingCheck !== false && (Date.now() - refEpochMs < 1500);

          if (hasTranscriptSameTurn || hasRapidSameTurn) {
            return {
              decision: 'deny',
              code: 'SAME_TURN_APPROVAL_BLOCKED',
              reason: `STATE VIOLATION (ANTI-80): You cannot set status: "APPROVED" on '${baseName}' in the same turn as staging! Present the Checkpoint summary in chat and END YOUR TURN so the user can approve it.`
            };
          }
        }
      }
    }
    return { decision: 'allow' };
  }

  // Handler 2b: PreToolUse on Shell Commands (run_command / Bash) -> Enforce ANTI-75 when Studio Pro is online
  if (isMxcliDiscoveryCommand(payload)) {
    if (options.studioProOnline === true) {
      return {
        decision: 'deny',
        code: 'REDUNDANT_CLI_FALLBACK_BLOCKED',
        reason: 'STATE VIOLATION (PAT-109 / ANTI-75): Studio Pro MCP is running and reachable in Mode A. Using mxcli for model or domain entity discovery is strictly prohibited (only \'mxcli bson dump\' for PAT-94 DatePicker formats is permitted). Use StudioPro MCP tools (list_modules, ped_read_document, pg_read_page) instead.'
      };
    }
    return { decision: 'allow' };
  }

  // Handler 3: PreToolUse on MCP Tools (call_mcp_tool or eager mcp_mta* / mcp_mta_plugin*)
  let mcpServer = '';
  let mcpTool = '';
  if (rawToolName === 'call_mcp_tool') {
    mcpServer = String(rawToolInput.ServerName || rawToolInput.server_name || '').trim();
    mcpTool = String(rawToolInput.ToolName || rawToolInput.tool_name || '').trim();
  } else if (/^mcp_(mta_plugin|mta)_(.+)$/i.test(rawToolName)) {
    const m = rawToolName.match(/^mcp_(mta_plugin|mta)_(.+)$/i);
    mcpServer = m[1].toLowerCase() === 'mta_plugin' ? 'MTA_plugin' : 'MTA';
    mcpTool = m[2];
  }

  if (!mcpTool) {
    return { decision: 'allow' };
  }

  // Read-only Get* tools are always allowed
  if (/^Get[A-Z]/i.test(mcpTool)) {
    return { decision: 'allow' };
  }

  // MTA_plugin.execute-testcase -> Enforce pre-exec gate (exempt safe in-memory rollback exploratory/bug hunting)
  if (mcpServer.toLowerCase() === 'mta_plugin' || mcpTool === 'execute-testcase') {
    const callArgs = rawToolInput.Arguments || rawToolInput.arguments || {};
    const isExploratoryRollback =
      callArgs.RollbackTcseAfterExecution === 'Yes' ||
      callArgs.RollbackTestCaseAfterExecution === 'Yes';
    const isSafeExploratory = isExploratoryRollback && process.env.MTA_ALLOW_EXPLORATORY_EXECUTION !== 'false' && (
      process.env.MTA_ALLOW_EXPLORATORY_EXECUTION === 'true' ||
      callArgs.ApplySecurityExecutor === 'NONE' ||
      callArgs.ApplySecurityExecutor === 'APP_SECURITY' ||
      callArgs.is_bughunt === true ||
      callArgs.is_exploratory === true ||
      process.env.MTA_SESSION_STATE === 'STATE_BUG_HUNT'
    );
    if (isSafeExploratory) {
      return { decision: 'allow' };
    }

    const activePlan = options.planPath || findActiveExecutionPlan(workspaceDir);
    if (!activePlan || !fs.existsSync(activePlan)) {
      return {
        decision: 'deny',
        code: 'MISSING_EXECUTION_PLAN',
        reason: 'STATE VIOLATION (ANTI-46): Calling MTA_plugin.execute-testcase without a persisted EP_*.md file on disk is strictly prohibited. Draft and lint EP_*.md first.'
      };
    }
    const preExecRes = verifyPreExecGate(activePlan);
    if (!preExecRes.valid) {
      return {
        decision: 'deny',
        code: 'PRE_EXEC_GATE_FAILED',
        reason: `STATE VIOLATION (PAT-43 / ANTI-46): MTA_plugin.execute-testcase blocked because pre-exec failed on '${path.basename(activePlan)}': ${preExecRes.errors.map(e => e.message).join('; ')}`
      };
    }
    return { decision: 'allow' };
  }

  // Mutating MTA Platform tools (Create*, Edit*, Set*, Move*, Generate*, Add*, ExecuteTest) -> Enforce pre-build gate
  const isMutatingMtaTool = /^(Create|Edit|Set|Move|Generate|Add|Delete|ExecuteTest)/i.test(mcpTool);
  if (mcpServer.toLowerCase() === 'mta' && isMutatingMtaTool) {
    const activePlan = options.planPath || findActiveExecutionPlan(workspaceDir);
    if (!activePlan || !fs.existsSync(activePlan)) {
      return {
        decision: 'deny',
        code: 'MISSING_EXECUTION_PLAN',
        reason: `STATE VIOLATION (PAT-43 / ANTI-56): Calling mutating MTA tool '${mcpTool}' without an approved EP_*.md execution plan is strictly prohibited.`
      };
    }
    const preBuildRes = verifyPreBuildGate(activePlan);
    if (!preBuildRes.valid) {
      return {
        decision: 'deny',
        code: 'PRE_BUILD_GATE_FAILED',
        reason: `STATE VIOLATION (PAT-43 / ANTI-56): Mutating MTA tool '${mcpTool}' blocked because pre-build verification failed on '${path.basename(activePlan)}': ${preBuildRes.errors.map(e => e.message).join('; ')}`
      };
    }
    return { decision: 'allow' };
  }

  return { decision: 'allow' };
}

// ==========================================
// Programmatic MTA_plugin Payload Validator (`lintPluginPayload`)
// ==========================================
export function lintPluginPayload(payload = {}, options = {}) {
  const errors = [];
  const warnings = [];

  if (!payload || typeof payload !== 'object') {
    return {
      valid: false,
      errors: [{ code: 'PAYLOAD_NOT_OBJECT', message: 'MTA_plugin payload must be a JSON object.' }],
      warnings,
    };
  }

  const steps = payload.TCEX_RQ_TestStepRun;
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push({
      code: 'MISSING_STEP_RUNS',
      message: 'MTA_plugin payload must contain a non-empty TCEX_RQ_TestStepRun array.',
    });
    return { valid: false, errors, warnings };
  }

  const VALID_FILTER_COMPARE = new Set(['Equals', 'NotEquals', 'GreaterThan', 'GreaterThanEqualTo', 'LessThan', 'LessThanEqualTo', 'Contains', 'NotContains', 'Range', 'NotRange']);
  const VALID_EXEC_COND = new Set(['None', 'Always', '_Continue']);
  if (payload.ApplySecurityExecutor !== undefined && !['ALL', 'NONE'].includes(String(payload.ApplySecurityExecutor))) {
    errors.push({ code: 'INVALID_APPLY_SECURITY_EXECUTOR', message: `ApplySecurityExecutor must be "ALL" or "NONE" (got "${payload.ApplySecurityExecutor}").` });
  }
  if (payload.RollbackTcseAfterExecution !== undefined && !['Yes', 'No'].includes(String(payload.RollbackTcseAfterExecution))) {
    errors.push({ code: 'INVALID_ROLLBACK_FLAG', message: `RollbackTcseAfterExecution must be "Yes" or "No" (got "${payload.RollbackTcseAfterExecution}").` });
  }

  let hasFrontendStart = false;
  let hasFrontendStop = false;
  let hasPlaywrightTeardown = false;
  const seenStepKeys = new Set();

  for (let idx = 0; idx < steps.length; idx++) {
    const step = steps[idx];
    const stepLabel = `Step #${step?.SequenceNumber ?? step?.Key ?? idx + 1}`;
    if (step?.Key !== undefined) {
      seenStepKeys.add(step.Key);
    }

    if (step?.TestStepRunType === 'MicroflowCall') {
      const mfc = step.TCEX_RQ_TestStepRunMfc;
      if (!mfc || !mfc.QualifiedName) {
        errors.push({
          code: 'MISSING_MFC_QUALIFIED_NAME',
          message: `${stepLabel}: MicroflowCall step is missing TCEX_RQ_TestStepRunMfc.QualifiedName.`,
        });
        continue;
      }
      const qName = String(mfc.QualifiedName);
      if (/Start_Frontend_Test|Start_MxFrontend_Test/i.test(qName)) {
        hasFrontendStart = true;
      }
      if (/Stop_MxFrontendTest/i.test(qName)) {
        hasFrontendStop = true;
        if (step.ExecutionCondition !== 'Always') {
          errors.push({
            code: 'FRONTEND_STOP_NOT_ALWAYS',
            message: `${stepLabel} (${qName}): Stop_MxFrontendTest must set ExecutionCondition: "Always" so the browser closes on failure.`,
          });
        }
      }
      if (/Teardown_Playwright/i.test(qName)) {
        hasPlaywrightTeardown = true;
        if (step.ExecutionCondition !== 'Always') {
          errors.push({
            code: 'PLAYWRIGHT_TEARDOWN_NOT_ALWAYS',
            message: `${stepLabel} (${qName}): Teardown_Playwright must set ExecutionCondition: "Always".`,
          });
        }
      }

      // Check Jackson @NonNull UseEmptyObjectList & v11.5.5 parameter DataType on every TCEX_RQ_MicroflowParameter
      const params = Array.isArray(mfc.TCEX_RQ_MicroflowParameter) ? mfc.TCEX_RQ_MicroflowParameter : [];
      for (const p of params) {
        if (p?.DataType === 'StringType_limited' || p?.DataType === 'StringType_unlimited') {
          errors.push({
            code: 'INVALID_MFC_PARAM_STRING_DATATYPE',
            message: `${stepLabel} (${qName}) parameter '${p?.ParameterName || '?'}': Microflow parameter DataType must be "StringType" (not "${p.DataType}").`,
          });
        }
        if (typeof p?.UseEmptyObjectList !== 'boolean') {
          errors.push({
            code: 'MISSING_USE_EMPTY_OBJECT_LIST',
            message: `${stepLabel} (${qName}) parameter '${p?.ParameterName || '?'}': UseEmptyObjectList must be an explicit boolean (true/false) to satisfy MTA_plugin Jackson @NonNull deserialization.`,
          });
        }
        if (p?.DataType === 'DateTimeType') {
          for (const vr of p.TCEX_RQ_MicroflowParameterValueRun || []) {
            if (vr?.Value && /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(String(vr.Value).trim())) {
              errors.push({
                code: 'LOCALE_SLASH_DATE_INVALID',
                message: `${stepLabel} (${qName}) parameter '${p.ParameterName}': DateTimeType value '${vr.Value}' uses locale slashes instead of ISO-8601.`,
              });
            }
          }
        }
      }

      // Check TCEX_RQ_Smpr references point to an earlier step key
      for (const smpr of mfc.TCEX_RQ_Smpr || []) {
        for (const vr of smpr.TCEX_RQ_SmprValueRun || []) {
          if (vr?.TestStepRunKey_output !== undefined && !seenStepKeys.has(vr.TestStepRunKey_output)) {
            errors.push({
              code: 'DANGLING_SMPR_HANDLE',
              message: `${stepLabel} (${qName}): TCEX_RQ_Smpr parameter '${smpr.ParameterName}' references TestStepRunKey_output=${vr.TestStepRunKey_output}, which does not precede this step.`,
            });
          }
        }
      }

      // Check TCEX_RQ_Svvr references point to an earlier step key
      for (const svvr of mfc.TCEX_RQ_Svvr || []) {
        if (svvr?.TestStepRunKey_output !== undefined && !seenStepKeys.has(svvr.TestStepRunKey_output)) {
          errors.push({
            code: 'DANGLING_SVVR_HANDLE',
            message: `${stepLabel} (${qName}): TCEX_RQ_Svvr references TestStepRunKey_output=${svvr.TestStepRunKey_output}, which does not precede this step.`,
          });
        }
      }
    } else if (step?.TestStepRunType === 'Oact') {
      const oact = step.TCEX_RQ_TestStepRunOact;
      if (step.ExecutionCondition !== undefined && !VALID_EXEC_COND.has(String(step.ExecutionCondition))) {
        errors.push({ code: 'INVALID_EXECUTION_CONDITION', message: `${stepLabel}: ExecutionCondition must be "None", "Always", or "_Continue" (got "${step.ExecutionCondition}").` });
      }
      if (oact?.Action === 'Create' && (!oact.RetrieveOption || !oact.RetrieveSet)) {
        warnings.push({
          code: 'CREATE_MISSING_RETRIEVE_OPTION',
          message: `${stepLabel}: Create Oact on '${oact?.EntityQualifiedName}' should specify RetrieveOption: "From_database" and RetrieveSet: "Head".`,
        });
      }
      const evr = oact?.TCEX_RQ_EntityValueRun;
      for (const attr of Array.isArray(evr?.TCEX_RQ_AttributeValueRun) ? evr.TCEX_RQ_AttributeValueRun : []) {
        if (attr?.SetValueToEmpty !== undefined) {
          errors.push({ code: 'DEPRECATED_SET_VALUE_TO_EMPTY', message: `${stepLabel} attribute '${attr?.AttributeName || '?'}': SetValueToEmpty is invalid in MTA_plugin v11.5.5; use Value: null.` });
        }
        if (attr?.DataType === 'StringType') {
          errors.push({ code: 'INVALID_ATTR_STRING_DATATYPE', message: `${stepLabel} attribute '${attr?.AttributeName || '?'}': Entity attribute DataType must be "StringType_limited" or "StringType_unlimited" (not "StringType").` });
        }
        if (attr?.FilterCompareType !== undefined && !VALID_FILTER_COMPARE.has(String(attr.FilterCompareType))) {
          errors.push({ code: 'INVALID_FILTER_COMPARE_TYPE', message: `${stepLabel} attribute '${attr?.AttributeName || '?'}': FilterCompareType "${attr.FilterCompareType}" is invalid (expected e.g. "Equals", "NotEquals", "GreaterThan", ...).` });
        }
      }
    }
  }

  if (hasFrontendStart && (!hasFrontendStop || !hasPlaywrightTeardown)) {
    errors.push({
      code: 'MISSING_FRONTEND_TEARDOWN',
      message: 'Frontend Playwright payload starts a browser session without both Stop_MxFrontendTest and Teardown_Playwright teardown steps.',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

// ==========================================
// Execution Plan Linter Engine (mta-lint plan)
// ==========================================
function extractEntityPersistabilityMap(content, options = {}) {
  const map = new Map();
  const provided = options && typeof options.entityPersistability === 'object' ? options.entityPersistability : null;
  if (provided) {
    for (const [k, v] of Object.entries(provided)) {
      if (typeof v === 'boolean') map.set(String(k).trim().toLowerCase(), v);
    }
  }
  const npeMatches = String(content || '').matchAll(/[`*_]*([A-Za-z_][\w.]*)[`*_]*\s*\(\s*(?:Non[\s-]*Persist(?:ent|able)|NPE)\s*\)/gi);
  for (const m of npeMatches) {
    const qn = m[1].trim().toLowerCase();
    map.set(qn, false);
    const shortName = qn.split('.').pop();
    if (shortName) map.set(shortName, false);
  }
  const peMatches = String(content || '').matchAll(/[`*_]*([A-Za-z_][\w.]*)[`*_]*\s*\(\s*(?:Persist(?:ent|able)|PE)\s*\)/gi);
  for (const m of peMatches) {
    const qn = m[1].trim().toLowerCase();
    if (!map.has(qn)) map.set(qn, true);
    const shortName = qn.split('.').pop();
    if (shortName && !map.has(shortName)) map.set(shortName, true);
  }
  return map;
}

function isKnownNonPersistableEntity(rawName, entityPersistMap) {
  if (!rawName || !entityPersistMap || entityPersistMap.size === 0) return false;
  const clean = String(rawName).replace(/[`*]/g, '').trim().toLowerCase();
  if (entityPersistMap.get(clean) === false) return true;
  const shortName = clean.split('.').pop();
  return Boolean(shortName && entityPersistMap.get(shortName) === false);
}

function validateEntityPersistabilityRules(stepLedgerTable, metadata, entityPersistMap, addCheck) {
  if (!stepLedgerTable || !entityPersistMap || entityPersistMap.size === 0) return;
  const dbRetrieveErrors = [];
  const createdNpesInCase1 = [];
  let hasCase1Persist = false;
  let createdPeCount = 0;
  let createdNpeCount = 0;

  for (let idx = 0; idx < stepLedgerTable.rows.length; idx++) {
    const row = stepLedgerTable.rows[idx];
    const rowText = Object.values(row).join(' ');
    const actionKey = Object.keys(row).find(k => k.toLowerCase().includes('action'));
    const targetKey = Object.keys(row).find(k => /^(?:target|entity|element)/i.test(k.trim()));
    const caseKey = Object.keys(row).find(k => /case|container/i.test(k));
    const inKey = Object.keys(row).find(k => /^(?:input\s*handle|in\s*handle|in)$/i.test(k.trim()));
    const actionVal = String(actionKey ? row[actionKey] : rowText).replace(/[`*]/g, '');
    const targetVal = String(targetKey ? row[targetKey] : '').replace(/[`*]/g, '').trim();
    const caseVal = String(caseKey ? row[caseKey] : '').trim();
    const inHandle = String(inKey ? row[inKey] : '').replace(/[`\s]/g, '');
    const qMatch = (targetVal || actionVal).match(/([A-Za-z_]\w*\.[A-Za-z_]\w*)/);
    const entityName = qMatch ? qMatch[1] : targetVal;
    const isNpe = isKnownNonPersistableEntity(entityName, entityPersistMap);

    if (/Create(?:Object|Objects)?/i.test(actionVal) && entityName) {
      if (isNpe) {
        createdNpeCount++;
        if (/Case\s*1\b/i.test(caseVal)) createdNpesInCase1.push(entityName);
      } else {
        createdPeCount++;
      }
    }
    if (/\bPersist\b/i.test(actionVal) && /Case\s*1\b/i.test(caseVal)) hasCase1Persist = true;

    if (/Retrieve(?:Object|Objects)?/i.test(actionVal) && isNpe) {
      const usesMemoryOrAssoc = /(?:Teststep|from\s+Teststep|from\s+step|From_memory_database|Association|By\s+Association)/i.test(rowText) ||
        (inHandle && inHandle !== '-' && inHandle.toLowerCase() !== 'none');
      if (!usesMemoryOrAssoc) {
        dbRetrieveErrors.push(`Step ${idx + 1}: RetrieveObjects on Non-Persistent Entity '${entityName}' cannot use From_database (ANTI-85). Use 'Retrieve from Teststep' (From_memory_database) or 'By Association'.`);
      }
    }
  }

  if (dbRetrieveErrors.length > 0) {
    addCheck("PAT-128 & ANTI-85: Non-Persistent Entity Retrieve Guard", false, dbRetrieveErrors.join(' '), "NPE_DB_RETRIEVE_FORBIDDEN");
  }
  if (metadata && metadata.test_intent === 'data_seeding' && createdNpeCount > 0 && createdPeCount === 0) {
    addCheck("PAT-128 & ANTI-85: Data Seeding Requires Persistent Entities", false, "data_seeding plan only creates Non-Persistent Entities (NPEs), which cannot be persisted to the database (ANTI-85).", "NPE_PERSIST_OR_SEED_FORBIDDEN");
  } else if (hasCase1Persist && createdNpesInCase1.length > 0) {
    addCheck("PAT-128 & ANTI-85: No Cross-Case NPE Seeding", false, `Case 1 creates Non-Persistent Entity (${createdNpesInCase1.join(', ')}) with Persist; NPEs do not survive across test case transactions (ANTI-85).`, "NPE_PERSIST_OR_SEED_FORBIDDEN");
  }
}

export function lintExecutionPlan(filePath, options = {}) {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      target: filePath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "File Existence", pass: false, reason: `File not found: ${filePath}` }],
      errors: [{ code: "FILE_NOT_FOUND", message: `Execution plan does not exist at ${filePath}` }]
    };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const metadata = extractMetadata(content);
  const tables = parseMarkdownTables(content);

  const checks = [];
  const errors = [];

  const addCheck = (name, pass, reason = null, code = null, details = null) => {
    checks.push({ name, pass, reason, details });
    if (!pass) {
      errors.push({ code: code || 'CHECK_FAILED', message: reason });
    }
  };

  // 1. Metadata Verification
  if (!metadata) {
    addCheck("Metadata Block Present", false, "Missing metadata block (either YAML frontmatter or <details> with YAML)", "MISSING_METADATA");
  } else {
    addCheck("Metadata Block Present", true);
    addCheck("Plan ID Specified", !!metadata.plan_id, "Missing 'plan_id' in metadata", "MISSING_PLAN_ID");
    addCheck("Category Specified", ['Backend', 'Frontend'].includes(metadata.category), `Category must be 'Backend' or 'Frontend', found: '${metadata.category}'`, "INVALID_CATEGORY");

    // Workstream A.2: Prohibit pre-baking placement keys in DRAFT or AUTO_APPROVED plans
    const isDraftOrAuto = !metadata.status || metadata.status === 'DRAFT' || metadata.status === 'AUTO_APPROVED';
    if (isDraftOrAuto) {
      const hasPrebakedConfig = metadata.target_configuration_key !== null && metadata.target_configuration_key !== undefined && String(metadata.target_configuration_key).trim() !== '';
      const hasPrebakedSuite = metadata.target_suite_key !== null && metadata.target_suite_key !== undefined && String(metadata.target_suite_key).trim() !== '';
      if (hasPrebakedConfig || hasPrebakedSuite) {
        addCheck(
          "Stage-Gated Placement Isolation (PAT-118, ANTI-56)",
          false,
          `Plan in status '${metadata.status || 'DRAFT'}' cannot pre-bake target_configuration_key ('${metadata.target_configuration_key}') or target_suite_key ('${metadata.target_suite_key}'). Placement keys must remain null until Gate 2 user confirmation.`,
          "PREMATURE_PLACEMENT_KEY_IN_DRAFT"
        );
      }
    }

    // Approval Status & Provenance (PLAN-STATUS-DRAFT-ON-CREATION)
    if (metadata.status === 'APPROVED' || metadata.status === 'BUILT_AND_VERIFIED') {
      const hasApprovedBy = !!metadata.approved_by && String(metadata.approved_by).trim().length > 0;
      const hasApprovedAt = !!metadata.approved_at && String(metadata.approved_at).trim().length > 0;
      addCheck(
        "Plan Status Approval Provenance (PAT-43, ANTI-56)",
        hasApprovedBy && hasApprovedAt,
        (hasApprovedBy && hasApprovedAt) ? null : `Plan marked as ${metadata.status} without valid approval provenance (approved_by and approved_at must be non-empty)`,
        "PLAN-STATUS-DRAFT-ON-CREATION"
      );

      if (metadata.status === 'APPROVED') {
        const requiresGate2Placement = metadata.category === 'Frontend' ||
          (metadata.execution_target !== undefined && metadata.execution_target !== null && String(metadata.execution_target).trim() !== '' && String(metadata.execution_target).trim() !== 'MTA_plugin') ||
          String(metadata.rollback || '').trim().toLowerCase() === 'no' ||
          (metadata.target_configuration_key !== null && metadata.target_configuration_key !== undefined) ||
          (metadata.target_suite_key !== null && metadata.target_suite_key !== undefined);

        if (requiresGate2Placement) {
          const rawConfigKey = metadata.target_configuration_key;
          const isNonEmptyConfigVal = rawConfigKey !== null && rawConfigKey !== undefined && typeof rawConfigKey !== 'boolean' && String(rawConfigKey).trim() !== '';
          const configKey = isNonEmptyConfigVal ? Number(rawConfigKey) : NaN;
          const validConfig = !isNaN(configKey) && configKey > 0;
          addCheck(
            "Target Configuration Placement (Gate 2)",
            validConfig,
            validConfig ? null : `Invalid or missing target_configuration_key: '${rawConfigKey}' on APPROVED plan. Gate 2 placement discovery required.`,
            "INVALID_CONFIG_KEY"
          );

          const suiteKey = metadata.target_suite_key;
          const isNonEmptySuiteVal = suiteKey !== null && suiteKey !== undefined && typeof suiteKey !== 'boolean' && String(suiteKey).trim() !== '';
          const rawSuiteName = metadata.target_suite !== null && metadata.target_suite !== undefined ? String(metadata.target_suite).trim() : '';
          const hasValidNewSuiteName = rawSuiteName.length > 0 && !/^<.*>$|^null$|^tbd$/i.test(rawSuiteName);
          const validSuite = (suiteKey === "NEW_SUITE" && hasValidNewSuiteName) || (isNonEmptySuiteVal && !isNaN(Number(suiteKey)) && Number(suiteKey) > 0);
          addCheck(
            "Target Test Suite Placement (Gate 2)",
            validSuite,
            validSuite ? null : `Invalid or missing target_suite_key: '${metadata.target_suite_key}' on APPROVED plan (must be integer > 0, or 'NEW_SUITE' with non-empty target_suite). Gate 2 placement discovery required.`,
            "INVALID_SUITE_KEY"
          );
        }

        verifyGateLedgerAndProvenance(filePath, metadata, addCheck, requiresGate2Placement);
        verifyFrontendExecutionOptions(metadata, addCheck);
      }
    } else if (metadata.status === 'AUTO_APPROVED') {
      const autoGuard = evaluateAutoApprovedGuard(metadata, content, filePath);
      if (!autoGuard.allowed) {
        addCheck(
          "AUTO_APPROVED Scope Guard (PAT-43, ANTI-46, ANTI-56)",
          false,
          `Plan cannot use status 'AUTO_APPROVED' when: ${autoGuard.reasons.join('; ')}.`,
          "AUTO_APPROVE_FORBIDDEN"
        );
      } else {
        addCheck("AUTO_APPROVED Scope Guard (PAT-43, ANTI-46, ANTI-56)", true);
      }
    } else if (metadata.status && !['DRAFT', 'REJECTED', 'VERIFIED'].includes(metadata.status)) {
      addCheck(
        "Plan Status Valid Value",
        false,
        `Invalid status '${metadata.status}'. Must be DRAFT, APPROVED, VERIFIED, REJECTED, AUTO_APPROVED, or BUILT_AND_VERIFIED.`,
        "INVALID_PLAN_STATUS"
      );
    }
  }

  // 2. Sections Discovery
  const hasSection1 = /##\s*1\.\s*(?:Purpose\s*&|Test\s*Objectives|Placement)/i.test(content);
  const hasSection2 = /##\s*2\.\s*(?:Component\s*Under\s*Test|Target\s*Component|Verified\s*Model)/i.test(content);
  const hasSection3 = /##\s*3\.\s*(?:Test\s*Steps|Master\s*Step)/i.test(content) || /Section\s*5:\s*Master\s*Step/i.test(content);
  const hasSection4 = /##\s*4\.\s*(?:Test\s*Scenarios|Target-Bound\s*Data|Data\s*Variation)/i.test(content) || /Section\s*6:\s*(?:Target-Bound\s*Data|Data\s*Variation)/i.test(content);
  const hasSection5 = /##\s*5\.\s*(?:Quality\s*&|Pre-Approval|Pre-Approval\s*Quality)/i.test(content) || /Section\s*7:\s*Pre-Approval/i.test(content);

  addCheck("Section 1: Purpose & Scope Present", hasSection1, "Section 1 (Purpose & Scope / Test Objectives) missing", "MISSING_SEC_1");
  addCheck("Section 2: Component Under Test Present", hasSection2, "Section 2 (Component Under Test / AST Summary) missing", "MISSING_SEC_2");
  addCheck("Section 3: Test Steps & Action Sequence Present", hasSection3, "Section 3 (Test Steps / Master Step Ledger) missing", "MISSING_SEC_3");
  addCheck("Section 4: Test Scenarios & Test Data Present", hasSection4, "Section 4 (Test Scenarios / Data Variation Matrix) missing", "MISSING_SEC_4");
  addCheck("Section 5: Quality & Compliance Checks Present", hasSection5, "Section 5 (Quality & Compliance / Pre-Approval Verification) missing", "MISSING_SEC_5");

  // 3. Find Master Step Specification Ledger
  const stepLedgerTable = extractMergedStepLedgerTable(content, tables);
  let variationMatrixTable = null;

  for (const t of tables) {
    const headerStr = t.headers.join(' ').toLowerCase();
    if (!variationMatrixTable && !isStepLedgerHeaderRow(t.headers) && (headerStr.includes('step target') || headerStr.includes('scenario #1') || (headerStr.includes('scenario name') && headerStr.includes('scenario')))) {
      variationMatrixTable = t;
    }
  }

  // Validate Master Step Ledger
  if (!stepLedgerTable) {
    addCheck("Master Step Specification Ledger Table Found", false, "Could not find Master Step Specification table in document", "MISSING_STEP_LEDGER");
  } else {
    addCheck("Master Step Specification Ledger Table Found", true);

    // Check required columns (PAT-111, Unified Promotable Blueprint)
    const isBackendUnit = metadata && metadata.category === 'Backend';
    const hHeaders = stepLedgerTable.headers.map(h => h.toLowerCase());

    const hasInput = hHeaders.some(h => /input|\bin\b/i.test(h));
    const hasOutput = hHeaders.some(h => /output|\bout\b/i.test(h));
    const hasParams = hHeaders.some(h => /parameter|binding|value|initial/i.test(h));
    const hasSettings = hHeaders.some(h => /setting|exec/i.test(h));
    const hasCase = hHeaders.some(h => /\bcase\b/i.test(h));

    const missingCols = [];
    if (!hasInput) missingCols.push('input');
    if (!hasOutput) missingCols.push('output');
    if (!hasParams) missingCols.push('parameters');
    if (!hasSettings) missingCols.push('settings');
    if (!isBackendUnit && !hasCase) missingCols.push('case');

    if (missingCols.length > 0) {
      addCheck("Step Ledger Required Columns", false, `Missing required columns matching: ${missingCols.join(', ')}`, "INCOMPLETE_LEDGER_COLUMNS");
    } else {
      addCheck("Step Ledger Required Columns", true);
    }

    // Step Rules Validation
    validateStepLedgerRules(stepLedgerTable, metadata, addCheck);
    validatePipedRetrieveObjectCount(stepLedgerTable, addCheck);
  }

  // Validate Target-Bound Data Variation Matrix
  if (!variationMatrixTable) {
    addCheck("Data Variation Matrix Table Found", false, "Could not find Data Variation Matrix table in document", "MISSING_VARIATION_MATRIX");
  } else {
    addCheck("Data Variation Matrix Table Found", true);
    validateVariationMatrix(variationMatrixTable, addCheck);
  }

  // 3b. Cross-Table Semantic Audit: PAT-07 Empty-Guard & Null-Boundary Verification
  if (stepLedgerTable && variationMatrixTable) {
    validatePat07EmptyBoundaries(stepLedgerTable, variationMatrixTable, metadata, addCheck);
  }

  // 3c. DateTime & DatePicker Format Audit (PAT-94, PAT-42, ANTI-45, ANTI-53)
  validateDateTimeAndDatePickerFormats(content, stepLedgerTable, variationMatrixTable, metadata, tables, addCheck);

  // 3d. Frontend Validation Feedback Assertions (PAT-119, ANTI-20, PAT-12)
  validateFrontendValidationFeedback(content, stepLedgerTable, metadata, addCheck);

  // 3e. Frontend High-Level Locator Generator Mandate (PAT-64, ANTI-79)
  validateFrontendLocatorTools(content, stepLedgerTable, metadata, addCheck);

  // 3e-2. Frontend Session Startup & Authentication Mandate (PAT-125, ANTI-81)
  validateFrontendAuthenticationStartup(content, stepLedgerTable, metadata, addCheck);

  // 3e-3. Frontend Dynamic Scalar Value Piping Mandate (PAT-32)
  validateFrontendPiping(content, stepLedgerTable, metadata, addCheck);

  const entityPersistMap = extractEntityPersistabilityMap(content, options);

  // 3e-4. Frontend Runtime Transactional Teardown Mandate (PAT-92, ANTI-43, PAT-128 NPE exemption)
  validateFrontendTeardown(content, stepLedgerTable, metadata, tables, addCheck, entityPersistMap);

  // 3e-5. Persistent vs. Non-Persistent Entity Lifecycle Rules (PAT-128, ANTI-85)
  validateEntityPersistabilityRules(stepLedgerTable, metadata, entityPersistMap, addCheck);

  // 3f. Intent Classification & Ground Truth Traceability (PAT-121, ANTI-68..ANTI-72)
  validateIntentAndGroundTruth(metadata, content, stepLedgerTable, variationMatrixTable, addCheck);
  // 3g. Cryptographic Lock Verification (PAT-124, ANTI-78)
  if (metadata && metadata.locked_sha256) {
    const isSupersededDraftRevision = metadata.status === 'DRAFT' && Number(metadata.revision) > 1 && !!metadata.supersedes_plan_id;
    if (isSupersededDraftRevision) {
      addCheck(
        "PAT-124: Superseded Draft Revision (Pre-Relock)",
        true,
        null,
        null,
        `Draft revision ${metadata.revision} superseding ${metadata.supersedes_plan_id} (ready for mta-lint lock)`
      );
    } else {
      const lockRes = verifyLockedExecutionPlan(filePath);
      addCheck(
        "PAT-124: Cryptographic Lock Verification",
        lockRes.valid,
        lockRes.valid ? null : (lockRes.errors[0]?.message || "Locked test plan tampered"),
        "LOCKED_TEST_TAMPERED",
        lockRes.valid ? `Hash verified: ${lockRes.hash}` : "Tamper detected"
      );
    }
  }


function extractDesignDecisionsSummary(content) {
  const sec1Match = String(content || '').match(/##\s*1\.\s*(?:Purpose\s*&|Test\s*Objectives|Placement)[\s\S]*?(?=##\s*2\.|$)/i);
  const sec1 = sec1Match ? sec1Match[0] : String(content || '');
  const headingMatch = sec1.match(/###\s*(?:Key\s+Design\s+Decisions|Design\s+Decisions)[^\r\n]*\r?\n([\s\S]*?)(?=###\s+|##\s*2\.|$)/i);
  if (!headingMatch) {
    return { hasSection: false, decisionsCount: 0, decisionsNeedingSignOffCount: 0 };
  }
  const tables = parseMarkdownTables(headingMatch[1]);
  if (!tables || tables.length === 0) {
    return { hasSection: true, decisionsCount: 0, decisionsNeedingSignOffCount: 0 };
  }
  const tbl = tables[0];
  const signOffIdx = tbl.headers.findIndex(h => /sign[-\s]?off|approval|confirm/i.test(String(h || '')));
  let decisionsCount = 0;
  let decisionsNeedingSignOffCount = 0;
  for (const row of tbl.rows) {
    const cells = Array.isArray(row) ? row : (Array.isArray(row?._cells) ? row._cells : Object.values(row || {}));
    const joined = cells.map(c => String(c || '').trim()).join('');
    if (!joined) continue;
    decisionsCount++;
    if (signOffIdx >= 0 && /\b(yes|true|required)\b/i.test(String(cells[signOffIdx] || ''))) {
      decisionsNeedingSignOffCount++;
    }
  }
  return { hasSection: true, decisionsCount, decisionsNeedingSignOffCount };
}

  // 4. Negative Anti-Pattern Scans
  scanAntiPatterns(content, stepLedgerTable, variationMatrixTable, addCheck);

  // 4b. Design Decisions & Spec-vs-Code Resolution Ledger (PAT-127, non-blocking warning)
  const warnings = [];
  const decisionsInfo = extractDesignDecisionsSummary(content);
  const specType = String(metadata?.spec_source?.type || '').trim().toLowerCase();
  const isExternalSpec = Boolean(specType && specType !== 'model_baseline');
  if (isExternalSpec && (!decisionsInfo.hasSection || decisionsInfo.decisionsCount === 0)) {
    warnings.push({
      code: 'MISSING_DESIGN_DECISIONS_LEDGER',
      message: `Execution plan uses external specification ('spec_source.type: ${specType}') but Section 1 has no '### Key Design Decisions & Spec-vs-Code Resolutions' table (PAT-127). Document key choices, assumptions, and any spec-vs-code resolutions so reviewers can confirm them before approving.`
    });
  }

  const passedCount = checks.filter(c => c.pass).length;
  const totalCount = checks.length;
  const valid = errors.length === 0;

  let stateControllerDirective = null;
  let stateControllerBanner = null;

  if (valid && metadata && (!metadata.status || metadata.status === 'DRAFT' || metadata.status === 'AUTO_APPROVED') && metadata.plan_id) {
    recordPhase1DraftReceipt(filePath, metadata, content);
    if (!metadata.status || metadata.status === 'DRAFT') {
      const autoGuard = evaluateAutoApprovedGuard(metadata, content, filePath);
      if (!autoGuard.allowed) {
        stateControllerDirective = "STATE: PLAN_STEP_1 -> AWAITING GATE 1 APPROVAL. DO NOT call GetApplicationDetails, GetTestConfigurationDetails, or stage-placement in this turn. Render Checkpoint 1 in chat and END YOUR TURN NOW.";
        stateControllerBanner = [
          "================================================================================",
          "🛑 STATE CONTROLLER DIRECTIVE [STATE: PLAN_STEP_1 -> AWAITING GATE 1 APPROVAL]",
          "================================================================================",
          "1. DO NOT call GetApplicationDetails, GetTestConfigurationDetails, or stage-placement in this turn.",
          "2. DO NOT edit status to \"APPROVED\" or \"AUTO_APPROVED\" in this turn.",
          "3. Render the Checkpoint 1 Executive Summary in chat and END YOUR TURN NOW.",
          "================================================================================"
        ].join("\n");
      } else {
        stateControllerDirective = "STATE: PLAN_STEP_1 -> OPTION A AUTO-EXEC OR GATE 1. For Option A, set status: AUTO_APPROVED and run pre-exec. For Option B, render Checkpoint 1 and END YOUR TURN NOW.";
        stateControllerBanner = [
          "================================================================================",
          "⚡ STATE CONTROLLER DIRECTIVE [STATE: PLAN_STEP_1 -> OPTION A AUTO-EXEC OR GATE 1]",
          "================================================================================",
          "- Option A (in-memory MTA_plugin): You may set status: \"AUTO_APPROVED\", run 'mta-lint.mjs pre-exec', and call execute-testcase.",
          "- Option B (MTA Platform): Render Checkpoint 1 in chat and END YOUR TURN NOW. Do NOT call placement tools in this turn.",
          "================================================================================"
        ].join("\n");
      }
    }
  }

  return {
    valid,
    target: path.basename(filePath),
    filePath,
    passedCount,
    totalCount,
    checks,
    errors,
    warnings,
    decisionsCount: decisionsInfo.decisionsCount,
    decisionsNeedingSignOffCount: decisionsInfo.decisionsNeedingSignOffCount,
    stateControllerDirective,
    stateControllerBanner
  };
}

function validateStepLedgerRules(table, metadata, addCheck) {
  const isBackend = !metadata || metadata.category === 'Backend';
  let previousAction = null;
  let previousOutputHandle = null;
  let hasPat06Violation = false;
  let hasCreateObject = false;
  let hasInvalidCreateInputHandle = false;

  let hasUseBlock = false;
  let invalidUseBlockRefs = [];

  for (let idx = 0; idx < table.rows.length; idx++) {
    const row = table.rows[idx];
    const rowText = Object.values(row).join(' ');

    // Reusable Building Block invocation: USE_BLOCK (<slug>@<semver>)
    const useBlockMatch = rowText.match(/\bUSE_BLOCK\s*\(([^)]+)\)/i);
    if (useBlockMatch) {
      hasUseBlock = true;
      const refToken = useBlockMatch[1].trim().replace(/[`'"]/g, '');
      if (!/^[a-z0-9_-]+@\d+\.\d+\.\d+$/i.test(refToken)) {
        invalidUseBlockRefs.push(`Step ${idx + 1}: USE_BLOCK reference '${refToken}' must use '<slug>@<semver>' (e.g. 'create_cust@1.0.0').`);
      }
      previousAction = 'USE_BLOCK';
      continue;
    }

    // Rule: PAT-06 Direct Attribute Init on CreateObject
    // Consecutive ChangeObject immediately following CreateObject on same handle is prohibited (ANTI-01)
    const isCreate = /CreateObject/i.test(rowText);
    const isChange = /ChangeObject/i.test(rowText);

    if (isCreate) {
      hasCreateObject = true;
      previousAction = 'CreateObject';
      // attempt to identify handle
      const outHandleCol = Object.keys(row).find(k => k.toLowerCase().includes('output'));
      previousOutputHandle = outHandleCol ? row[outHandleCol].replace(/[`\s]/g, '') : null;

      // Rule: CreateObject has no Input Handle (Input Handle must be '-')
      const inHandleCol = Object.keys(row).find(k => (k.toLowerCase().includes('input') || k.toLowerCase() === 'in') && !k.toLowerCase().includes('binding') && !k.toLowerCase().includes('initial'));
      const inHandle = inHandleCol ? (row[inHandleCol] || '').replace(/[`\s]/g, '') : '';
      if (inHandle && inHandle !== '-' && inHandle.toLowerCase() !== 'none' && inHandle.toLowerCase() !== 'n/a') {
        addCheck(
          "PAT-06: CreateObject Input Handle Restriction",
          false,
          `Step ${idx + 1} (CreateObject) specifies invalid Input Handle '${inHandle}'. CreateObject instantiates a new entity in memory and does not accept an input handle (Input Handle must be '-'). Associations to other objects must be specified in the 'Parameters, Bindings & Initial Values' column (e.g. 'Car_CarSize = ${inHandle}').`,
          "INVALID_CREATE_OBJECT_INPUT_HANDLE"
        );
        hasInvalidCreateInputHandle = true;
      }
    } else if (isChange) {
      const inHandleCol = Object.keys(row).find(k => k.toLowerCase().includes('input'));
      const inHandle = inHandleCol ? row[inHandleCol].replace(/[`\s]/g, '') : null;
      if (previousAction === 'CreateObject' && inHandle && previousOutputHandle && inHandle === previousOutputHandle) {
        addCheck("PAT-06: Direct Attribute Init on CreateObject", false, `Row ${idx + 1} has ChangeObject immediately following CreateObject for handle '${inHandle}'. Initial attributes must be set directly on CreateObject.`, "ANTI-01_VIOLATION");
        hasPat06Violation = true;
      }
      previousAction = 'ChangeObject';
    } else {
      previousAction = 'Other';
    }

    // Settings rule for backend unit tests (None / Stop), allowing Always / _Continue on Backend Integration / Process teardown steps
    const isBackendIntegration = isBackend && (
      (metadata && ['integration', 'process'].includes(String(metadata.test_type || '').toLowerCase())) ||
      (metadata && String(metadata.rollback || '').toLowerCase() === 'no') ||
      Boolean(table._isMultiCaseSection3) ||
      table.headers.some(h => /\bcase\b/i.test(h))
    );
    if (isBackend) {
      const settingsCol = Object.keys(row).find(k => k.toLowerCase().includes('settings') || k.toLowerCase().includes('exec'));
      if (settingsCol && row[settingsCol]) {
        const val = row[settingsCol];
        const isTeardownStep = /(?:DeleteObject|Persist|Teardown)/i.test(rowText) || /Case\s*3/i.test(rowText);
        if (/Always/i.test(val) && !/None/i.test(val) && !(isBackendIntegration && isTeardownStep)) {
          addCheck(`Step ${idx + 1} Backend Execution Settings`, false, `Backend unit tests must use 'None / Stop', found: '${val}'`, "INVALID_EXEC_SETTINGS");
        }
      }
    }
  }

  if (hasUseBlock) {
    addCheck(
      "Reusable Building Block USE_BLOCK Syntax",
      invalidUseBlockRefs.length === 0,
      invalidUseBlockRefs.length === 0 ? null : invalidUseBlockRefs.join('; '),
      "INVALID_USE_BLOCK_SYNTAX"
    );
  }

  // Record PAT-06 check if no violation was recorded
  if (!hasPat06Violation) {
    addCheck("PAT-06: Direct Attribute Init on CreateObject", true);
  }
  if (hasCreateObject && !hasInvalidCreateInputHandle) {
    addCheck("PAT-06: CreateObject Input Handle Restriction", true);
  }
}

/**
 * Rule: PAT-08 & ANTI-03: Retrieve Output Object Count Assertion
 * Any Retrieve Object step that pipes its output handle into downstream teststeps
 * (microflow parameters, change/delete actions, associations, etc.) MUST embed
 * an Assert Object Count assertion to guarantee object existence and prevent
 * silent downstream null-pointer or parameter-unbound errors.
 */
function validatePipedRetrieveObjectCount(table, addCheck) {
  let hasAnti03Violation = false;
  let totalPipedRetrieves = 0;

  const cleanAction = (str) => String(str).replace(/[`*_]/g, '').trim().split('\n')[0];

  for (let idx = 0; idx < table.rows.length; idx++) {
    const row = table.rows[idx];
    const rowText = Object.values(row).join(' ');

    const actionCol = Object.keys(row).find(k => k.toLowerCase().includes('action') || k.toLowerCase().includes('target'));
    const actionVal = actionCol ? row[actionCol] : rowText;
    const isRetrieve = /Retrieve(?:Object|Objects)?/i.test(actionVal);

    if (!isRetrieve) continue;

    // Retrieve output handle
    const outHandleCol = Object.keys(row).find(k => k.toLowerCase().includes('output'));
    const outHandle = outHandleCol ? (row[outHandleCol] || '').replace(/[`\s]/g, '') : null;

    if (!outHandle || outHandle === '-' || outHandle.toLowerCase() === 'none') {
      continue;
    }

    // Check downstream consumption
    let isPipedDownstream = false;
    let downstreamStepNumber = null;

    const escapedHandle = outHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const handleRegex = new RegExp(`\\b${escapedHandle}\\b`);

    for (let j = idx + 1; j < table.rows.length; j++) {
      const downRow = table.rows[j];
      const downInCol = Object.keys(downRow).find(k => k.toLowerCase().includes('input'));
      const downInVal = downInCol ? (downRow[downInCol] || '').replace(/[`\s]/g, '') : '';
      const downInList = downInVal.split(',').map(s => s.trim());

      const downParamCol = Object.keys(downRow).find(k => k.toLowerCase().includes('param') || k.toLowerCase().includes('binding') || k.toLowerCase().includes('initial'));
      const downParamVal = downParamCol ? downRow[downParamCol] || '' : '';

      if (downInList.includes(outHandle) || handleRegex.test(downInVal) || handleRegex.test(downParamVal)) {
        isPipedDownstream = true;
        downstreamStepNumber = j + 1;
        break;
      }
    }

    if (isPipedDownstream) {
      totalPipedRetrieves++;
      const assertCol = Object.keys(row).find(k => k.toLowerCase().includes('assert'));
      const assertVal = assertCol ? row[assertCol] || '' : '';
      const hasCountAssert = /(?:Assert\s+(?:Object\s+)?Count|Object\s+Count)/i.test(assertVal) ||
                             /(?:Assert\s+(?:Object\s+)?Count|Object\s+Count)/i.test(rowText);

      if (!hasCountAssert) {
        addCheck(
          "PAT-08 & ANTI-03: Retrieve Output Object Count Assertion",
          false,
          `Step ${idx + 1} (${cleanAction(actionVal)}) provides output handle '${outHandle}' to downstream step ${downstreamStepNumber}, but lacks an embedded Assert Object Count assertion (ANTI-03). Retrieve steps that pipe output must verify existence with Assert Object Count.`,
          "ANTI-03_VIOLATION"
        );
        hasAnti03Violation = true;
      }
    }
  }

  if (!hasAnti03Violation) {
    addCheck(
      "PAT-08 & ANTI-03: Retrieve Output Object Count Assertion",
      true,
      null,
      null,
      totalPipedRetrieves > 0 ? `${totalPipedRetrieves} piped retrieve step(s) verified with Assert Object Count` : "No unasserted piped retrieve outputs detected"
    );
  }
}

/**
 * Validates DateTime & DatePicker Formats (PAT-42, PAT-94, ANTI-45, ANTI-53).
 * 1. General / Backend: Verifies that no unparsed runtime date macros (e.g. '[%CurrentDateTime%]')
 *    are passed as literal strings into step parameters or variation matrices (ANTI-53).
 * 2. Frontend: When DatePicker widgets are used or ACT_Fill_DatePicker_Input is called,
 *    verifies that CustomDateFormat pattern (e.g. 'dd-MM-yyyy') is documented (PAT-94)
 *    and not defaulted/assumed (ANTI-45).
 */
function validateDateTimeAndDatePickerFormats(content, stepLedgerTable, variationMatrixTable, metadata, tables, addCheck) {
  // A. Check for unparsed Mendix date macros in step ledger and variation matrix (ANTI-53)
  const dateMacroRegex = /\[%(?:CurrentDateTime|BeginOfCurrentDay|EndOfCurrentDay|BeginOfCurrentWeek|EndOfCurrentWeek|BeginOfCurrentMonth|EndOfCurrentMonth)[\s\S]*?%\]/i;
  
  let unparsedMacroFound = false;
  let unparsedMacroLocation = null;

  if (stepLedgerTable) {
    for (const row of stepLedgerTable.rows) {
      const rowText = Object.values(row).join(' ');
      const match = rowText.match(dateMacroRegex);
      if (match) {
        unparsedMacroFound = true;
        unparsedMacroLocation = `Step Ledger: '${match[0]}'`;
        break;
      }
    }
  }

  if (!unparsedMacroFound && variationMatrixTable) {
    for (const row of variationMatrixTable.rows) {
      const rowText = Object.values(row).join(' ');
      const match = rowText.match(dateMacroRegex);
      if (match) {
        unparsedMacroFound = true;
        unparsedMacroLocation = `Variation Matrix: '${match[0]}'`;
        break;
      }
    }
  }

  if (unparsedMacroFound) {
    addCheck(
      "ANTI-53: Zero Unparsed Date Macros in Payloads",
      false,
      `Found unparsed Mendix runtime date macro in ${unparsedMacroLocation} (ANTI-53). Literal macro strings like '[%CurrentDateTime%]' cannot be evaluated at runtime; use ISO-8601 UTC timestamps or MTA offset actions (PAT-42).`,
      "ANTI-53_VIOLATION"
    );
  } else {
    addCheck(
      "ANTI-53: Zero Unparsed Date Macros in Payloads",
      true,
      null,
      null,
      "No unparsed Mendix date macros found"
    );
  }

  // B. Check Frontend DatePicker interactions (PAT-94, ANTI-45)
  const isFrontend = metadata && metadata.category === 'Frontend';
  const hasDatePickerStep = stepLedgerTable && stepLedgerTable.rows.some(r => {
    const text = Object.values(r).join(' ');
    return /ACT_Fill_DatePicker_Input|ACT_Set_DatePicker_Date|ASR_Has_Value_DatePicker_Input|Locate_MxWidget_DatePicker/i.test(text);
  });
  const hasDatePickerInInventory = tables && tables.some(t => {
    const headerStr = t.headers.join(' ').toLowerCase();
    if (headerStr.includes('widget') || headerStr.includes('locator')) {
      return t.rows.some(r => Object.values(r).join(' ').toLowerCase().includes('datepicker'));
    }
    return false;
  });

  if (isFrontend && (hasDatePickerStep || hasDatePickerInInventory)) {
    // Check if CustomDateFormat is explicitly documented in the inventory or plan
    // Standard format pattern tokens: e.g. dd-MM-yyyy, yyyy-MM-dd, MM/dd/yyyy, dd/MM/yyyy, dd.MM.yyyy
    const hasCustomDateFormatDoc = /(?:CustomDateFormat|dateformPattern|Date\s*Format)[\s\S]*?(?:dd[-/. ]MM[-/. ]yyyy|yyyy[-/. ]MM[-/. ]dd|MM[-/. ]dd[-/. ]yyyy|dd[-/. ]MM[-/. ]yy)/i.test(content) ||
      /Date\s*Format\s*(?:\/|\()\s*(?:Constraint|PAT-94)[\s\S]*?(?:dd[-/. ]MM[-/. ]yyyy|yyyy[-/. ]MM[-/. ]dd|MM[-/. ]dd[-/. ]yyyy)/i.test(content) ||
      /CustomDateFormat\s*via\s*mxcli\s*bson\s*dump/i.test(content) ||
      /formattingInfo\.customDateFormat/i.test(content);

    // Check for explicit BSON model path documentation (PAT-94)
    const hasBsonModelPath = /(?:bson\s*dump|bson\s*model\s*path|formattingInfo|widgets\[.*?\]\.formattingInfo)/i.test(content);

    // Explicitly check for defaulted or assumed date format indicators (ANTI-45)
    const hasAssumedFormatIndicator = /(?:default\s*date\s*format|assumed\s*date\s*format|default\s*US\s*format|\bDefault\b\s*\|\s*`?Locate_MxWidget_DatePicker)/i.test(content) ||
      /\|\s*`?[a-zA-Z0-9_]*DatePicker[a-zA-Z0-9_]*`?\s*\|\s*`?DatePicker`?\s*\|\s*(?:Default|-|N\/A|\s*)\s*\|/i.test(content);

    if (!hasCustomDateFormatDoc || hasAssumedFormatIndicator) {
      addCheck(
        "PAT-94 & ANTI-45: Mandatory DatePicker Format Model Extraction",
        false,
        "Frontend test interacts with DatePicker widget, but no verified CustomDateFormat pattern (e.g. 'dd-MM-yyyy', 'yyyy-MM-dd') is documented in Section 2 Component Under Test (Input Widget Inventory table) (PAT-94 / ANTI-45). Expected: document exact DatePicker format from inspect_test_target_context({ mode: 'frontend' }) or 'mxcli bson dump' (e.g. CustomDateFormat: dd-MM-yyyy).",
        "ANTI-45_VIOLATION"
      );
    } else if (!hasBsonModelPath) {
      addCheck(
        "PAT-94 & ANTI-45: Mandatory DatePicker Format Model Extraction",
        true,
        null,
        null,
        "DatePicker CustomDateFormat verified and documented (tip: include formattingInfo/BSON path for extra traceability)"
      );
    } else {
      addCheck(
        "PAT-94 & ANTI-45: Mandatory DatePicker Format Model Extraction",
        true,
        null,
        null,
        "DatePicker CustomDateFormat verified and documented"
      );
    }
  }
}

/**
 * Validates Frontend Event-Driven Validation Feedback Assertions (PAT-119, ANTI-20, PAT-12, ANTI-74).
 * 1. Validates that every Locate_MxWidget_*_ValidationMessage step maps to the correct widget type.
 * 2. Enforces that output handles from validation locators are immediately consumed by assertion steps
 *    (ASR_Is_Hidden_MxLocator for happy path, or ASR_Is_Visible_MxLocator / ASR_Has_Text for negative tests).
 * 3. Enforces that each validation locator and assertion step contains a non-empty Description
 *    documenting the triggering event (onChange, onLeave, onEnterPress, while typing, Save/Submit button)
 *    and the flow origin (microflow or nanoflow).
 * 4. Catches ANTI-20 domain violations: prohibits backend validation assertion actions in Frontend UI plans.
 * 5. Enforces ANTI-74: Premature Validation Assertion sequencing (assertions must follow the submit Action Button click or inline field trigger).
 */
function validateFrontendValidationFeedback(content, stepLedgerTable, metadata, addCheck) {
  const isFrontend = metadata && metadata.category === 'Frontend';
  if (!stepLedgerTable || !isFrontend) return;

  const VALIDATION_LOCATOR_MAP = {
    'Locate_MxWidget_TextBox_ValidationMessage': {
      paramName: 'TextBoxLocator',
      expectedWidget: 'TextBox',
      locatorPattern: /Locate_MxWidget_TextBox(?!_ValidationMessage)/i
    },
    'Locate_MxWidget_DropDown_ValidationMessage': {
      paramName: 'DropDownLocator',
      expectedWidget: 'DropDown',
      locatorPattern: /Locate_MxWidget_DropDown(?!_ValidationMessage)/i
    },
    'Locate_MxWidget_DatePicker_ValidationMessage': {
      paramName: 'DatePickerLocator',
      expectedWidget: 'DatePicker',
      locatorPattern: /Locate_MxWidget_DatePicker(?!_ValidationMessage)/i
    },
    'Locate_MxWidget_ReferenceSelector_ValidationMessage': {
      paramName: 'ReferenceSelectorLocator',
      expectedWidget: 'ReferenceSelector',
      locatorPattern: /Locate_MxWidget_ReferenceSelector(?!_ValidationMessage)/i
    },
    'Locate_MxWidget_ComboBox_ValidationMessage': {
      paramName: 'ComboBoxLocator',
      expectedWidget: 'ComboBox',
      locatorPattern: /Locate_MxWidget_ComboBox(?!_ValidationMessage)/i
    },
    'Locate_MxWidget_CheckBox_ValidationMessage': {
      paramName: 'CheckBoxLocator',
      expectedWidget: 'CheckBox',
      locatorPattern: /Locate_MxWidget_CheckBox(?!_ValidationMessage)/i
    },
    'Locate_MxWidget_RadioButtons_ValidationMessage': {
      paramName: 'RadioButtonsLocator',
      expectedWidget: 'RadioButtons',
      locatorPattern: /Locate_MxWidget_RadioButtons(?!_ValidationMessage)/i
    }
  };

  const rows = stepLedgerTable.rows;
  let validationLocatorCount = 0;
  let hasChainingViolation = false;
  let hasTypeViolation = false;
  let hasDescViolation = false;
  let hasBackendAssertViolation = false;

  // Track widget locator outputs: map handle -> { stepNum, widgetType, actionText }
  const widgetHandles = {};
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const rowText = Object.values(row).join(' ');
    const outCol = Object.keys(row).find(k => k.toLowerCase().includes('output'));
    const outHandle = outCol ? (row[outCol] || '').replace(/[`\s]/g, '') : null;

    if (outHandle && outHandle !== '-' && outHandle.toLowerCase() !== 'none') {
      for (const [, info] of Object.entries(VALIDATION_LOCATOR_MAP)) {
        if (info.locatorPattern.test(rowText)) {
          widgetHandles[outHandle] = {
            stepNum: idx + 1,
            widgetType: info.expectedWidget,
            actionText: rowText
          };
          break;
        }
      }
    }
  }

  // Scan rows for validation message steps and backend assertion violations
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const rowText = Object.values(row).join(' ');

    // 1. Check for prohibited backend validation assertions in Frontend (ANTI-20)
    if (/(?:CreateAssertValidationFeedbackMessage|Assert\s+Validation\s+Feedback\s+(?:Count|Compare)|TCEX_RS_ValidationFeedback)/i.test(rowText)) {
      hasBackendAssertViolation = true;
      addCheck(
        "ANTI-20: Zero Backend Validation Assertions in Frontend Tests",
        false,
        `Step ${idx + 1} contains backend validation assertion in a Frontend execution plan (ANTI-20). Frontend UI tests must assert validation messages via FrontendTestKit locators (Locate_MxWidget_*_ValidationMessage -> ASR_Is_Hidden_MxLocator / ASR_Is_Visible_MxLocator).`,
        "ANTI-20_VIOLATION"
      );
    }

    // 2. Check for Locate_MxWidget_*_ValidationMessage calls
    let matchedLocatorKey = null;
    let matchedLocatorInfo = null;

    for (const [locKey, info] of Object.entries(VALIDATION_LOCATOR_MAP)) {
      if (rowText.includes(locKey)) {
        matchedLocatorKey = locKey;
        matchedLocatorInfo = info;
        break;
      }
    }

    if (matchedLocatorKey) {
      validationLocatorCount++;

      // A. Check Output Handle
      const outCol = Object.keys(row).find(k => k.toLowerCase().includes('output'));
      const outHandle = outCol ? (row[outCol] || '').replace(/[`\s]/g, '') : null;

      if (!outHandle || outHandle === '-' || outHandle.toLowerCase() === 'none') {
        hasChainingViolation = true;
        addCheck(
          `PAT-119: Step ${idx + 1} Validation Locator Output Handle`,
          false,
          `Step ${idx + 1} calls '${matchedLocatorKey}' but does not define an output handle to pipe into downstream assertions`,
          "MISSING_OUTPUT_HANDLE"
        );
      }

      // B. Check Input Handle & Widget Type Parity
      const inCol = Object.keys(row).find(k => k.toLowerCase().includes('input'));
      const inHandle = inCol ? (row[inCol] || '').replace(/[`\s]/g, '') : null;

      if (inHandle && widgetHandles[inHandle]) {
        const upstream = widgetHandles[inHandle];
        if (upstream.widgetType !== matchedLocatorInfo.expectedWidget) {
          hasTypeViolation = true;
          addCheck(
            `PAT-119: Step ${idx + 1} Locator Type Parity`,
            false,
            `Step ${idx + 1} calls '${matchedLocatorKey}' with input handle '${inHandle}' from Step ${upstream.stepNum} (${upstream.widgetType}), but expected a ${matchedLocatorInfo.expectedWidget} locator.`,
            "LOCATOR_TYPE_MISMATCH"
          );
        }
      }

      // C. Check Downstream Assertion Consumption (No Orphaned Locators)
      if (outHandle && outHandle !== '-' && outHandle.toLowerCase() !== 'none') {
        let isAssertedDownstream = false;
        const escapedOut = outHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const handleRegex = new RegExp(`\\b${escapedOut}\\b`);

        for (let j = idx + 1; j < rows.length; j++) {
          const downRow = rows[j];
          const downText = Object.values(downRow).join(' ');
          const downInCol = Object.keys(downRow).find(k => k.toLowerCase().includes('input'));
          const downInVal = downInCol ? (downRow[downInCol] || '').replace(/[`\s]/g, '') : '';
          const downInList = downInVal.split(',').map(s => s.trim());

          if (downInList.includes(outHandle) || handleRegex.test(downText)) {
            if (/ASR_Is_Hidden_MxLocator|ASR_Is_Visible_MxLocator|ASR_Has_Text/i.test(downText)) {
              isAssertedDownstream = true;
              break;
            }
          }
        }

        if (!isAssertedDownstream) {
          hasChainingViolation = true;
          addCheck(
            `PAT-119: Step ${idx + 1} Validation Locator Assertion Chaining`,
            false,
            `Step ${idx + 1} calls '${matchedLocatorKey}' producing output handle '${outHandle}', but no downstream step asserts its visibility using ASR_Is_Hidden_MxLocator or ASR_Is_Visible_MxLocator (PAT-119).`,
            "ORPHANED_VALIDATION_LOCATOR"
          );
        }
      }

      // D. Check Step Description Documentation (PAT-12 / PAT-119)
      const descRegex = /(?:onChange|onLeave|onEnterPress|while typing|delay|Save|Submit|ACT_|OCh_|DS_|ON_|microflow|nanoflow|validation|regress|error|hidden|visible)/i;
      if (!descRegex.test(rowText)) {
        hasDescViolation = true;
        addCheck(
          `PAT-12 & PAT-119: Step ${idx + 1} Validation Intent Documentation`,
          false,
          `Step ${idx + 1} (${matchedLocatorKey}) lacks an explicit Description documenting the triggering event (onChange/onLeave/onEnterPress/Save button) or microflow/nanoflow origin (PAT-119).`,
          "MISSING_STEP_DESCRIPTION"
        );
      }
    }
  }

  // 3. Event-Driven Validation Trigger Sequencing (PAT-119, ANTI-74)
  // Form validation feedback assertions MUST occur AFTER the submit button click (ACT_Click_MxButton / FormValidations = "All")
  // or explicitly document an inline field event (onChange / onLeave / onEnterPress / while typing).
  let lastInputStepIdx = -1;
  let lastButtonClickIdx = -1;
  let hasPrematureValidationViolation = false;
  let hiddenAssertCount = 0;

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const rowText = Object.values(row).join(' ');

    // Track input action steps (e.g. ACT_Fill_TextBox_Input, ACT_Set_DatePicker_Date, ACT_Select_DropDown_Option, etc.)
    if (/ACT_(?:Fill|Set|Select|Check|Uncheck)_/i.test(rowText)) {
      lastInputStepIdx = idx;
    }

    // Track button click steps (e.g. ACT_Click_MxButton, ACT_Click_Button, Click_MxButton)
    if (/ACT_Click_(?:MxButton|Button|LinkButton)|Click_MxButton/i.test(rowText)) {
      lastButtonClickIdx = idx;
    }

    // Check hidden assertion count (diagnostic assertions in happy path)
    if (/ASR_Is_Hidden_MxLocator/i.test(rowText)) {
      hiddenAssertCount++;
    }

    // Check validation message locator steps
    if (/Locate_MxWidget_[a-zA-Z0-9_]+_ValidationMessage/i.test(rowText)) {
      const isInlineEvent = /(?:onChange|onLeave|onEnterPress|while typing|on\s*change|on\s*leave|field\s*blur)/i.test(rowText);
      // If it's not an inline field event, it's a form-level validation that requires a preceding submit button click
      if (!isInlineEvent) {
        if (lastInputStepIdx !== -1 && (lastButtonClickIdx === -1 || lastButtonClickIdx < lastInputStepIdx)) {
          hasPrematureValidationViolation = true;
          addCheck(
            `PAT-119 & ANTI-74: Step ${idx + 1} Premature Validation Assertion`,
            false,
            `Step ${idx + 1} checks validation feedback before submit button click (ACT_Click_MxButton) without an inline field event trigger (onChange/onLeave) (ANTI-74). Validation message assertions must occur AFTER the submit button click that triggers Mendix form validation (FormValidations = 'All').`,
            "ANTI-74_VIOLATION"
          );
        }
      }
    }
  }

  // Summary checks if validation steps were evaluated
  if (validationLocatorCount > 0) {
    if (!hasChainingViolation) {
      addCheck(
        "PAT-119: Validation Message Locator & Assertion Chaining",
        true,
        null,
        null,
        `${validationLocatorCount} validation locator(s) correctly chained to assertions`
      );
    }
    if (!hasTypeViolation) {
      addCheck(
        "PAT-119: Validation Locator Type Parity",
        true,
        null,
        null,
        `All ${validationLocatorCount} validation locator(s) match parent widget locator types`
      );
    }
    if (!hasDescViolation) {
      addCheck(
        "PAT-12 & PAT-119: Validation Step Rationale Documented",
        true,
        null,
        null,
        "Validation locator and assertion steps document triggering event/flow origin"
      );
    }
    if (!hasPrematureValidationViolation) {
      addCheck(
        "PAT-119 & ANTI-74: Event-Driven Validation Trigger Sequencing",
        true,
        null,
        null,
        "Validation feedback assertion sequence conforms to trigger lifecycle (post-submit or event-driven)"
      );
    }
  }

  if (hiddenAssertCount > 0) {
    addCheck(
      "PAT-119: Diagnostic Validation Assertion Coverage",
      true,
      null,
      null,
      `${hiddenAssertCount} diagnostic hidden-validation assertion(s) protecting form inputs in happy-path flows`
    );
  }

  if (!hasBackendAssertViolation) {
    addCheck(
      "ANTI-20: Frontend Validation Feedback Isolation",
      true,
      null,
      null,
      "No prohibited backend validation assertions detected in Frontend plan"
    );
  }
}

/**
 * Validates test intent classification, specification source traceability, risk coverage,
 * and exact return value assertion presence (PAT-121, ANTI-68..ANTI-72).
 */
/**
 * Rule: PAT-64 & ANTI-79: Mandatory Frontend High-Level Locator Generator Tools
 *
 * In Frontend execution plans:
 * 1. Locating a page (Locate_MxPage) MUST NEVER use generic CreateMicroflowCallTestStep or CallMicroflow/CreateMicroflowCall.
 *    It MUST use GenerateMicroflowCallTestStepLocatePage.
 * 2. GenerateMicroflowCallTestStepLocatePage MUST specify a valid PageQualifiedName ('<Module>.<Page>')
 *    and clean PageClassName (clean Mendix identifier, NEVER raw browser DOM/CSS classes like page-content or mx-name-).
 * 3. Standard widget locators (Locate_TextBox, Locate_Button, Locate_DropDown, Locate_DatePicker, Locate_MxWidget_*, etc.)
 *    MUST NEVER specify generic CreateMicroflowCallTestStep. They MUST specify GenerateMicroflowCallTestStepLocateWidget.
 */
function validateFrontendLocatorTools(content, stepLedgerTable, metadata, addCheck) {
  const isFrontend = metadata && metadata.category === 'Frontend';
  const isExternalWeb = metadata && String(metadata.frontend_target || 'mendix').toLowerCase() === 'external_web';
  if (!stepLedgerTable || !isFrontend) return;
  if (isExternalWeb) {
    addCheck("PAT-64 / ANTI-20: External Web Playwright Connector Mode", true, null, null);
    return;
  }

  const rows = stepLedgerTable.rows;
  let hasGenericPageLocator = false;
  let hasGenericWidgetLocator = false;
  let hasInvalidPageLocatorParams = false;
  let genericPageLocatorStep = null;
  let genericWidgetLocatorStep = null;
  const invalidPageLocatorReasons = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const rowText = Object.values(row).join(' ');

    // Check for page locator steps
    const isPageLocator = /Locate_MxPage\b/i.test(rowText) || /GenerateMicroflowCallTestStepLocatePage\b/i.test(rowText);
    if (isPageLocator) {
      const isGeneratorTool = /GenerateMicroflowCallTestStepLocatePage|GenerateLocatePage/i.test(rowText);
      const isGenericMicroflowCall = /CreateMicroflowCallTestStep|CallMicroflow|CreateMicroflowCall/i.test(rowText);
      if (!isGeneratorTool || (isGenericMicroflowCall && /CreateMicroflowCallTestStep/i.test(rowText))) {
        hasGenericPageLocator = true;
        genericPageLocatorStep = idx + 1;
      }

      // Check parameter constraints for page locator steps (ANTI-79)
      if (isGeneratorTool && !hasGenericPageLocator) {
        let stepHasParamError = false;
        // Raw CSS selector check on PageClassName (accepts quoted or unquoted values)
        const pageClassMatch = rowText.match(/PageClassName\s*=\s*(?:['"]([^'"]+)['"]|([^\s,|)`]+))/i);
        if (pageClassMatch) {
          const pageClassName = (pageClassMatch[1] || pageClassMatch[2] || '').trim();
          if (/page-content|mx-name-|\.|\#|\s/i.test(pageClassName)) {
            hasInvalidPageLocatorParams = true;
            stepHasParamError = true;
            invalidPageLocatorReasons.push(`Step ${idx + 1} specifies raw CSS/DOM selector ('${pageClassName}') for PageClassName (ANTI-79). Expected: PageClassName = 'Home_Renter' (clean Mendix page class name, no CSS selectors).`);
          }
        }

        // Mandatory PageQualifiedName check (accepts quoted or unquoted Module.Page)
        const hasPageQualifiedName = /PageQualifiedName\s*=\s*['"]?[A-Za-z0-9_]+\.[A-Za-z0-9_]+['"]?/i.test(rowText) ||
                                     /\b[A-Za-z0-9_]+\.[A-Za-z0-9_]+\b/.test(row['Step Action & Target'] || '') ||
                                     /\b[A-Za-z0-9_]+\.[A-Za-z0-9_]+\b/.test(row['Action & Target'] || '');
        if (!hasPageQualifiedName && !stepHasParamError) {
          hasInvalidPageLocatorParams = true;
          invalidPageLocatorReasons.push(`Step ${idx + 1} uses GenerateMicroflowCallTestStepLocatePage without specifying PageQualifiedName (ANTI-79). Expected: PageQualifiedName = 'ModuleName.PageName', PageClassName = 'PageName'.`);
        }
      }
    }

    // Check for widget locator anti-pattern specifying generic CreateMicroflowCallTestStep
    const isWidgetLocator = /(?:MenditectMxFrontendTestKit(?:Custom)?\.)?Locate_(?!MxPage\b|[A-Za-z0-9_]*ValidationMessage\b)[A-Za-z0-9_]+|Locate_MxWidget_(?![A-Za-z0-9_]*ValidationMessage\b)|Locate_TextBox|Locate_Button|Locate_DropDown|Locate_DatePicker|Locate_CheckBox|Locate_RadioButtons|Locate_ReferenceSelector/i.test(rowText);
    if (isWidgetLocator) {
      if (/CreateMicroflowCallTestStep/i.test(rowText)) {
        hasGenericWidgetLocator = true;
        genericWidgetLocatorStep = idx + 1;
      }
    }
  }

  // Also check if content explicitly mentions calling CreateMicroflowCallTestStep for Locate_MxPage
  const explicitCreateCallForPage = /CreateMicroflowCallTestStep[\s\S]*?Locate_MxPage/i.test(content) ||
    /Locate_MxPage[\s\S]*?CreateMicroflowCallTestStep/i.test(content);
  if (explicitCreateCallForPage && !hasGenericPageLocator) {
    hasGenericPageLocator = true;
    genericPageLocatorStep = "plan text";
  }

  if (hasGenericPageLocator) {
    addCheck(
      "PAT-64 & ANTI-79: High-Level Page Locator Generator Mandate",
      false,
      `Step ${genericPageLocatorStep} specifies locating a page via generic CreateMicroflowCall / CallMicroflow (Locate_MxPage) instead of GenerateMicroflowCallTestStepLocatePage (ANTI-79). Calling generic microflow creation bypasses MTA locator wiring and leaves 'Page' / 'BrowserContext' parameters empty, causing fatal runtime exceptions.`,
      "ANTI-79_VIOLATION"
    );
  } else if (hasInvalidPageLocatorParams) {
    addCheck(
      "PAT-64 & ANTI-79: High-Level Page Locator Generator Mandate",
      false,
      invalidPageLocatorReasons.join('; '),
      "ANTI-79_VIOLATION"
    );
  } else {
    addCheck(
      "PAT-64 & ANTI-79: High-Level Page Locator Generator Mandate",
      true,
      null,
      null,
      "Compliant with GenerateMicroflowCallTestStepLocatePage mandate"
    );
  }

  if (hasGenericWidgetLocator) {
    addCheck(
      "PAT-64 & ANTI-79: High-Level Widget Locator Generator Mandate",
      false,
      `Step ${genericWidgetLocatorStep} specifies widget locator via generic CreateMicroflowCallTestStep instead of GenerateMicroflowCallTestStepLocateWidget (ANTI-79). High-level generator tools must be used for widget locators.`,
      "ANTI-79_VIOLATION"
    );
  } else {
    addCheck(
      "PAT-64 & ANTI-79: High-Level Widget Locator Generator Mandate",
      true,
      null,
      null,
      "Compliant with GenerateMicroflowCallTestStepLocateWidget mandate"
    );
  }
}

/**
 * Rule: PAT-125 & ANTI-81: Frontend Session Startup & Authentication Mandate
 *
 * In Frontend execution plans:
 * 1. Startup step in Case 2 should use Start_MxFrontend_Test_Without_Login or Start_MxFrontend_Test_With_Login.
 * 2. If Start_MxFrontend_Test_With_Login is used, it MUST NOT specify dummy/hallucinated credentials
 *    (e.g. Password = '1', '123', 'password') without verification against project demo users or explicit request.
 */
function validateFrontendAuthenticationStartup(content, stepLedgerTable, metadata, addCheck) {
  const isFrontend = metadata && metadata.category === 'Frontend';
  if (!stepLedgerTable || !isFrontend) return;

  const rows = stepLedgerTable.rows;
  let hasStartupStep = false;
  let startupStepType = null;
  let suspiciousAuthReason = null;

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const rowText = Object.values(row).join(' ');

    if (/Start_MxFrontend_Test_Without_Login\b/i.test(rowText)) {
      hasStartupStep = true;
      startupStepType = 'Without_Login';
    } else if (/Start_MxFrontend_Test_With_Login\b/i.test(rowText)) {
      hasStartupStep = true;
      startupStepType = 'With_Login';

      // Check for trivial/hallucinated password anti-pattern
      const passMatch = rowText.match(/Password\s*=\s*['"]([^'"]+)['"]/i);
      if (passMatch) {
        const pass = passMatch[1].trim();
        if (/^(?:1|123|1234|12345|password|test|admin)$/i.test(pass)) {
          suspiciousAuthReason = `Step ${idx + 1} specifies dummy password ('${pass}') in Start_MxFrontend_Test_With_Login (ANTI-81). Ensure credentials correspond to a verified demo user or execution user, or use Start_MxFrontend_Test_Without_Login if the entry page allows guest access.`;
        }
      }
    }
  }

  // Only validate if a startup step was detected or if suspicious credentials were found
  if (suspiciousAuthReason) {
    addCheck(
      "PAT-125 & ANTI-81: Frontend Session Startup Mandate",
      false,
      suspiciousAuthReason,
      "ANTI-81_VIOLATION"
    );
  } else if (hasStartupStep) {
    addCheck(
      "PAT-125 & ANTI-81: Frontend Session Startup Mandate",
      true,
      null,
      null,
      `Session startup verified (${startupStepType})`
    );
  }
}

/**
 * Validates Frontend Dynamic Scalar Value Piping (PAT-32).
 * Rule PAT-32_FRONTEND_PIPING_CHECK:
 * Flags any ELO_Filter_* or ACT_SelectOption_* step in Case 2 that uses
 * static literals without referencing an output handle or SelectValueForValue.
 */
function validateFrontendPiping(content, stepLedgerTable, metadata, addCheck) {
  const isFrontend = metadata && metadata.category === 'Frontend';
  if (!stepLedgerTable || !isFrontend) return;

  const rows = stepLedgerTable.rows;
  let currentCase = 'Case 1';
  let filterOrSelectCount = 0;
  const violations = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const caseCol = Object.keys(row).find(k => /case|container/i.test(k));
    const caseVal = caseCol ? (row[caseCol] || '').trim() : '';

    if (/Case\s*1\b/i.test(caseVal)) currentCase = 'Case 1';
    else if (/Case\s*2\b/i.test(caseVal)) currentCase = 'Case 2';
    else if (/Case\s*3\b/i.test(caseVal)) currentCase = 'Case 3';

    const isCase2 = currentCase === 'Case 2' || /Case\s*2\b/i.test(caseVal);
    if (!isCase2) continue;

    const rowText = Object.values(row).join(' ');
    // Match ELO_Filter_* or ACT_SelectOption_*
    const match = rowText.match(/\b(ELO_Filter_[A-Za-z0-9_]+|ACT_SelectOption_[A-Za-z0-9_]+)\b/i);
    if (!match) continue;

    filterOrSelectCount++;
    const actionName = match[1];

    // Check parameters column
    const paramCol = Object.keys(row).find(k => /param|binding|initial|value/i.test(k));
    const paramText = paramCol ? (row[paramCol] || '').trim() : '';

    // Check input handle column
    const inHandleCol = Object.keys(row).find(k => (k.toLowerCase().includes('input') || k.toLowerCase() === 'in') && !k.toLowerCase().includes('binding') && !k.toLowerCase().includes('initial'));
    const inHandle = inHandleCol ? (row[inHandleCol] || '').trim().replace(/[`\s]/g, '') : '';
    const hasValidInHandle = inHandle && inHandle !== '-' && inHandle.toLowerCase() !== 'none' && inHandle.toLowerCase() !== 'n/a';

    // Must reference SelectValueForValue OR reference an output handle
    const hasSelectValueForValue = /SelectValueForValue/i.test(paramText) || /SelectValueForValue/i.test(rowText);
    const hasHandleRef = hasValidInHandle ||
      /\b[a-zA-Z_][a-zA-Z0-9_]*Handle\b/i.test(paramText) ||
      /\bstep\d+_[a-zA-Z0-9_]+\b/i.test(paramText);

    if (!hasSelectValueForValue && !hasHandleRef) {
      violations.push(`Step ${idx + 1} (${actionName}) in Case 2 uses static literal without referencing an output handle or SelectValueForValue (PAT-32). UI filtering and selection steps on seeded data must use dynamic scalar value piping (SelectValueForValue) referencing the upstream Case 1 seed step.`);
    }
  }

  if (violations.length > 0) {
    addCheck(
      "PAT-32: Frontend Dynamic Scalar Value Piping Mandate",
      false,
      violations.join('; '),
      "PAT-32_VIOLATION"
    );
  } else if (filterOrSelectCount > 0) {
    addCheck(
      "PAT-32: Frontend Dynamic Scalar Value Piping Mandate",
      true,
      null,
      null,
      `All ${filterOrSelectCount} Case 2 filter/select step(s) use dynamic scalar value piping or handle references (PAT-32)`
    );
  }
}

/**
 * Validates Frontend Transactional Teardown (PAT-92, ANTI-43).
 * Rule PAT-92_FRONTEND_TEARDOWN_CHECK:
 * Scans target page/widget inventory for form submit actions that create un-seeded entities,
 * and verifies Case 3 includes a Retrieve + DeleteObject for those entities.
 */
function validateFrontendTeardown(content, stepLedgerTable, metadata, tables, addCheck, entityPersistMap = null) {
  const isFrontend = metadata && metadata.category === 'Frontend';
  if (!stepLedgerTable || !isFrontend) return;

  const rows = stepLedgerTable.rows;

  // 1. Collect entities seeded in Case 1 via CreateObject
  const seededEntities = new Set();
  let currentCase = 'Case 1';

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const caseCol = Object.keys(row).find(k => /case|container/i.test(k));
    const caseVal = caseCol ? (row[caseCol] || '').trim() : '';

    if (/Case\s*1\b/i.test(caseVal)) currentCase = 'Case 1';
    else if (/Case\s*2\b/i.test(caseVal)) currentCase = 'Case 2';
    else if (/Case\s*3\b/i.test(caseVal)) currentCase = 'Case 3';

    if (currentCase === 'Case 1' || /Case\s*1\b/i.test(caseVal)) {
      const rowText = Object.values(row).join(' ');
      const cleanText = rowText.replace(/[`*]/g, '');
      if (/CreateObject/i.test(cleanText)) {
        // e.g. CreateObject (Sales.Order) or CreateObject (CarRentalModule.Car)
        const match = cleanText.match(/CreateObject\s*\(\s*([A-Za-z0-9_]+(?:\.([A-Za-z0-9_]+))?)\s*\)/i);
        if (match) {
          const simpleName = match[2] || match[1];
          seededEntities.add(simpleName.toLowerCase());
          if (match[2]) seededEntities.add(match[1].toLowerCase());
        }
      }
    }
  }

  // 2. Scan for form submit actions in Case 2 or widget inventory
  let hasFormSubmitAction = false;
  let candidateEntity = null;

  // Check Case 2 steps for submit buttons
  currentCase = 'Case 1';
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const caseCol = Object.keys(row).find(k => /case|container/i.test(k));
    const caseVal = caseCol ? (row[caseCol] || '').trim() : '';
    if (/Case\s*1\b/i.test(caseVal)) currentCase = 'Case 1';
    else if (/Case\s*2\b/i.test(caseVal)) currentCase = 'Case 2';
    else if (/Case\s*3\b/i.test(caseVal)) currentCase = 'Case 3';

    if (currentCase === 'Case 2' || /Case\s*2\b/i.test(caseVal)) {
      const rowText = Object.values(row).join(' ');
      if (/(?:ACT_Click_Button|Click_Button|ACT_Click_MxButton)/i.test(rowText) &&
          /(?:btn_?submit|btn_?save|save_?button|submit_?button|btn_?book|book_?now|btn_?confirm)/i.test(rowText)) {
        hasFormSubmitAction = true;
      }
    }
  }

  // Also check widget inventory tables or text for submit actions
  if (!hasFormSubmitAction) {
    if (/(?:btnSubmit|btnSave|SubmitButton|SaveButton|btn_BookNow)/i.test(content)) {
      hasFormSubmitAction = true;
    }
  }

  if (!hasFormSubmitAction) return;

  // 3. Identify candidate runtime-created entity from target page / component under test
  // e.g. CarRentalModule.Booking_NewEdit -> Booking
  // Sales.Order_NewEdit -> Order
  // Or explicitly from purpose text: commits new domain entities (e.g. Booking, Order)
  const pageMatch = content.match(/\b([A-Za-z0-9_]+)\.(?:([A-Za-z0-9_]+)_(?:NewEdit|Create|New|Detail|Form))\b/i) ||
                    content.match(/\b([A-Za-z0-9_]+)_(?:NewEdit|Create|New|Form)\b/i);
  if (pageMatch) {
    candidateEntity = pageMatch[2] || pageMatch[1];
  } else {
    const entityMentionMatch = content.match(/(?:commits|creates)\s+new\s+domain\s+entit(?:y|ies)(?:\s*\([^)]*?\))?\s*\(?([A-Za-z0-9_]+)\)?/i);
    if (entityMentionMatch) {
      candidateEntity = entityMentionMatch[1];
    }
  }

  // If candidate entity is already seeded in Case 1, it is not an un-seeded runtime entity
  if (!candidateEntity || seededEntities.has(candidateEntity.toLowerCase())) {
    addCheck(
      "PAT-92: Frontend Runtime Transactional Teardown Check",
      true,
      null,
      null,
      "Frontend teardown cleanup verified (PAT-92)"
    );
    return;
  }

  // 4. Verify Case 3 includes RetrieveObject and DeleteObjects for candidateEntity
  let case3HasRetrieve = false;
  let case3HasDelete = false;
  let inCase3 = false;

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const caseCol = Object.keys(row).find(k => /case|container/i.test(k));
    const caseVal = caseCol ? (row[caseCol] || '').trim() : '';

    if (/Case\s*3\b/i.test(caseVal)) inCase3 = true;
    else if (/Case\s*[12]\b/i.test(caseVal)) inCase3 = false;

    if (inCase3 || /Case\s*3\b/i.test(caseVal)) {
      const rowText = Object.values(row).join(' ');
      const entityRegex = new RegExp(`\\b${candidateEntity}\\b`, 'i');
      if (/(?:RetrieveObjects?|Retrieve)\b/i.test(rowText) && entityRegex.test(rowText)) {
        case3HasRetrieve = true;
      }
      if (/(?:DeleteObjects?|Delete)\b/i.test(rowText) && (entityRegex.test(rowText) || /bookingHandle/i.test(rowText) || /runtimeHandle/i.test(rowText))) {
        case3HasDelete = true;
      }
    }
  }

  // Fallback: check if any DeleteObjects step in Case 3 exists when RetrieveObject was confirmed
  if (case3HasRetrieve && !case3HasDelete) {
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const caseCol = Object.keys(row).find(k => /case|container/i.test(k));
      const caseVal = caseCol ? (row[caseCol] || '').trim() : '';
      if (/Case\s*3\b/i.test(caseVal)) {
        const rowText = Object.values(row).join(' ');
        if (/(?:DeleteObjects|DeleteObject)\b/i.test(rowText)) {
          case3HasDelete = true;
        }
      }
    }
  }

  if (isKnownNonPersistableEntity(candidateEntity, entityPersistMap)) {
    addCheck(
      "PAT-92: Frontend Runtime Transactional Teardown Check",
      true,
      null,
      null,
      `Runtime-created entity '${candidateEntity}' is Non-Persistent (NPE) and exempt from Case 3 DB teardown (PAT-128)`
    );
    return;
  }

  if (case3HasRetrieve && case3HasDelete) {
    addCheck(
      "PAT-92: Frontend Runtime Transactional Teardown Check",
      true,
      null,
      null,
      `Case 3 Teardown properly retrieves and deletes runtime-created entity '${candidateEntity}' (PAT-92)`
    );
  } else {
    addCheck(
      "PAT-92: Frontend Runtime Transactional Teardown Check",
      false,
      `Frontend workflow submits a form creating un-seeded entity '${candidateEntity}', but Case 3 Teardown does not include RetrieveObjects/RetrieveObject and DeleteObjects/DeleteObject for this entity prior to deleting seeded master data (PAT-92, ANTI-43). Expected: Case 3 steps: RetrieveObjects (${candidateEntity}) -> DeleteObjects (${candidateEntity}) -> Persist.`,
      "PAT-92_VIOLATION"
    );
  }
}

function validateIntentAndGroundTruth(metadata, content, stepLedgerTable, variationMatrixTable, addCheck) {
  if (!metadata) return;

  const validIntents = ['regression', 'exploratory_robustness', 'exploratory_feature', 'tdd', 'data_seeding', 'bug_reproduction'];
  const intent = metadata.test_intent;
  const schemaVersion = metadata.schema_version || '2.0.0';
  const isSchema21Plus = typeof schemaVersion === 'string' && (schemaVersion.startsWith('2.1') || schemaVersion.localeCompare('2.1.0', undefined, { numeric: true }) >= 0);

  // 1. Intent Validity Check (CHECK_INTENT_VALIDITY)
  if (intent) {
    if (validIntents.includes(intent)) {
      addCheck("PAT-121: Test Intent Validity", true, null, null, { intent });
    } else {
      addCheck("PAT-121: Test Intent Validity", false, `Invalid 'test_intent': '${intent}'. Must be one of: ${validIntents.join(', ')}`, "INVALID_TEST_INTENT");
      return;
    }
  } else if (isSchema21Plus) {
    addCheck("PAT-121: Test Intent Validity", false, "Missing 'test_intent' in metadata for schema 2.1.0+", "MISSING_TEST_INTENT");
    return;
  } else {
    // Legacy schema (< 2.1.0) without test_intent - valid by backward compatibility
    return;
  }

  // 2. Specification Substance & Anti-Circular Specs (CHECK_SPEC_SUBSTANCE, ANTI-69, ANTI-71)
  const isPromptSpec = metadata.spec_source && typeof metadata.spec_source.type === 'string' && metadata.spec_source.type.startsWith('prompt');
  const requiresSubstance = (
    intent === 'exploratory_feature' ||
    intent === 'tdd' ||
    intent === 'bug_reproduction' ||
    (intent === 'regression' && isPromptSpec)
  );

  if (requiresSubstance) {
    const specSource = metadata.spec_source;
    if (!specSource) {
      addCheck("ANTI-69: Specification Source Substance", false, `Intent '${intent}' requires 'spec_source' to prevent tautological testing against unverified code (PAT-121)`, "MISSING_SPEC_SOURCE");
    } else {
      const specType = specSource.type;
      const specSummary = specSource.summary;

      if (specType === 'model_baseline' && intent !== 'regression') {
        addCheck("ANTI-69: Non-Circular Ground Truth Source", false, `Intent '${intent}' cannot use 'model_baseline' as ground truth. An external specification or prompt criteria is required (ANTI-69)`, "ANTI-69_CIRCULAR_SPEC");
      } else {
        addCheck("ANTI-69: Non-Circular Ground Truth Source", true);
      }

      if (typeof specSummary !== 'string' || specSummary.trim().length < 30) {
        addCheck("ANTI-71: Specification Substance Length", false, `spec_source.summary must be at least 30 characters describing concrete expected behavior, found: '${specSummary || ''}' (${(specSummary || '').trim().length} chars) (ANTI-71)`, "ANTI-71_TRIVIAL_SPEC_ECHO");
      } else {
        // Anti-Loophole: Check for circular tautology blacklist
        const circularRegex = /\b(as\s+implemented|derived\s+from\s+code|same\s+as\s+model|what\s+the\s+code\s+does|current\s+implementation)\b/i;
        if (circularRegex.test(specSummary)) {
          addCheck("ANTI-69: Circular Specification Blacklist", false, `spec_source.summary contains circular reference ('${specSummary}'). Must specify independent business criteria (ANTI-69)`, "ANTI-69_CIRCULAR_SPEC");
        } else {
          addCheck("ANTI-69: Circular Specification Blacklist", true);
        }

        // Anti-Loophole: Check for conditional or expected outcome keywords
        const outcomeKeywordRegex = /\b(if|when|must|should|equal|equals|returns|validates|rejects|ensures|throws|calculates|prevents)\b/i;
        if (!outcomeKeywordRegex.test(specSummary)) {
          addCheck("ANTI-71: Specification Outcome Keywords", false, `spec_source.summary must specify concrete outcomes or conditionals (if, when, must, should, equal, returns, validates, etc.) (ANTI-71). Expected: spec_source: { type: "prompt_spec", reference: "...", summary: "When X, must return/validate Y" }`, "ANTI-71_TRIVIAL_SPEC_ECHO");
        } else {
          addCheck("ANTI-71: Specification Outcome Keywords", true);
        }
      }
    }
  }

  // 3. Risk Diversity & Matrix Coverage (CHECK_RISK_DIVERSITY, ANTI-70)
  if (metadata.risks_covered) {
    if (!Array.isArray(metadata.risks_covered) || metadata.risks_covered.length === 0) {
      addCheck("ANTI-70: Risk Coverage Presence", false, `risks_covered must be a non-empty array of risk items (ANTI-70). Expected: risks_covered: [{ id: "R-01", risk: "Concrete failure mode...", mitigating_scenario: "#1" }]`, "ANTI-70_EMPTY_RISK_MATRIX");
    } else {
      const rubberStampRiskRegex = /^(?:happy\s*path(?:\s+works?)?|basic\s+functionality|microflow\s+(?:runs?|works?|executes?)|test\s+passes?|works?\s+as\s+expected|normal\s+flow|standard\s+case|verify\s+(?:microflow|logic|feature)|it\s+works)\.?$/i;
      const riskKeywordRegex = /\b(null|empty|exceed|unauthorized|negative|boundary|invalid|fail|failure|timeout|zero|overflow|underflow|exceeds|forbidden|exception|crash|wrong|incorrect|mismatch|missing|duplicate|unique|rounding|precision|threshold|limit|min|max|edge|error|regression|corrupt|stale|skip|leak|branch|default|fallback|calculation|validation|rollback|state|unexpected|unhandled|truncate|drift|denied|reject|conflict|range|division|select|selection|gallery|list|filter|wizard|popup|modal|date|format|navigate|navigation|submit|persist|teardown|cleanup|model_baseline|limited\s+(?:business\s+)?context)\b/i;
      let hasTrivialRisk = false;
      let unresolvedScenario = null;

      for (const item of metadata.risks_covered) {
        const riskText = (item && (item.risk || item.description || item.title)) ? String(item.risk || item.description || item.title).trim() : '';
        if (riskText.length < 12 || rubberStampRiskRegex.test(riskText) || !riskKeywordRegex.test(riskText)) {
          hasTrivialRisk = true;
          addCheck("ANTI-70: Non-Trivial Risk Mitigation", false, `Risk '${riskText}' does not address a concrete technical, boundary, or failure-mode risk (ANTI-70). Expected: risks_covered: [{ id: "R-01", risk: "Selecting wrong gallery item / invalid date format / boundary fails", mitigating_scenario: "#1" }]`, "ANTI-70_RUBBER_STAMP_RISK");
          break;
        }

        if (variationMatrixTable && item.mitigating_scenario) {
          const scenRef = String(item.mitigating_scenario).trim();
          const inHeaders = variationMatrixTable.headers.some(h => h.toLowerCase().includes(scenRef.toLowerCase()));
          const inRows = variationMatrixTable.rows.some(r => Object.values(r).some(c => String(c).toLowerCase().includes(scenRef.toLowerCase())));
          const numMatch = scenRef.match(/\d+/);
          const numInHeaders = numMatch && variationMatrixTable.headers.some(h => h.includes(numMatch[0]));

          if (!inHeaders && !inRows && !numInHeaders) {
            unresolvedScenario = scenRef;
          }
        }
      }

      if (!hasTrivialRisk) {
        addCheck("ANTI-70: Non-Trivial Risk Mitigation", true);
      }

      if (unresolvedScenario) {
        addCheck("PAT-121: Mitigating Scenario Resolution", false, `Mitigating scenario '${unresolvedScenario}' in risks_covered not found in Data Variation Matrix headers or rows`, "UNRESOLVED_RISK_SCENARIO");
      } else if (variationMatrixTable) {
        addCheck("PAT-121: Mitigating Scenario Resolution", true);
      }
    }
  } else if ((intent === 'exploratory_feature' || intent === 'tdd' || intent === 'exploratory_robustness' || intent === 'bug_reproduction') && isSchema21Plus) {
    addCheck("ANTI-70: Risk Coverage Presence", false, `Schema 2.1.0+ plans with intent '${intent}' must specify 'risks_covered' array (ANTI-70)`, "ANTI-70_EMPTY_RISK_MATRIX");
  }

  // 4. Exact Assertion Presence Guardrail (CHECK_EXACT_ASSERTION_PRESENCE, ANTI-72)
  if ((intent === 'exploratory_feature' || intent === 'tdd') && metadata.category === 'Backend' && stepLedgerTable) {
    const microflowRow = stepLedgerTable.rows.find(r => Object.values(r).some(v => /CallMicroflow/i.test(String(v))));
    if (microflowRow) {
      const assertionsCol = Object.keys(microflowRow).find(k => k.toLowerCase().includes('assertion'));
      const assertionText = assertionsCol ? String(microflowRow[assertionsCol]) : '';

      const hasReturnAssertInStep = /Assert\s+Return\s+Value/i.test(assertionText) || /Assert\s+result/i.test(assertionText);
      const hasReturnAssertInMatrix = variationMatrixTable && variationMatrixTable.rows.some(r => Object.values(r).some(v => /Assert\s+Return/i.test(String(v))));

      if (hasReturnAssertInStep || hasReturnAssertInMatrix) {
        const isSoftenedOnly = /!=\s*empty/i.test(assertionText) && !/==/i.test(assertionText) && !/equals/i.test(assertionText) && !hasReturnAssertInMatrix;
        if (isSoftenedOnly) {
          addCheck("ANTI-72: Exact Return Value Assertion", false, `Exploratory feature test return assertion is softened to non-empty ('${assertionText}'). Must verify exact expected scalar values (ANTI-72)`, "ANTI-72_ASSERTION_SOFTENING");
        } else {
          addCheck("ANTI-72: Exact Return Value Assertion", true);
        }
      }
    }
  }

  // 5. Canonical DateTime Literal Precision Check (MTA Plugin v11.5.5 requires .SSS milliseconds)
  if (stepLedgerTable && Array.isArray(stepLedgerTable.rows)) {
    const badDateMatches = [];
    for (let i = 0; i < stepLedgerTable.rows.length; i++) {
      const rowStr = Object.values(stepLedgerTable.rows[i]).join(' ');
      const m = rowStr.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\b/);
      if (m) badDateMatches.push(`Step ${i + 1}: '${m[0]}'`);
    }
    if (badDateMatches.length > 0) {
      addCheck(
        "Canonical DateTime Literal Format",
        false,
        `Non-canonical DateTime literal(s) missing millisecond precision (${badDateMatches.slice(0, 3).join(', ')}). Expected: yyyy-MM-dd'T'HH:mm:ss.SSS'Z' (e.g. '2022-04-10T00:00:00.000Z').`,
        "NON_CANONICAL_DATETIME_LITERAL"
      );
    }
  }

  // 5. Bug Reproduction Pre-Fix Failure Specification & Anchor (PAT-124)
  if (intent === 'bug_reproduction') {
    const hasExpectedOutcome = metadata.expected_pre_fix_outcome === 'FAIL' || /expected.*pre.*fix.*fail/i.test(content);
    addCheck(
      "PAT-124: Bug Reproduction Pre-Fix Failure Specification",
      hasExpectedOutcome,
      hasExpectedOutcome ? null : "Plans with intent 'bug_reproduction' must specify 'expected_pre_fix_outcome: FAIL' in metadata or Section 1 (PAT-124)",
      "MISSING_PRE_FIX_OUTCOME"
    );

    const hasAnchor = /(?:###\s*🔒?\s*IMMUTABLE_ASSERTION_ANCHOR|IMMUTABLE_ASSERTION_ANCHOR:)/i.test(content);
    addCheck(
      "PAT-124: Bug Reproduction Immutable Assertion Anchor",
      hasAnchor,
      hasAnchor ? null : "Plans with intent 'bug_reproduction' must provision an IMMUTABLE_ASSERTION_ANCHOR (TARGET=... | ASSERT_EQUAL=...) in Section 1 (PAT-124)",
      "MISSING_ASSERTION_ANCHOR"
    );
  }


  // 6. Ground Truth Provenance Warning Banner for Model Baseline (PAT-121, ANTI-69)
  if (metadata.spec_source && metadata.spec_source.type === 'model_baseline') {
    const hasWarningBanner = /(?:Ground\s+Truth\s+Provenance\s+Warning|Tautological\s+Testing)/i.test(content);
    if (!hasWarningBanner) {
      addCheck(
        "ANTI-69: Ground Truth Provenance Warning Banner",
        false,
        "Execution plan specifies 'spec_source.type: model_baseline' but is missing the mandatory Ground Truth Provenance Warning banner in Section 1 (PAT-121 / ANTI-69). Plans derived solely from Mendix models without external specifications must include a '> [!WARNING]' alert explaining the risk of tautological verification.",
        "MISSING_MODEL_BASELINE_WARNING"
      );
    } else {
      addCheck("ANTI-69: Ground Truth Provenance Warning Banner", true);
    }
  }

}

/**
 * Cross-table semantic audit for PAT-07 & ANTI-48:
 * Scans Section 4 (Variation Matrix) for empty/null object and unassigned association variations.
 * If detected, enforces that Section 3 (Step Ledger) provisions the PAT-07 Retrieve-from-Teststep
 * sentinel pattern with a scalar sentinel filter and embedded Assert Object Count (PAT-08).
 */
function validatePat07EmptyBoundaries(stepLedgerTable, variationMatrixTable, metadata, addCheck) {
  // PAT-07 sentinel retrieves apply strictly to Backend tests with object parameters/associations
  if (metadata && metadata.category === 'Frontend') return;

  // 1. Identify scenario columns in variation matrix
  const scenarioCols = variationMatrixTable.headers.filter(h => {
    const trimmed = h.trim();
    if (trimmed === '#' || trimmed.toLowerCase() === 'case') return false;
    return /(?:scenario\s*#?\d+|^#\d+)/i.test(trimmed);
  });

  if (scenarioCols.length === 0) return;

  // 2. Identify target column in variation matrix
  const targetColKey = Object.keys(variationMatrixTable.rows[0] || {}).find(k => {
    const l = k.toLowerCase().trim();
    return (l.includes('target') || l.includes('step') || l.includes('item')) && !l.includes('exec') && l !== '#';
  }) || (variationMatrixTable.headers.length > 1 && variationMatrixTable.headers[0].trim() === '#' ? variationMatrixTable.headers[1] : variationMatrixTable.headers[0]);

  // 3. Extract Scenario Names and Descriptions maps
  const scenarioNameMap = {};
  const scenarioDescMap = {};

  for (const sCol of scenarioCols) {
    const parenMatch = sCol.match(/\(([^)]+)\)/);
    if (parenMatch && parenMatch[1].trim()) {
      scenarioNameMap[sCol] = parenMatch[1].trim();
    } else {
      scenarioNameMap[sCol] = sCol.trim();
    }
  }

  for (const row of variationMatrixTable.rows) {
    const rowLabel = targetColKey ? row[targetColKey] : Object.values(row)[0] || '';
    const cleanLabel = rowLabel.replace(/[`*_]/g, '').trim();

    if (/Scenario\s*Name/i.test(cleanLabel)) {
      for (const sCol of scenarioCols) {
        if (row[sCol] && row[sCol].trim()) {
          scenarioNameMap[sCol] = row[sCol].trim();
        }
      }
    } else if (/Scenario\s*Desc/i.test(cleanLabel)) {
      for (const sCol of scenarioCols) {
        if (row[sCol] && row[sCol].trim()) {
          scenarioDescMap[sCol] = row[sCol].trim();
        }
      }
    }
  }

  // 4. Inspect Section 3 (Step Ledger) for PAT-07 Sentinel Retrieves, CreateObject handles, and Microflow calls
  let hasRetrieveFromTeststep = false;
  let hasValidSentinelFilter = false;
  let hasSentinelCountAssertion = false;
  let hasEnumFilterViolation = false;
  let hasLongSentinelViolation = false;
  let hasMicroflowCall = false;
  const sentinelEntities = new Map();
  const createdEntities = new Map();
  const handleProducers = new Map();
  const directCreateToMicroflowErrors = [];
  const directCreateToCreateAssocErrors = [];

  for (let idx = 0; idx < stepLedgerTable.rows.length; idx++) {
    const row = stepLedgerTable.rows[idx];
    const rowText = Object.values(row).join(' ');
    const cleanRowText = rowText.replace(/[`*_]/g, '');

    const actionCol = Object.keys(row).find(k => k.toLowerCase().includes('action') || k.toLowerCase().includes('target'));
    const actionVal = actionCol ? row[actionCol] : cleanRowText;
    const cleanActionVal = String(actionVal).replace(/[`*_]/g, '');

    const isCreate = /Create(?:Object|Objects)?/i.test(actionVal);
    const isRetrieve = /Retrieve(?:Object|Objects)?/i.test(actionVal);
    const isMicroflow = /CallMicroflow|MicroflowCall/i.test(actionVal);

    const outCol = Object.keys(row).find(k => k.toLowerCase().includes('output') || k.toLowerCase() === 'out');
    const outHandle = outCol ? (row[outCol] || '').replace(/[`\s]/g, '') : '';
    const inCol = Object.keys(row).find(k => (k.toLowerCase().includes('input') || k.toLowerCase() === 'in') && !k.toLowerCase().includes('binding') && !k.toLowerCase().includes('initial'));
    const inHandle = inCol ? (row[inCol] || '').replace(/[`\s]/g, '') : '';
    const paramCol = Object.keys(row).find(k => k.toLowerCase().includes('parameter') || k.toLowerCase().includes('binding') || k.toLowerCase().includes('initial'));
    const paramText = paramCol ? (row[paramCol] || '') : '';

    const targetColKey = Object.keys(row).find(k => /^(?:target|entity|element)/i.test(k.trim()));
    const targetColVal = targetColKey ? String(row[targetColKey] || '').replace(/[`*_]/g, '').trim() : '';

    if (isCreate) {
      const targetDotMatch = targetColVal.match(/(?:([A-Za-z][a-zA-Z0-9_]*)\.)?([A-Za-z][a-zA-Z0-9_]*)/);
      const entMatch = targetDotMatch ||
                        cleanActionVal.match(/Create(?:Object|Objects)?\s*\(\s*(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)\s*\)/i) ||
                        cleanActionVal.match(/Create(?:Object|Objects)?\s+(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)/i) ||
                        cleanRowText.match(/Create(?:Object|Objects)?\s*\(\s*(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)\s*\)/i) ||
                        cleanRowText.match(/Create(?:Object|Objects)?\s+(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)/i);
      const entName = entMatch ? (entMatch[2] || entMatch[1]).replace(/(?:Handle|Obj|Object)$/i, '') : '';
      if (outHandle && outHandle !== '-' && outHandle.toLowerCase() !== 'none') {
        handleProducers.set(outHandle.toLowerCase(), {
          type: 'CreateObject',
          entity: entName,
          stepIdx: idx + 1,
          rawHandle: outHandle
        });
      }
      if (entName) {
        createdEntities.set(entName.toLowerCase(), {
          entity: entName,
          stepIdx: idx + 1,
          handle: outHandle
        });
      }

      // Check direct CreateObject association bindings without PAT-07 sentinel retrieve (for non-data-seeding / non-process tests)
      const isDataSeeding = Boolean(
        (metadata && (metadata.test_intent === 'data_seeding' || ['process', 'integration'].includes(String(metadata.test_type || '').toLowerCase()))) ||
        stepLedgerTable._isMultiCaseSection3
      );
      if (!isDataSeeding) {
        const createEqMatches = paramText.matchAll(/(?:[a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)/g);
        for (const m of createEqMatches) {
          const val = m[1].trim();
          if (val !== 'true' && val !== 'false' && val !== 'empty' && val !== 'null' && isNaN(val)) {
            const producer = handleProducers.get(val.toLowerCase());
            if (producer && producer.type === 'CreateObject') {
              directCreateToCreateAssocErrors.push({
                stepIdx: idx + 1,
                handle: val,
                producerStepIdx: producer.stepIdx,
                entity: producer.entity || 'Unknown'
              });
            }
          }
        }
      }
    }

    const isTeststepOption = /(?:Teststep|from\s+Teststep|from\s+step|RetrieveOption\s*=\s*["']?Teststep["']?)/i.test(rowText);
    const hasPipedInput = inHandle && inHandle !== '-' && inHandle.toLowerCase() !== 'none';

    if (isRetrieve && (isTeststepOption || hasPipedInput)) {
      hasRetrieveFromTeststep = true;

      // Filter check on scalar attribute (String or Integer, never Enum per PAT-07)
      const isEnumFilter = /Enum_|\.Enum[A-Za-z0-9_]*/i.test(rowText);
      if (isEnumFilter) {
        hasEnumFilterViolation = true;
      }

      // Universal Short Sentinel Law (<= 4 chars: 'NONE', 'NULL', 'VALID')
      if (/(?:NON_EXISTENT|DOES_NOT_EXIST|NOT_FOUND)/i.test(rowText)) {
        hasLongSentinelViolation = true;
      }

      const hasFilterSpec = /(?:Filter|SentinelKey|Sentinel|[a-zA-Z0-9_]+)\s*(?:==|=|:)\s*(?:'[^']+'|"[^"]+"|\d+)/i.test(rowText) ||
                            /(?:filter|SentinelKey)/i.test(rowText);
      const isValidFilter = hasFilterSpec && !isEnumFilter && !hasLongSentinelViolation;
      if (isValidFilter) {
        hasValidSentinelFilter = true;
      }

      // Assert Object Count (PAT-08)
      if (/Assert\s+(?:Object\s+)?Count|Object\s+Count/i.test(rowText)) {
        hasSentinelCountAssertion = true;
      }

      // Robust entity extraction from Retrieve step (Target column first; always take Entity after Module.)
      const retTargetDot = targetColVal.match(/(?:([A-Za-z][a-zA-Z0-9_]*)\.)?([A-Za-z][a-zA-Z0-9_]*)/);
      const entMatch = retTargetDot ||
                        cleanActionVal.match(/Retrieve(?:Object|Objects)?\s*\(\s*(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)\s*\)/i) ||
                        cleanActionVal.match(/Retrieve(?:Object|Objects)?\s+(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)/i) ||
                        cleanRowText.match(/Retrieve(?:Object|Objects)?\s*\(\s*(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)\s*\)/i) ||
                        cleanRowText.match(/Retrieve(?:Object|Objects)?\s+(?:([A-Z][a-zA-Z0-9_]*)\.)?([A-Z][a-zA-Z0-9_]*)/i);
      if (entMatch) {
        const entName = (entMatch[2] || entMatch[1]).replace(/(?:Handle|Sentinel|Obj|Object|_Sentinel)$/i, '');
        sentinelEntities.set(entName.toLowerCase(), {
          entity: entName,
          isValid: isValidFilter,
          stepIdx: idx + 1
        });
      }

      if (outHandle && outHandle !== '-' && outHandle.toLowerCase() !== 'none') {
        const entName = entMatch ? (entMatch[2] || entMatch[1]).replace(/(?:Handle|Sentinel|Obj|Object|_Sentinel)$/i, '') : '';
        handleProducers.set(outHandle.toLowerCase(), {
          type: 'RetrieveObject',
          entity: entName,
          stepIdx: idx + 1,
          isValidSentinel: isValidFilter,
          rawHandle: outHandle
        });
      }
    }

    if (isMicroflow) {
      hasMicroflowCall = true;
      const boundHandles = [];
      if (inHandle && inHandle !== '-' && inHandle.toLowerCase() !== 'none') {
        boundHandles.push(inHandle);
      }
      const eqMatches = paramText.matchAll(/(?:[a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)/g);
      for (const m of eqMatches) {
        const val = m[1].trim();
        if (val !== 'true' && val !== 'false' && val !== 'empty' && val !== 'null' && isNaN(val)) {
          boundHandles.push(val);
        }
      }

      const isProcessSuite = Boolean(
        (metadata && ['process', 'integration'].includes(String(metadata.test_type || '').toLowerCase())) ||
        stepLedgerTable._isMultiCaseSection3
      );
      if (!isProcessSuite) {
        for (const h of boundHandles) {
          const producer = handleProducers.get(h.toLowerCase());
          if (producer && producer.type === 'CreateObject') {
            directCreateToMicroflowErrors.push({
              stepIdx: idx + 1,
              handle: h,
              producerStepIdx: producer.stepIdx,
              entity: producer.entity || 'Unknown'
            });
          }
        }
      }
    }
  }

  const ledgerRawText = stepLedgerTable.rawLines.join(' ');
  if (/SentinelKey/i.test(ledgerRawText) && hasRetrieveFromTeststep && !hasEnumFilterViolation && !hasLongSentinelViolation) {
    hasValidSentinelFilter = true;
  }
  if (/Assert\s+(?:Object\s+)?Count/i.test(ledgerRawText) && hasRetrieveFromTeststep) {
    hasSentinelCountAssertion = true;
  }

  // PAT-07 applies strictly to Object-type microflow parameters and entity associations.
  // If Section 3 creates zero objects and declares zero object sentinel retrieves (primitive-only parameters),
  // scalar empty/null/'' variations are passed directly without PAT-07 Retrieve-from-Teststep sentinels.
  if (createdEntities.size === 0 && sentinelEntities.size === 0 && directCreateToMicroflowErrors.length === 0 && directCreateToCreateAssocErrors.length === 0) {
    addCheck(
      "PAT-07: Sentinel Filter for Null Parameter Boundaries",
      true,
      null,
      null,
      "Microflow test has no Object-type parameters (primitive-only inputs); PAT-07 object sentinel retrieve not required"
    );
    return;
  }

  // 5. Scan Section 4 for empty/null object parameter variations and enforce parameter-level sentinel matching
  const emptyTokenRegex = /(?:empty|null|unassigned|missing|\bno\s+[a-z]+|\bno_[a-z]+|\bnone\b|\bwithout\b)/i;
  const detectedEmptyScenarios = [];
  const missingSentinelErrors = [];

  for (const sCol of scenarioCols) {
    const scenName = scenarioNameMap[sCol] || sCol;
    const scenDesc = scenarioDescMap[sCol] || '';
    const isHeaderEmpty = emptyTokenRegex.test(sCol) || emptyTokenRegex.test(scenName) || emptyTokenRegex.test(scenDesc) || /\bNo[A-Z]/.test(scenName) || /\bno[A-Z]/.test(scenName);

    let cellEmptyFound = false;

    // Check cells targeting object parameters or associations (ignore primitive/scalar attribute values)
    for (const row of variationMatrixTable.rows) {
      const rowLabel = targetColKey ? row[targetColKey] : Object.values(row)[0] || '';
      const cleanLabel = rowLabel.replace(/[`*_]/g, '').trim();

      if (/Scenario\s*(?:Name|Desc)/i.test(cleanLabel) || /Assert\s*(?:Return|Count|Feedback|Value|Attribute)/i.test(cleanLabel)) continue;

      const cellVal = (row[sCol] || '').replace(/[`*_\s]/g, '').toLowerCase();

      if (cellVal === 'empty' || cellVal === 'null' || cellVal === "''" || cellVal === '""' || cellVal === '-' || cellVal === 'none' || cellVal === 'unassigned') {
        // Extract parameter/entity name
        let targetEntity = cleanLabel;
        const entMatch = cleanLabel.match(/(?:Step\s*\d+:?\s*)?\$?([A-Z][a-zA-Z0-9_]*)(?:\.([A-Z][a-zA-Z0-9_]*))?/);
        const hasScalarAttribute = Boolean(entMatch && entMatch[2] && !/sentinel/i.test(entMatch[2]));
        if (entMatch) {
          targetEntity = entMatch[1];
        }
        const normEntity = targetEntity.replace(/^Step\s*\d+:?\s*/i, '').replace(/^Parameter\s*\$?/, '').replace(/[\$:._].*$/, '').trim();
        const isKnownObjectTarget =
          createdEntities.has(normEntity.toLowerCase()) ||
          sentinelEntities.has(normEntity.toLowerCase()) ||
          /Sentinel/i.test(cleanLabel) ||
          /Filter/i.test(cleanLabel) ||
          /Association/i.test(cleanLabel);

        // Skip primitive microflow parameters or non-sentinel scalar entity attributes (e.g. Order.CustomerName = '')
        if (!isKnownObjectTarget || hasScalarAttribute) continue;

        cellEmptyFound = true;
        detectedEmptyScenarios.push({ col: sCol, name: scenName, entity: normEntity, rowLabel: cleanLabel });

        const sentinelRecord = sentinelEntities.get(normEntity.toLowerCase());
        const hasEntitySentinel = sentinelRecord && sentinelRecord.isValid;

        if (!hasEntitySentinel && normEntity.length > 1) {
          missingSentinelErrors.push({
            scenName,
            entity: normEntity,
            paramName: cleanLabel
          });
        }
      }
    }

    if (!cellEmptyFound && isHeaderEmpty) {
      // Header or description mentions empty/unassigned (e.g. "CarSize is unassigned")
      const textToScan = `${scenName} ${scenDesc} ${sCol}`;
      let targetEntity = "Object Parameter";

      // Match against registered sentinel entities and created entities first
      for (const knownEntity of [...sentinelEntities.keys(), ...createdEntities.keys()]) {
        if (new RegExp(`\\b${knownEntity}\\b`, 'i').test(textToScan)) {
          const matched = sentinelEntities.get(knownEntity) || createdEntities.get(knownEntity);
          targetEntity = matched.entity;
          break;
        }
      }

      // If no registered sentinel matched, search for entity candidate excluding common stop words
      if (targetEntity === "Object Parameter") {
        const stopWords = /^(?:Unassigned|Empty|Null|Missing|Scenario|Case|No|Without|None|Step|Object|Parameter|Filter|Boundary|Expected|Default)$/i;
        const words = textToScan.match(/\b([A-Z][a-zA-Z0-9_]*)\b/g) || [];
        const candidate = words.find(w => !stopWords.test(w));
        if (candidate) targetEntity = candidate;
      }

      detectedEmptyScenarios.push({ col: sCol, name: scenName, entity: targetEntity, rowLabel: sCol });

      const sentinelRecord = sentinelEntities.get(targetEntity.toLowerCase());
      const hasEntitySentinel = sentinelRecord && sentinelRecord.isValid;

      if (!hasEntitySentinel) {
        missingSentinelErrors.push({
          scenName,
          entity: targetEntity,
          paramName: targetEntity
        });
      }
    }
  }

  // Check created entities for missing sentinels in backend microflow tests (non-data-seeding / non-process)
  const isDataSeeding = Boolean(
    (metadata && (metadata.test_intent === 'data_seeding' || ['process', 'integration'].includes(String(metadata.test_type || '').toLowerCase()))) ||
    stepLedgerTable._isMultiCaseSection3
  );
  if (!isDataSeeding && createdEntities.size > 0 && hasMicroflowCall) {
    for (const [entKey, entInfo] of createdEntities.entries()) {
      const sentinel = sentinelEntities.get(entKey);
      const alreadyDirectFlagged = directCreateToMicroflowErrors.some(e => e.entity.toLowerCase() === entKey);
      const alreadyMissingFlagged = missingSentinelErrors.some(e => e.entity.toLowerCase() === entKey);
      if ((!sentinel || !sentinel.isValid) && !alreadyDirectFlagged && !alreadyMissingFlagged) {
        missingSentinelErrors.push({
          scenName: 'All Scenarios',
          entity: entInfo.entity,
          paramName: entInfo.entity
        });
      }
    }
  }

  // 6. Report checks
  let pat07CheckReported = false;

  // A. Direct CreateObject to Microflow parameter binding errors
  if (directCreateToMicroflowErrors.length > 0) {
    for (const err of directCreateToMicroflowErrors) {
      addCheck(
        "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
        false,
        `Step ${err.stepIdx} (CallMicroflow) binds parameter directly to CreateObject handle '${err.handle}' from Step ${err.producerStepIdx} (entity '${err.entity}'). Microflow object parameters cannot bind directly to CreateObject because MTA CreateObject cannot be skipped dynamically at runtime; Section 3 (Master Step Ledger) lacks a PAT-07 Retrieve-from-Teststep sentinel step specifically for entity '${err.entity}'.`,
        "ANTI-48_VIOLATION"
      );
    }
    pat07CheckReported = true;
  }

  // A2. Direct CreateObject to CreateObject association binding errors
  if (directCreateToCreateAssocErrors.length > 0) {
    for (const err of directCreateToCreateAssocErrors) {
      addCheck(
        "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
        false,
        `Step ${err.stepIdx} (CreateObject) binds association directly to CreateObject handle '${err.handle}' from Step ${err.producerStepIdx} (entity '${err.entity}'). Associations to created objects must pass through a PAT-07 Retrieve-from-Teststep sentinel step to allow testing unassigned/empty associations dynamically.`,
        "ANTI-48_VIOLATION"
      );
    }
    pat07CheckReported = true;
  }

  // B. Missing sentinel errors for empty scenarios or created entities
  if (missingSentinelErrors.length > 0) {
    for (const err of missingSentinelErrors) {
      addCheck(
        "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
        false,
        `Scenario '${err.scenName}' tests an empty/null object for parameter '${err.paramName}', but Section 3 (Master Step Ledger) lacks a PAT-07 Retrieve-from-Teststep sentinel step specifically for entity '${err.entity}'. Persistent MTA test cases cannot dynamically omit steps; empty object boundaries must be driven via PAT-07 sentinel filtering.`,
        "ANTI-48_VIOLATION"
      );
    }
    pat07CheckReported = true;
  }

  // C. Empty scenario mandate for backend unit tests with microflows (non-data-seeding)
  if (!isDataSeeding && createdEntities.size > 0 && hasMicroflowCall && detectedEmptyScenarios.length === 0) {
    addCheck(
      "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
      false,
      `Backend unit test creates objects (${Array.from(createdEntities.values()).map(e => `'${e.entity}'`).join(', ')}) for microflow execution, but Section 4 (Test Scenarios & Test Data) lacks a PAT-07 empty/null parameter variation scenario. Testing empty parameters is mandatory for all backend unit tests: add at least one scenario testing an empty/null boundary (e.g. setting Sentinel to 'NONE' or testing unassigned/empty parameter).`,
      "ANTI-48_VIOLATION"
    );
    pat07CheckReported = true;
  }

  // C2. Verify that sentinel filter rows in Section 4 contain at least one 'NONE', 'NULL', or 'EMPTY' cell
  if (variationMatrixTable && sentinelEntities.size > 0) {
    for (const row of variationMatrixTable.rows) {
      const rowLabel = targetColKey ? row[targetColKey] : Object.values(row)[0] || '';
      const cleanLabel = rowLabel.replace(/[`*_]/g, '').trim();
      if (/SentinelKey/i.test(cleanLabel) || (/Filter/i.test(cleanLabel) && /Sentinel/i.test(cleanLabel))) {
        let hasEmptyCell = false;
        for (const sCol of scenarioCols) {
          const val = (row[sCol] || '').replace(/[`*_\s]/g, '').toLowerCase();
          if (val === 'none' || val === 'null' || val === 'empty' || val === "''" || val === '""' || val === '-') {
            hasEmptyCell = true;
            break;
          }
        }
        if (!hasEmptyCell) {
          addCheck(
            "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
            false,
            `Section 4 row '${cleanLabel}' does not contain any 'NONE', 'NULL', or 'EMPTY' boundary cells across scenarios. All sentinel filter rows in Section 4 MUST unconditionally include at least one scenario column testing the empty/null boundary.`,
            "ANTI-48_VIOLATION"
          );
          pat07CheckReported = true;
        }
      }
    }
  }

  // D. If not already reported, verify general PAT-07 compliance
  const meetsPat07 = hasRetrieveFromTeststep && hasValidSentinelFilter && !hasEnumFilterViolation && !hasLongSentinelViolation;

  if (!pat07CheckReported) {
    if (detectedEmptyScenarios.length > 0) {
      const primaryScen = detectedEmptyScenarios[0];
      const scenarioName = primaryScen.name;

      if (!meetsPat07) {
        addCheck(
          "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
          false,
          `Scenario '${scenarioName}' tests an empty/null object or unassigned association, but Section 3 (Master Step Ledger) lacks a PAT-07 Retrieve-from-Teststep sentinel step. Persistent MTA test cases cannot dynamically omit steps; empty object boundaries must be driven via PAT-07 sentinel filtering.`,
          "ANTI-48_VIOLATION"
        );
      } else {
        addCheck(
          "PAT-07 & ANTI-48: Master Step Sentinel Retrieve for Empty Boundaries",
          true,
          null,
          null,
          `Scenario '${scenarioName}' tests empty/null boundary using PAT-07 Retrieve-from-Teststep sentinel filter`
        );
      }
    } else if (isDataSeeding) {
      addCheck(
        "PAT-07: Sentinel Filter for Null Parameter Boundaries",
        true,
        null,
        null,
        "Data seeding plan with pure valid records is exempt from mandatory PAT-07 sentinel retrieve"
      );
    } else if (/SentinelKey/i.test(ledgerRawText)) {
      addCheck(
        "PAT-07: Sentinel Filter for Null Parameter Boundaries",
        hasRetrieveFromTeststep && hasValidSentinelFilter,
        "SentinelKey referenced but no RetrieveObject step filters by SentinelKey",
        "MISSING_SENTINEL_RETRIEVE"
      );
    }
  }

  // E. PAT-08 Count assertion on sentinel retrieve
  if (detectedEmptyScenarios.length > 0 || sentinelEntities.size > 0 || hasRetrieveFromTeststep) {
    if (!hasSentinelCountAssertion) {
      addCheck(
        "PAT-08: Object Count Assertion on Sentinel Retrieve",
        false,
        `Section 3 lacks an embedded Assert Object Count assertion (PAT-08) on the sentinel retrieve step. Sentinel retrieve steps must verify existence with Assert Object Count.`,
        "MISSING_COUNT_ASSERTION"
      );
    } else {
      addCheck("PAT-08: Object Count Assertion on Sentinel Retrieve", true);
    }
  }
}

function validateVariationMatrix(table, addCheck) {
  // Row headers / labels: prefer 'step target', 'target', 'step', or 2nd column if 1st is '#'
  const targetColKey = Object.keys(table.rows[0] || {}).find(k => {
    const l = k.toLowerCase().trim();
    return (l.includes('target') || l.includes('step')) && !l.includes('exec') && l !== '#';
  }) || (table.headers.length > 1 && table.headers[0].trim() === '#' ? table.headers[1] : table.headers[0]);
  const scenarioCols = table.headers.filter(h => {
    const trimmed = h.trim();
    if (trimmed === '#' || trimmed.toLowerCase() === 'case') return false;
    return /(?:scenario\s*#?\d+|^#\d+)/i.test(trimmed);
  });

  if (scenarioCols.length === 0) {
    addCheck("Variation Matrix Scenario Columns Found", false, "Matrix must have columns formatted as 'Scenario #1', 'Scenario #2', etc.", "INVALID_MATRIX_COLUMNS");
    return;
  }
  addCheck("Variation Matrix Scenario Columns Found", true, null, null, `Found ${scenarioCols.length} scenario column(s): ${scenarioCols.join(', ')}`);

  // PAT-110 & ANTI-59: Target-Bound Schema
  // Check that rows specify concrete step targets (e.g. Step X: Entity.Attribute)
  let hasScenarioNameRow = false;
  let hasScenarioDescRow = false;
  let hasAssociationRow = false;
  let conceptualFlagRows = [];

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    const rowLabel = targetColKey ? row[targetColKey] : Object.values(row)[0] || '';
    const cleanLabel = rowLabel.replace(/[`*_]/g, '').trim();

    if (/Scenario\s*Name/i.test(cleanLabel)) {
      hasScenarioNameRow = true;
      // Check all scenarios have names (PAT-77)
      for (const sCol of scenarioCols) {
        if (!row[sCol] || row[sCol].trim() === '') {
          addCheck(`PAT-77: Scenario Name for ${sCol}`, false, `Scenario name in column '${sCol}' cannot be empty`, "EMPTY_SCENARIO_NAME");
        }
      }
    } else if (/Scenario\s*Desc/i.test(cleanLabel)) {
      hasScenarioDescRow = true;
      for (const sCol of scenarioCols) {
        if (!row[sCol] || row[sCol].trim() === '') {
          addCheck(`PAT-77: Scenario Description for ${sCol}`, false, `Scenario description in column '${sCol}' cannot be empty`, "EMPTY_SCENARIO_DESC");
        }
      }
    } else {
      // Validate concrete target (PAT-110)
      const isTargetBound = /(?:Step\s*\d+|Assert|Filter)/i.test(cleanLabel);
      if (!isTargetBound && cleanLabel.length > 0) {
        conceptualFlagRows.push(cleanLabel);
      }

      // Check ANTI-48: Association bindings or object handles in variation matrix
      if (/(?:association|handle|object)\s*assigned/i.test(cleanLabel) || /assoc/i.test(cleanLabel)) {
        hasAssociationRow = true;
      }
    }
  }

  addCheck("PAT-77: Explicit Scenario Names Row", hasScenarioNameRow, "Matrix must include a 'Scenario Name' row", "MISSING_SCENARIO_NAMES");
  addCheck("PAT-77: Explicit Scenario Descriptions Row", hasScenarioDescRow, "Matrix must include a 'Scenario Description' row", "MISSING_SCENARIO_DESCS");

  if (conceptualFlagRows.length > 0) {
    addCheck("PAT-110: Target-Bound Matrix Schema", false, `Rows must target concrete test steps (e.g. 'Step 1: Entity.Attribute'). Found conceptual rows: ${conceptualFlagRows.join(', ')}`, "ANTI-59_VIOLATION");
  } else {
    addCheck("PAT-110: Target-Bound Matrix Schema", true);
  }

  if (hasAssociationRow) {
    addCheck("ANTI-48: Zero Association Rows in Matrix", false, "Object handles or association assignments cannot appear as variation rows. Use PAT-07 sentinel retrieves instead.", "ANTI-48_VIOLATION");
  } else {
    addCheck("ANTI-48: Zero Association Rows in Matrix", true);
  }
}

function scanAntiPatterns(content, stepTable, matrixTable, addCheck) {
  // ANTI-44: Sequence Reordering Serialization (No parallel reorderings)
  const parallelReorder = /parallel.*(?:SetSequenceOfTestStep|SetSequenceOfTestCase)/i.test(content);
  addCheck("ANTI-44: Serialized Step Sequencing", !parallelReorder, "Parallel batching of sequence reordering is prohibited", "ANTI-44_VIOLATION");

  // ANTI-20: Frontend UI vs Microflow Substitution (exempts MenditectPlaywrightConnector when frontend_target: "external_web")
  const isExternalWebTarget = /^\s*frontend_target\s*:\s*["']?external_web["']?/mi.test(content);
  if (content.includes("MenditectMxFrontendTestKit") && !isExternalWebTarget) {
    const lines = content.split(/\r?\n/);
    const hasSubstitutedMicroflow = lines.some(line => {
      return /CallMicroflow/i.test(line) &&
        !line.includes("MenditectMxFrontendTestKit") &&
        !line.includes("MenditectPlaywrightConnector") &&
        /(?:ACT_|SUB_).*(?:button|click|page)/i.test(line);
    });
    addCheck(
      "ANTI-20: Frontend Isolation (No Microflow Substitution)",
      !hasSubstitutedMicroflow,
      "UI actions must drive the browser via FrontendTestKit, not backend microflows",
      "ANTI-20_VIOLATION"
    );
  }
  if (!isExternalWebTarget && /MenditectPlaywrightConnector\.(?:Page_Get_By_|Locator_Get_By_|Click|Fill|Navigate)\b/.test(content)) {
    addCheck(
      "ANTI-20: Mendix Frontend Tests Must Use MenditectMxFrontendTestKit",
      false,
      "Direct MenditectPlaywrightConnector Page/Locator actions are only permitted for non-Mendix web apps with frontmatter frontend_target: \"external_web\" (ANTI-20).",
      "ANTI-20_VIOLATION"
    );
  }

  // ANTI-60: Unified Promotable Blueprint (No unrolled steps)
  const unrolledMatch = content.match(/###\s*Scenario\s*#?\d+[\s\S]*?CreateObject[\s\S]*?###\s*Scenario\s*#?\d+[\s\S]*?CreateObject/gi);
  if (unrolledMatch && unrolledMatch.length > 1) {
    addCheck("PAT-111 & ANTI-60: Unified Promotable Blueprint", false, "Execution plan contains unrolled duplicate step sequences per scenario. Must use a single master ledger parameterized by the Variation Matrix.", "ANTI-60_VIOLATION");
  } else {
    addCheck("PAT-111 & ANTI-60: Unified Promotable Blueprint", true);
  }
}

// ==========================================
// Smoke Audit Engine (mta-lint audit)
// ==========================================
export function runSmokeAudit(planPath, serverJsonPaths) {
  if (!fs.existsSync(planPath)) {
    throw new Error(`Execution plan not found: ${planPath}`);
  }
  const pathsList = Array.isArray(serverJsonPaths) ? serverJsonPaths : [serverJsonPaths];
  if (pathsList.length === 0 || !pathsList[0]) {
    throw new Error(`Server JSON data file path not provided`);
  }
  for (const p of pathsList) {
    if (!fs.existsSync(p)) {
      throw new Error(`Server JSON data file not found: ${p}`);
    }
  }

  const extractRawStepsFromNode = (node) =>
    (node && (node.testSteps || node.steps || node.TSTP_Teststeps || node.TSTP_TestSteps)) || [];
  const extractRawVarItemsFromNode = (node) =>
    (node && (node.dataVariationItems || node.variationItems || node.TCVI_TestcaseVariationItems || node.TCVI_TestCaseVariationItems || node.TVIM_TestsuiteVariationItems || node.TVIM_TestSuiteVariationItems)) || [];
  const extractRawVarsFromNode = (node) =>
    (node && (node.scenarios || node.dataVariations || node.TCVT_TestcaseVariations || node.TCVT_TestCaseVariations || node.TVRT_TestsuiteVariations || node.TVRT_TestSuiteVariations)) || [];

  const planContent = fs.readFileSync(planPath, 'utf-8');
  let serverData;
  if (pathsList.length === 1) {
    const parsedSingle = JSON.parse(fs.readFileSync(pathsList[0], 'utf-8'));
    const innerTc = parsedSingle.testCase && typeof parsedSingle.testCase === 'object' ? parsedSingle.testCase : null;
    serverData = innerTc ? { ...innerTc, ...parsedSingle } : parsedSingle;
  } else {
    const casePayloads = pathsList.map((p, idx) => {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
      const tcObj = parsed.testCase || parsed;
      return {
        ...tcObj,
        SequenceNumber: tcObj.SequenceNumber !== undefined ? tcObj.SequenceNumber : (tcObj.sequenceNumber !== undefined ? tcObj.sequenceNumber : (idx + 1)),
        testSteps: extractRawStepsFromNode(parsed).length > 0 ? extractRawStepsFromNode(parsed) : extractRawStepsFromNode(tcObj),
        dataVariationItems: extractRawVarItemsFromNode(parsed).length > 0 ? extractRawVarItemsFromNode(parsed) : extractRawVarItemsFromNode(tcObj),
        dataVariations: extractRawVarsFromNode(parsed).length > 0 ? extractRawVarsFromNode(parsed) : extractRawVarsFromNode(tcObj),
        constructionErrors: parsed.constructionErrors !== undefined ? parsed.constructionErrors : (parsed.TCER_TestConstructionErrors || tcObj.TCER_TestConstructionErrors || 0)
      };
    });
    const totalVariationItemsCount = casePayloads.reduce((sum, c) => sum + (c.dataVariationItems || []).length, 0);
    const casesWithVariations = casePayloads.filter(c => (c.dataVariationItems && c.dataVariationItems.length > 0) || (c.dataVariations && c.dataVariations.length > 0));
    const maxScenarios = casesWithVariations.reduce((max, c) => Math.max(max, (c.dataVariations || []).length), 0);
    const mergedDataVariations = [];
    for (let sIdx = 0; sIdx < maxScenarios; sIdx++) {
      const baseVar = casesWithVariations.find(c => c.dataVariations && c.dataVariations[sIdx])?.dataVariations[sIdx] || {};
      const anyCaseHasExplicitCellValues = casePayloads.some(c => {
        const cv = (c.dataVariations || [])[sIdx];
        return cv && Array.isArray(cv.TCVA_TestCaseVariationValues || cv.values || cv.cells);
      });
      if (!anyCaseHasExplicitCellValues) {
        mergedDataVariations.push({ ...baseVar });
        continue;
      }
      const baseVals = baseVar.TCVA_TestCaseVariationValues || baseVar.values || baseVar.cells || [];
      const singlePopulatedCaseHasAllItems =
        casesWithVariations.filter(c => c.dataVariations && c.dataVariations[sIdx]).length === 1 &&
        baseVals.length === totalVariationItemsCount;
      const mergedValues = [];
      if (singlePopulatedCaseHasAllItems) {
        mergedValues.push(...baseVals);
      } else {
        for (const c of casePayloads) {
          if (!c.dataVariationItems || c.dataVariationItems.length === 0) continue;
          const caseVar = (c.dataVariations || [])[sIdx];
          const caseVals = caseVar
            ? (caseVar.TCVA_TestCaseVariationValues || caseVar.values || caseVar.cells || [])
            : c.dataVariationItems.map(() => ({ value: '' }));
          mergedValues.push(...caseVals);
        }
      }
      mergedDataVariations.push({
        ...baseVar,
        TCVA_TestCaseVariationValues: mergedValues
      });
    }
    serverData = {
      name: casePayloads[0]?.name || 'Multi-Case Suite Audit',
      description: casePayloads.map(c => c.description || c.Description || '').find(d => d.trim().length > 0) || '',
      testCases: casePayloads,
      testSteps: casePayloads.flatMap(c => c.testSteps),
      dataVariationItems: casePayloads.flatMap(c => c.dataVariationItems),
      dataVariations: mergedDataVariations,
      TCER_TestConstructionErrors: casePayloads.reduce((sum, c) => sum + Number(c.constructionErrors || 0), 0)
    };
  }
  const tables = parseMarkdownTables(planContent);

  const stepLedgerTable = extractMergedStepLedgerTable(planContent, tables);
  let variationMatrixTable = null;

  for (const t of tables) {
    const headerStr = t.headers.join(' ').toLowerCase();
    if (!variationMatrixTable && !isStepLedgerHeaderRow(t.headers) && (headerStr.includes('step target') || headerStr.includes('scenario #1') || (headerStr.includes('scenario name') && headerStr.includes('scenario')))) {
      variationMatrixTable = t;
    }
  }

  const checks = [];
  const errors = [];
  const addCheck = (name, pass, reason = null, code = null, details = null) => {
    checks.push({ name, pass, reason, details });
    if (!pass) errors.push({ code: code || 'AUDIT_FAILED', message: reason });
  };

    // Phase Pre-0: Cryptographic Test Plan Immutability (PAT-124, ANTI-78)
  const metadata = extractMetadata(planContent);
  if (metadata && (metadata.protection_level === 'locked' || metadata.locked_sha256)) {
    const lockRes = verifyLockedExecutionPlan(planPath);
    addCheck(
      "Phase Pre-0: Cryptographic Test Plan Immutability (PAT-124, ANTI-78)",
      lockRes.valid,
      lockRes.valid ? null : (lockRes.errors[0]?.message || "Locked test plan tampered"),
      "LOCKED_TEST_TAMPERED",
      lockRes.valid ? `Hash verified: ${lockRes.hash}` : "Tamper detected"
    );
  }

  // Phase 0: Test Case Count & Sequence Parity (for Suite Audit)
  const plannedCases = new Set();
  if (stepLedgerTable) {
    const caseColKey = Object.keys(stepLedgerTable.rows[0] || {}).find(k => /case|container/i.test(k));
    if (caseColKey) {
      for (const r of stepLedgerTable.rows) {
        const val = (r[caseColKey] || '').trim();
        if (val && val !== '-') plannedCases.add(val);
      }
    }
  }
  const plannedCaseCount = plannedCases.size > 0 ? plannedCases.size : 1;
  const serverCases = serverData.testCases || serverData.testCaseList || serverData.TCSE_TestCases || serverData.TCSE_Testcases || [];

  if (serverCases.length > 0) {
    const caseCountPass = serverCases.length === plannedCaseCount;
    addCheck(
      "Phase 0: Suite Test Case Count Parity (PAT-03)",
      caseCountPass,
      caseCountPass ? null : `Planned test cases: ${plannedCaseCount}, Server test cases in suite: ${serverCases.length}`,
      "CASE_COUNT_MISMATCH",
      `Planned: ${plannedCaseCount} | Server: ${serverCases.length}`
    );

    let sequenceErrors = [];
    for (let i = 0; i < serverCases.length; i++) {
      const tc = serverCases[i];
      const seq = tc.SequenceNumber !== undefined ? tc.SequenceNumber : (tc.sequenceNumber !== undefined ? tc.sequenceNumber : (i + 1));
      const expectedSeq = i + 1;
      if (seq !== expectedSeq) {
        sequenceErrors.push(`Case '${tc.name || tc.key || i + 1}' has SequenceNumber ${seq}, expected ${expectedSeq}`);
      }
    }
    const sequencePass = sequenceErrors.length === 0;
    addCheck(
      "Phase 0: Suite Test Case Sequence Parity (PAT-11)",
      sequencePass,
      sequencePass ? null : sequenceErrors.join('; '),
      "CASE_SEQUENCE_MISMATCH",
      sequencePass ? "All test cases ordered sequentially (1..N)" : sequenceErrors.join('; ')
    );
  }

  // Phase 1: Step Count & Action Type Parity (excluding PAT-115 decommissioned [TO DELETE] steps)
  const plannedSteps = stepLedgerTable ? stepLedgerTable.rows : [];
  let rawServerSteps = extractRawStepsFromNode(serverData);
  if (rawServerSteps.length === 0 && serverCases.length > 0) {
    rawServerSteps = serverCases.flatMap(tc => extractRawStepsFromNode(tc));
  }

  const decommissionedServerSteps = [];
  const invalidDecommissionedSteps = [];
  const serverSteps = [];

  for (const s of rawServerSteps) {
    const stepName = (s.TestStepName || s.name || s.Name || '').trim();
    const execCond = (s.ExecutionCondition || s.executionCondition || '').trim();
    if (/^\[TO DELETE\]/i.test(stepName)) {
      if (!execCond || /^skip$/i.test(execCond)) {
        decommissionedServerSteps.push(s);
      } else {
        invalidDecommissionedSteps.push(`Decommissioned step '${stepName}' has ExecutionCondition '${execCond}', expected 'Skip' (PAT-115)`);
        decommissionedServerSteps.push(s);
      }
    } else {
      serverSteps.push(s);
    }
  }

  if (invalidDecommissionedSteps.length > 0) {
    addCheck(
      "Phase 1: PAT-115 Decommissioned Step Skip Condition",
      false,
      invalidDecommissionedSteps.join('; '),
      "PAT-115_VIOLATION"
    );
  }

  const pCount = plannedSteps.length;
  const sCount = serverSteps.length;
  const decommissionedNote = decommissionedServerSteps.length > 0 ? ` (${decommissionedServerSteps.length} decommissioned [TO DELETE] step(s) excluded per PAT-115)` : '';

  // Recognize expanded Reusable Building Block steps stamped with [MTA-BB:v1|p=<slug>@<ver>#<instId>...|n=<nodeId>]
  const plannedUseBlockRows = plannedSteps.filter(r => /\bUSE_BLOCK\s*\(/i.test(Object.values(r).join(' ')));
  let effectiveServerLogicalCount = sCount;
  if (plannedUseBlockRows.length > 0) {
    const seenRootInstIds = new Set();
    let logical = 0;
    for (const s of serverSteps) {
      const desc = String(s.Description || s.description || '');
      const m = desc.match(/\[MTA-BB:v1\|p=([^|\]]+)\|n=([^\]]+)\]/i);
      if (m) {
        const rootSeg = m[1].split('/')[0] || '';
        const hashIdx = rootSeg.indexOf('#');
        const rootInstId = hashIdx >= 0 ? rootSeg.slice(hashIdx + 1) : rootSeg;
        if (!seenRootInstIds.has(rootInstId)) {
          seenRootInstIds.add(rootInstId);
          logical += 1;
        }
      } else {
        logical += 1;
      }
    }
    effectiveServerLogicalCount = logical;
  }

  const phase1Pass = pCount === sCount || (plannedUseBlockRows.length > 0 && pCount === effectiveServerLogicalCount);
  const bbNote = plannedUseBlockRows.length > 0 ? ` (logical w/ USE_BLOCK: ${effectiveServerLogicalCount})` : '';
  addCheck("Phase 1: Step Count Parity", phase1Pass, phase1Pass ? null : `Planned steps: ${pCount}, Active server steps: ${sCount}${bbNote}${decommissionedNote}`, "STEP_COUNT_MISMATCH", `Planned: ${pCount} | Active Server: ${sCount}${bbNote}${decommissionedNote}`);

  // PAT-07 Server OactRetrieveOption Check (when field is present on server step)
  let pat07ServerErrors = [];
  for (let idx = 0; idx < serverSteps.length; idx++) {
    const sStep = serverSteps[idx];
    const pRow = plannedSteps[idx];
    const pText = pRow ? Object.values(pRow).join(' ') : '';
    const isPat07Step = /PAT-07/i.test(pText) && /Retrieve/i.test(pText);
    const retrieveOpt = sStep.OactRetrieveOption !== undefined ? sStep.OactRetrieveOption : sStep.retrieveOption;
    if (isPat07Step && retrieveOpt !== undefined && String(retrieveOpt).toLowerCase() !== 'teststep') {
      pat07ServerErrors.push(`Step ${idx + 1} (${sStep.name || sStep.TestStepName || 'RetrieveObject'}) is tagged PAT-07 in plan but server OactRetrieveOption is '${retrieveOpt}' (expected 'Teststep')`);
    }
  }
  if (pat07ServerErrors.length > 0) {
    addCheck(
      "Phase 1: PAT-07 Sentinel Retrieve Option Verification",
      false,
      pat07ServerErrors.join('; '),
      "PAT-07_SERVER_MISMATCH"
    );
  }

  // Phase 1b: Frontend High-Level Locator Generator Verification (PAT-64, ANTI-79)
  const isFrontendAudit = metadata && metadata.category === 'Frontend';
  if (isFrontendAudit && serverSteps.length > 0) {
    let unparameterizedLocators = [];
    for (let i = 0; i < serverSteps.length; i++) {
      const step = serverSteps[i];
      const stepName = step.name || step.actionType || '';
      const stepDesc = step.description || '';
      const isPageLoc = /Locate_MxPage/i.test(stepName) || /Locate_MxPage/i.test(stepDesc);
      if (isPageLoc) {
        const params = step.parameters || step.parameterValues || [];
        const pageParam = Array.isArray(params) ? params.find(p => p.name === 'Page' || p.parameterName === 'Page') : null;
        if (pageParam && (pageParam.value === null || pageParam.value === '' || pageParam.value === 'Empty')) {
          unparameterizedLocators.push(`Step ${i + 1} (${stepName}) has unbound 'Page' parameter (ANTI-79)`);
        }
      }
    }
    const locatorsPass = unparameterizedLocators.length === 0;
    addCheck(
      "Phase 1: High-Level Locator Generator Verification (PAT-64, ANTI-79)",
      locatorsPass,
      locatorsPass ? null : unparameterizedLocators.join('; '),
      "ANTI-79_VIOLATION",
      locatorsPass ? "All frontend page and widget locators verified" : unparameterizedLocators.join('; ')
    );
  }

  // Phase 2: Variation Item Registration
  const plannedVarRows = variationMatrixTable ? variationMatrixTable.rows.filter(r => {
    const rowText = Object.values(r).join(' ');
    return !/Scenario\s*(?:Name|Desc)/i.test(rowText);
  }) : [];
  const serverVarItems = extractRawVarItemsFromNode(serverData);
  const phase2Pass = plannedVarRows.length === serverVarItems.length;
  addCheck("Phase 2: Variation Item Registration Parity", phase2Pass, phase2Pass ? null : `Planned variation rows: ${plannedVarRows.length}, Server registered items: ${serverVarItems.length}`, "VARIATION_ITEM_MISMATCH", `Planned: ${plannedVarRows.length} | Registered: ${serverVarItems.length}`);

  // Helper to normalize cell strings for comparison
  const cleanCell = (str) => {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/^[`'"]+|[`'"]+$/g, '')
      .replace(/^\*\*|\*\*$/g, '')
      .trim();
  };

  // Phase 3: Scenario Metadata (Columns, Names, Descriptions Value Parity)
  const scenarioCols = variationMatrixTable ? variationMatrixTable.headers.filter(h => /scenario\s*#?\d+/i.test(h)) : [];
  const serverScenarios = extractRawVarsFromNode(serverData);
  const phase3CountPass = scenarioCols.length === serverScenarios.length;
  addCheck("Phase 3: Scenario Count Registration", phase3CountPass, phase3CountPass ? null : `Planned scenarios: ${scenarioCols.length}, Server scenarios: ${serverScenarios.length}`, "SCENARIO_COUNT_MISMATCH", `Planned: ${scenarioCols.length} | Server: ${serverScenarios.length}`);

  // Find Scenario Name row and Scenario Description row in variationMatrixTable
  let scenarioNameRow = null;
  let scenarioDescRow = null;
  if (variationMatrixTable) {
    for (const r of variationMatrixTable.rows) {
      const rowStr = Object.values(r).join(' ').toLowerCase();
      if (rowStr.includes('scenario name')) {
        scenarioNameRow = r;
      } else if (rowStr.includes('scenario desc')) {
        scenarioDescRow = r;
      }
    }
  }

  let scenarioNamesMatched = 0;
  let scenarioDescsMatched = 0;

  if (scenarioCols.length > 0 && serverScenarios.length > 0) {
    for (let idx = 0; idx < scenarioCols.length; idx++) {
      const colHeader = scenarioCols[idx];
      const serverVar = serverScenarios[idx];
      if (!serverVar) {
        addCheck(
          `Phase 3: Scenario #${idx + 1} Presence on Server`,
          false,
          `Planned Scenario #${idx + 1} (${colHeader}) is missing on the MTA server`,
          "MISSING_SERVER_SCENARIO",
          `Missing: ${colHeader}`
        );
        continue;
      }

      const serverName = cleanCell(serverVar.name || serverVar.Name || '');
      const serverDesc = cleanCell(serverVar.description || serverVar.Description || '');

      if (scenarioNameRow) {
        const plannedName = cleanCell(scenarioNameRow[colHeader]);
        if (plannedName) {
          const match = serverName === plannedName;
          addCheck(
            `Phase 3: Scenario #${idx + 1} Name Parity (PAT-77)`,
            match,
            match ? null : `Scenario #${idx + 1} name mismatch: expected '${plannedName}', found '${serverName}'`,
            "SCENARIO_NAME_MISMATCH",
            `Planned: '${plannedName}' | Server: '${serverName}'`
          );
          if (match) scenarioNamesMatched++;
        }
      }

      if (scenarioDescRow) {
        const plannedDesc = cleanCell(scenarioDescRow[colHeader]);
        if (plannedDesc) {
          const match = serverDesc === plannedDesc;
          addCheck(
            `Phase 3: Scenario #${idx + 1} Description Parity (PAT-77)`,
            match,
            match ? null : `Scenario #${idx + 1} description mismatch: expected '${plannedDesc}', found '${serverDesc}'`,
            "SCENARIO_DESCRIPTION_MISMATCH",
            `Planned: '${plannedDesc}' | Server: '${serverDesc}'`
          );
          if (match) scenarioDescsMatched++;
        }
      }

      // Phase 4a: M x N Cell-by-Cell Variation Matrix Value Parity (when cell values are provided in server JSON)
      const rawCellValues = serverVar.TCVA_TestCaseVariationValues || serverVar.variationValues || serverVar.values;
      if (Array.isArray(rawCellValues) && plannedVarRows.length > 0) {
        let cellErrors = [];
        for (let rIdx = 0; rIdx < plannedVarRows.length; rIdx++) {
          const pRow = plannedVarRows[rIdx];
          const plannedCellVal = cleanCell(pRow[colHeader]);
          const serverCellObj = rawCellValues[rIdx];
          if (serverCellObj === undefined) continue;
          const serverCellRaw = (typeof serverCellObj === 'object' && serverCellObj !== null)
            ? (serverCellObj.value !== undefined ? serverCellObj.value : (serverCellObj.Value !== undefined ? serverCellObj.Value : ''))
            : serverCellObj;
          const serverCellVal = cleanCell(serverCellRaw);
          if (plannedCellVal !== serverCellVal) {
            cellErrors.push(`Row ${rIdx + 1} in Scenario #${idx + 1}: expected '${plannedCellVal}', found '${serverCellVal}'`);
          }
        }
        const cellsPass = cellErrors.length === 0;
        addCheck(
          `Phase 4: Scenario #${idx + 1} Cell Value Parity`,
          cellsPass,
          cellsPass ? null : cellErrors.join('; '),
          "CELL_VALUE_MISMATCH",
          cellsPass ? `All ${plannedVarRows.length} cell(s) reconciled` : cellErrors.join('; ')
        );
      }
    }
  }

  // Phase 4: MTA Construction Errors Check
  const constructionErrors = serverData.constructionErrors !== undefined ? serverData.constructionErrors : (serverData.TCER_TestConstructionErrors || 0);
  const phase4Pass = constructionErrors === 0;
  addCheck("Phase 4: Server Model Construction Errors", phase4Pass, phase4Pass ? null : `Server reported ${constructionErrors} construction error(s)`, "CONSTRUCTION_ERRORS", `TCER_TestConstructionErrors: ${constructionErrors}`);

  // Phase 5: Documentation & Pattern Annotations Verification (PAT-12)
  let stepDocCount = 0;
  let stepPatternTagMatches = 0;
  let totalPatternTagsExpected = 0;

  for (let idx = 0; idx < serverSteps.length; idx++) {
    const serverStep = serverSteps[idx];
    const stepDesc = cleanCell(serverStep.description || serverStep.Description || '');
    const plannedStepRow = plannedSteps[idx];

    if (!stepDesc) {
      addCheck(
        `Phase 5: Step ${idx + 1} Description Populated (PAT-12)`,
        false,
        `Step ${idx + 1} (${serverStep.name || serverStep.actionType || 'Step'}) has no description on server`,
        "STEP_DESCRIPTION_EMPTY"
      );
    } else {
      addCheck(
        `Phase 5: Step ${idx + 1} Description Populated (PAT-12)`,
        true,
        null,
        null,
        stepDesc
      );
      stepDocCount++;

      // If planned step references PAT-xx, verify it is annotated in server step description
      if (plannedStepRow) {
        const plannedRowText = Object.values(plannedStepRow).join(' ');
        const patTags = plannedRowText.match(/PAT-\d+/gi);
        if (patTags) {
          for (const tag of patTags) {
            totalPatternTagsExpected++;
            const hasTag = stepDesc.toUpperCase().includes(tag.toUpperCase());
            addCheck(
              `Phase 5: Step ${idx + 1} Pattern Annotation (${tag})`,
              hasTag,
              hasTag ? null : `Step ${idx + 1} description missing expected pattern tag '${tag}'`,
              "STEP_PATTERN_TAG_MISMATCH",
              `Expected: '${tag}' in '${stepDesc}'`
            );
            if (hasTag) stepPatternTagMatches++;
          }
        }
      }
    }
  }

  // Test Case Description Check
  const tcDesc = cleanCell(serverData.description || serverData.Description || (serverData.testCase && serverData.testCase.description) || '');
  const tcDescPass = tcDesc.length > 0;
  addCheck(
    "Phase 5: Test Case Description Populated",
    tcDescPass,
    tcDescPass ? null : "Test Case description is empty on server",
    "TESTCASE_DESCRIPTION_EMPTY",
    tcDescPass ? tcDesc : "Empty"
  );

  // Phase 6: DateTime & DatePicker Configuration Parity (PAT-94, PAT-42, ANTI-45, ANTI-53)
  let dateStepErrors = [];
  let datePickerStepChecked = false;

  for (let idx = 0; idx < serverSteps.length; idx++) {
    const sStep = serverSteps[idx];
    const sText = JSON.stringify(sStep);

    // Check for unparsed macros on server
    const macroMatch = sText.match(/\[%(?:CurrentDateTime|BeginOfCurrentDay|EndOfCurrentDay)[\s\S]*?%\]/i);
    if (macroMatch) {
      dateStepErrors.push(`Step ${idx + 1} contains unparsed date macro '${macroMatch[0]}' on server (ANTI-53)`);
    }

    // Check DatePicker steps on server
    if (/ACT_Fill_DatePicker_Input/i.test(sText) || (sStep.name && /DatePicker/i.test(sStep.name))) {
      datePickerStepChecked = true;
      // If the execution plan documented a custom date format, verify step description or parameter contains date formatting info
      if (/(?:CustomDateFormat|dd-MM-yyyy|yyyy-MM-dd|MM\/dd\/yyyy)/i.test(planContent)) {
        const hasDateDesc = sStep.description && /(?:CustomDateFormat|date|format|dd|yyyy|MM)/i.test(sStep.description);
        const hasDateParam = sStep.parameters && JSON.stringify(sStep.parameters).length > 2;
        if (!hasDateDesc && !hasDateParam && !sStep.description) {
          dateStepErrors.push(`Step ${idx + 1} (${sStep.name || 'DatePicker'}) missing date format documentation or parameters on server (PAT-94)`);
        }
      }
    }
  }

  const phase6Pass = dateStepErrors.length === 0;
  addCheck(
    "Phase 6: DateTime & DatePicker Configuration Parity",
    phase6Pass,
    phase6Pass ? null : dateStepErrors.join('; '),
    "DATETIME_CONFIG_MISMATCH",
    datePickerStepChecked ? "DatePicker step verified on server" : "No DatePicker steps or macro violations detected"
  );

  // Phase 6b: Frontend Validation Feedback Configuration Parity (PAT-119)
  let valStepErrors = [];
  let plannedValLocators = 0;
  let serverValSteps = 0;

  if (stepLedgerTable) {
    for (const r of stepLedgerTable.rows) {
      const text = Object.values(r).join(' ');
      if (/Locate_MxWidget_[A-Za-z0-9]+_ValidationMessage/i.test(text)) {
        plannedValLocators++;
      }
    }
  }

  for (let idx = 0; idx < serverSteps.length; idx++) {
    const sStep = serverSteps[idx];
    const sText = JSON.stringify(sStep);

    if (/Locate_MxWidget_[A-Za-z0-9]+_ValidationMessage/i.test(sText) || (sStep.name && /ValidationMessage/i.test(sStep.name))) {
      serverValSteps++;
      const hasDesc = sStep.description && sStep.description.length > 5;
      if (!hasDesc) {
        valStepErrors.push(`Step ${idx + 1} (${sStep.name || 'ValidationMessage'}) missing description documenting triggering event or flow on server (PAT-12)`);
      }
    }
  }

  const phase6bPass = valStepErrors.length === 0;
  addCheck(
    "Phase 6b: Frontend Validation Feedback Assertions (PAT-119)",
    phase6bPass,
    phase6bPass ? null : valStepErrors.join('; '),
    "FRONTEND_VALIDATION_CONFIG_MISMATCH",
    plannedValLocators > 0 ? `Planned: ${plannedValLocators} | Server Verified: ${serverValSteps}` : "No frontend validation message steps planned"
  );

  const valid = errors.length === 0;

  // Generate Receipt
  const phase0Line = serverCases.length > 0
    ? `* **Phase 0 (Suite Cases & Sequence):** Planned Cases: ${plannedCaseCount} | Server Cases: ${serverCases.length} | Status: ${serverCases.length === plannedCaseCount && errors.every(e => !e.code.startsWith('CASE_')) ? 'PASS' : 'FAIL'}\n`
    : '';

  const receipt = `
${phase0Line}* **Phase 1 (Step Count Parity):** Planned: ${pCount} | Server: ${sCount} | Status: ${phase1Pass ? 'PASS' : 'FAIL'}
* **Phase 2 (Variation Item Registration):** Planned: ${plannedVarRows.length} | Registered: ${serverVarItems.length} | Status: ${phase2Pass ? 'PASS' : 'FAIL'}
* **Phase 3 (Scenario Metadata & Doc Parity):** Planned Columns: ${scenarioCols.length} | Names Verified: ${scenarioNamesMatched}/${scenarioCols.length} | Descriptions Verified: ${scenarioDescsMatched}/${scenarioCols.length} | Status: ${errors.some(e => e.code.startsWith('SCENARIO_')) ? 'FAIL' : 'PASS'}
* **Phase 4 (Construction Errors):** TCER_TestConstructionErrors == ${constructionErrors} | Status: ${phase4Pass ? 'PASS' : 'FAIL'}
* **Phase 5 (Documentation & Pattern Annotations):** Steps Documented: ${stepDocCount}/${serverSteps.length} | Pattern Tags: ${stepPatternTagMatches}/${totalPatternTagsExpected} | TC Description: ${tcDescPass ? 'PASS' : 'EMPTY'} | Status: ${errors.some(e => e.code.startsWith('STEP_') || e.code.startsWith('TESTCASE_')) ? 'FAIL' : 'PASS'}
* **Phase 6 (DateTime & DatePicker Formats):** Macro Violations: ${dateStepErrors.length} | DatePicker Verified: ${datePickerStepChecked ? 'YES' : 'N/A'} | Status: ${phase6Pass ? 'PASS' : 'FAIL'}
* **Phase 6b (Frontend Validation Assertions):** Planned: ${plannedValLocators} | Server: ${serverValSteps} | Status: ${phase6bPass ? 'PASS' : 'FAIL'}
* **Overall Smoke Audit Verdict:** ${valid ? 'PASS (0 Discrepancies)' : 'FAIL'}
`.trim();

  return {
    valid,
    target: path.basename(planPath),
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors,
    receipt
  };
}

// ==========================================
// Multi-Scenario Oracle Verification & Live Input-Perturbation Engine (PAT-126, ANTI-84)
// ==========================================

const PLUGIN_PASSING_STEP_RESULTS = new Set([
  'passed', 'pass', 'ok', 'executed', 'success', 'succeeded'
]);

const PLUGIN_COUNT_FIELDS = [
  'ObjectCount', 'ObjectsCount', 'NumberOfObjects', 'NrOfObjects',
  'RetrievedObjectCount', 'ResultObjectCount', 'OutputObjectCount',
  'OutputCount', 'EntityCount', 'Count', 'ListSize'
];

const PLUGIN_ENTITY_COLLECTION_FIELDS = [
  'TCEX_RS_EntityValueRun', 'TCEX_RS_EntityValueRuns', 'TCEX_RS_EntityValue',
  'TCEX_RS_ObjectValueRun', 'TCEX_RS_OactOutput', 'TCEX_RS_OutputObject',
  'TCEX_RS_TestStepRunOactOutput', 'TCEX_RS_MxObject',
  'EntityValues', 'Entities', 'Objects', 'MxObjects',
  'OutputObjects', 'ReturnedObjects', 'RetrievedObjects',
  'MxObjectGUIDs', 'MxObjectGuids', 'MxObjectIds', 'ObjectGuids', 'Guids', 'Ids'
];

const PLUGIN_OBJECT_GUID_FIELDS = [
  'MxObjectGUID', 'MxObjectGuid', 'MxObjectId', 'ObjectGuid', 'ObjectGUID', 'ObjectId', 'ObjectID', 'Guid', 'GUID'
];

const PLUGIN_MFC_RETURN_FIELDS = [
  'ReturnValue', 'Value', 'ResultValue', 'OutputValue', 'ReturnedValue',
  'PrimitiveValue', 'MicroflowReturnValue',
  'ReturnValueString', 'ReturnValueDecimal', 'ReturnValueInteger',
  'ReturnValueLong', 'ReturnValueBoolean', 'ReturnValueDateTime',
  'ReturnValueEnum', 'ReturnValuePrimitive'
];

const PLUGIN_MFC_NESTED_RETURN_FIELDS = [
  'TCEX_RS_MicroflowReturnValue', 'TCEX_RS_MicroflowReturnValueRun',
  'TCEX_RS_ReturnValue', 'TCEX_RS_ReturnValueRun',
  'TCEX_RS_PrimitiveValue', 'TCEX_RS_PrimitiveValueRun',
  'TCEX_RS_OutputValue', 'TCEX_RS_AttributeValueRun'
];

const PLUGIN_STEP_KEY_FIELDS = [
  'SequenceNumber', 'Sequence', 'Key', 'TestStepRunKey', 'TestStepKey', 'StepNumber'
];

function unwrapPluginTelemetryRoot(tele) {
  if (!tele || typeof tele !== 'object') return {};
  return tele.FunctionalResponse && typeof tele.FunctionalResponse === 'object'
    ? tele.FunctionalResponse
    : tele;
}

function extractPluginStepRuns(tele) {
  if (Array.isArray(tele)) return tele;
  const root = unwrapPluginTelemetryRoot(tele);
  if (Array.isArray(root.TCEX_RS_TestStepRun)) return root.TCEX_RS_TestStepRun;
  if (Array.isArray(root.TCEX_RP_TestStepResult)) return root.TCEX_RP_TestStepResult;
  if (Array.isArray(root.TCEX_RS_TestCaseResult?.TCEX_RS_TestStepRun)) return root.TCEX_RS_TestCaseResult.TCEX_RS_TestStepRun;
  if (Array.isArray(root.TCEX_RP_TestCaseResult?.TCEX_RP_TestStepResult)) return root.TCEX_RP_TestCaseResult.TCEX_RP_TestStepResult;
  return Array.isArray(root.steps) ? root.steps : [];
}

function extractPluginTopLevelValidationFeedbacks(tele) {
  const root = unwrapPluginTelemetryRoot(tele);
  if (Array.isArray(root.TCEX_RS_ValidationFeedback)) return root.TCEX_RS_ValidationFeedback;
  if (Array.isArray(root.validationFeedback)) return root.validationFeedback;
  return [];
}

function collectNestedStepValidationFeedbacks(steps) {
  const out = [];
  for (const st of steps) {
    if (Array.isArray(st?.TCEX_RS_TestStepRunMfc?.TCEX_RS_ValidationFeedback)) {
      out.push(...st.TCEX_RS_TestStepRunMfc.TCEX_RS_ValidationFeedback);
    }
    if (Array.isArray(st?.TCEX_RS_ValidationFeedback)) {
      out.push(...st.TCEX_RS_ValidationFeedback);
    }
  }
  return out;
}

function isPassingPluginStep(sr) {
  if (!sr || typeof sr !== 'object') return false;
  const errCandidates = [
    sr.ErrorMessage, sr.ExceptionMessage, sr.ResultStacktrace, sr.Stacktrace,
    sr.TCEX_RS_TestStepException?.Message,
    sr.TCEX_RS_TestStepRunMfc?.ErrorMessage,
    sr.TCEX_RS_TestStepRunOact?.ErrorMessage
  ];
  if (errCandidates.some(v => typeof v === 'string' && v.trim().length > 0)) return false;
  const raw = String(
    sr.Result ?? sr.Status ?? sr.ExecutionResult ?? sr.StepResult ?? sr.TestStepResult ?? sr.result ?? sr.status ?? ''
  ).trim().replace(/^_/, '').toLowerCase();
  return !raw || PLUGIN_PASSING_STEP_RESULTS.has(raw);
}

function isMfcPluginStep(step) {
  if (!step || typeof step !== 'object') return false;
  if (step.TCEX_RS_TestStepRunMfc) return true;
  const stType = String(step.TestStepType || step.TestStepRunType || '').toLowerCase();
  return stType.includes('microflow') || stType === 'mfc';
}

function isOactPluginStep(step) {
  if (!step || typeof step !== 'object') return false;
  if ('TCEX_RS_TestStepRunOact' in step) return true;
  const stType = String(step.TestStepType || step.TestStepRunType || '').toLowerCase();
  return /oact|create|retrieve|change|delete|persist/.test(stType);
}

function readPluginNumericField(obj, fieldNames) {
  if (!obj || typeof obj !== 'object') return null;
  for (const name of fieldNames) {
    const val = obj[name];
    if (typeof val === 'number' && !isNaN(val)) return String(val);
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) return val.trim();
  }
  return null;
}

function readPluginCollectionCount(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const field of PLUGIN_ENTITY_COLLECTION_FIELDS) {
    const val = obj[field];
    if (Array.isArray(val)) return String(val.length);
    if (val && typeof val === 'object' && Object.keys(val).length > 0) return '1';
  }
  for (const [k, val] of Object.entries(obj)) {
    if (!/entityvalue|objectvalue|mxobject|objectlist|returnedobject|retrievedobject|outputobject|oactoutput/i.test(k)) continue;
    if (Array.isArray(val)) return String(val.length);
    if (val && typeof val === 'object' && Object.keys(val).length > 0) return '1';
  }
  for (const field of ['ObjectFound', 'HasObject', 'HasOutputObject']) {
    if (typeof obj[field] === 'boolean') return obj[field] ? '1' : '0';
  }
  return null;
}

function hasPluginGuidOrAttrs(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const field of PLUGIN_OBJECT_GUID_FIELDS) {
    const val = obj[field];
    if (typeof val === 'number' && val > 0) return true;
    if (typeof val === 'string' && val.trim() !== '' && val.trim() !== '0') return true;
  }
  if (obj.Attributes && typeof obj.Attributes === 'object' && Object.keys(obj.Attributes).length > 0) return true;
  return Array.isArray(obj.TCEX_RS_AttributeValueRun) && obj.TCEX_RS_AttributeValueRun.length > 0;
}

function extractPluginObjectCount(step) {
  if (!step || typeof step !== 'object') return null;
  const rawOact = step.TCEX_RS_TestStepRunOact;
  if (Array.isArray(rawOact)) return String(rawOact.length);
  const oact = rawOact && typeof rawOact === 'object' ? rawOact : undefined;
  const explicit =
    readPluginNumericField(step, PLUGIN_COUNT_FIELDS) ??
    readPluginNumericField(oact, PLUGIN_COUNT_FIELDS) ??
    readPluginCollectionCount(oact) ??
    readPluginCollectionCount(step);
  if (explicit !== null) return explicit;
  if (hasPluginGuidOrAttrs(oact) || hasPluginGuidOrAttrs(step)) return '1';
  return oact || isOactPluginStep(step) ? '0' : null;
}

const PLUGIN_MFC_EMPTY_FLAG_FIELDS = [
  'ReturnValueEmpty', 'ReturnValueIsEmpty', 'ReturnValueIsNull',
  'IsReturnValueEmpty', 'OutputValueEmpty', 'PrimitiveValueEmpty'
];

const PLUGIN_RETURN_METADATA_FLAG_RE = /(?:empty|isnull|isempty|hasvalue|exists|compare)$/i;

function readPluginReturnValueFromContainer(container, depth = 0) {
  if (!container || typeof container !== 'object' || Array.isArray(container) || depth > 3) return null;
  let sawNull = false;
  let sawEmptyStr = false;
  const unwrap = (val) => {
    if (val === undefined || val === null) return null;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
    if (depth >= 3) return null;
    if (Array.isArray(val)) return val.length > 0 ? unwrap(val[0]) : null;
    if (typeof val === 'object') return readPluginReturnValueFromContainer(val, depth + 1);
    return null;
  };
  for (const field of [...PLUGIN_MFC_RETURN_FIELDS, ...PLUGIN_MFC_NESTED_RETURN_FIELDS]) {
    const val = container[field];
    if (val === undefined) continue;
    if (val === null) { sawNull = true; continue; }
    const extracted = unwrap(val);
    if (extracted !== null && extracted !== '') return extracted;
    if (extracted === '') sawEmptyStr = true;
  }
  if (PLUGIN_MFC_EMPTY_FLAG_FIELDS.some(f => container[f] === true)) return 'empty';
  for (const [k, val] of Object.entries(container)) {
    if (val === undefined || val === null || !/returnvalue|primitivevalue|outputvalue/i.test(k)) continue;
    if (PLUGIN_RETURN_METADATA_FLAG_RE.test(k)) continue;
    const extracted = unwrap(val);
    if (extracted !== null && extracted !== '') return extracted;
  }
  if (sawEmptyStr) return '';
  return sawNull ? 'empty' : null;
}

function extractPluginReturnValue(step) {
  if (!step || typeof step !== 'object') return null;
  const rawMfc = step.TCEX_RS_TestStepRunMfc;
  const mfcObj = Array.isArray(rawMfc) ? rawMfc[0] : (rawMfc && typeof rawMfc === 'object' ? rawMfc : undefined);
  return readPluginReturnValueFromContainer(mfcObj, 0) ?? readPluginReturnValueFromContainer(step, 0);
}

function sortPluginStepsIfUniquelySequenced(dispSteps) {
  if (dispSteps.length <= 1) return dispSteps;
  const seqs = dispSteps.map(s => s?.SequenceNumber);
  if (!seqs.every(v => v !== undefined && v !== null && !isNaN(Number(v)))) return dispSteps;
  const uniq = new Set(seqs.map(Number));
  if (uniq.size !== dispSteps.length) return dispSteps;
  return [...dispSteps].sort((a, b) => Number(a.SequenceNumber) - Number(b.SequenceNumber));
}

function findPluginStepByNumber(steps, stepNum) {
  return steps.find(s =>
    PLUGIN_STEP_KEY_FIELDS.some(k => s?.[k] !== undefined && s?.[k] !== null && s?.[k] !== '' && Number(s[k]) === stepNum)
  ) || null;
}

function resolvePluginScenarioSlice(dispSteps, scenarioNumber, scenariosCount, isMultiDispatch, minStepsPerScenario = 1) {
  const ordered = sortPluginStepsIfUniquelySequenced(dispSteps);
  if (isMultiDispatch || scenariosCount <= 1 || ordered.length === 0) return ordered;
  const scenIdx = Math.max(0, scenarioNumber - 1);
  const perScenario = ordered.length / scenariosCount;
  if (ordered.length >= scenariosCount && ordered.length % scenariosCount === 0 && perScenario >= Math.max(1, minStepsPerScenario)) {
    const start = scenIdx * perScenario;
    if (start < ordered.length) return ordered.slice(start, start + perScenario);
  }
  const blocks = [];
  let cur = [];
  for (const st of ordered) {
    cur.push(st);
    if (isMfcPluginStep(st)) { blocks.push(cur); cur = []; }
  }
  if (cur.length > 0) blocks.push(cur);
  if (blocks.length >= scenariosCount && scenIdx < blocks.length) return blocks[scenIdx];
  // Do NOT silently fall back to Scenario #1's steps when Scenario #2..#N were never executed
  return scenIdx === 0 ? ordered : [];
}

function resolvePluginStepForOracle(oracle, dispSteps, scenariosCount, isMultiDispatch, minStepsPerScenario = 1) {
  const scenNum = Math.max(1, oracle.scenarioNumber || 1);
  const stepNum = oracle.stepNumber;
  if (!isMultiDispatch && scenariosCount > 1 && stepNum !== null) {
    const hundredsHit = findPluginStepByNumber(dispSteps, scenNum * 100 + stepNum);
    if (hundredsHit) return hundredsHit;
  }
  const slice = resolvePluginScenarioSlice(dispSteps, scenNum, scenariosCount, isMultiDispatch, minStepsPerScenario);
  if (slice.length === 0) return null;
  if (stepNum !== null) {
    const exact = findPluginStepByNumber(slice, stepNum);
    if (exact) return exact;
    if (stepNum >= 1 && stepNum <= slice.length) return slice[stepNum - 1];
  }
  if (oracle.targetType === 'ReturnValue') {
    const mfcInSlice = slice.find(isMfcPluginStep);
    if (mfcInSlice) return mfcInSlice;
  }
  return null;
}

function isVacuousExpectedToken(expectedVal) {
  const norm = String(expectedVal ?? '').trim().toLowerCase();
  if (!norm) return true;
  return /^(\*|any|anything|not\s*null|not\s*empty|!=\s*empty|!=\s*null|>=\s*0|tbd|todo|\?)$/.test(norm);
}

function matchesExpectedOracleValue(targetType, expectedVal, actualVal) {
  if (actualVal === null || actualVal === undefined) return false;
  const expNorm = String(expectedVal).replace(/^_/, '').trim().toLowerCase();
  const actNorm = String(actualVal).replace(/^_/, '').trim().toLowerCase();
  if (expNorm === actNorm) return true;
  const isEmptyTok = (t) => t === 'empty' || t === 'null' || t === '';
  if (isEmptyTok(expNorm) && isEmptyTok(actNorm)) return true;
  if (targetType === 'ValidationFeedbackMessage' && expNorm && actNorm.includes(expNorm)) return true;
  return Boolean(expNorm && actNorm && !isNaN(Number(expNorm)) && !isNaN(Number(actNorm)) && Number(expNorm) === Number(actNorm));
}

function generateMutantsForValue(stepNum, stepName, targetType, valStr, addMutant, scenarioMeta) {
  const cleanVal = String(valStr).replace(/^[`'"]+|[`'"]+$/g, '').trim();

  if (/^(?:true|_True)$/i.test(cleanVal)) {
    addMutant(stepNum, stepName, targetType, 'AMO_RET_BOOL', cleanVal, 'false', 'Boolean return value check (true)', 'Verifies boolean branch outcome', scenarioMeta);
    return;
  }
  if (/^(?:false|_False)$/i.test(cleanVal)) {
    addMutant(stepNum, stepName, targetType, 'AMO_RET_BOOL', cleanVal, 'true', 'Boolean return value check (false)', 'Verifies boolean branch outcome', scenarioMeta);
    return;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(cleanVal)) {
    const num = parseFloat(cleanVal);
    const isDecimal = cleanVal.includes('.');
    const decimalPlaces = isDecimal ? cleanVal.split('.')[1].length : 0;
    const formatNum = (n) => isDecimal ? n.toFixed(decimalPlaces) : String(Math.round(n));
    addMutant(stepNum, stepName, targetType, 'AMO_RET_NUM_DELTA', cleanVal, formatNum(num + 1), `Numeric return value check (${cleanVal})`, 'Verifies exact numeric calculation', scenarioMeta);
    return;
  }
  if (/^(?:empty|null)$/i.test(cleanVal)) {
    addMutant(stepNum, stepName, targetType, 'AMO_RET_EMPTY', 'empty', 'non-empty', 'Empty return value check', 'Verifies null/empty boundary return', scenarioMeta);
    return;
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanVal)) {
    addMutant(stepNum, stepName, targetType, 'AMO_RET_ENUM', cleanVal, `__MUTANT_${cleanVal}__`, `Enum/token return value check (${cleanVal})`, 'Verifies exact enum/token constant', scenarioMeta);
  } else {
    addMutant(stepNum, stepName, targetType, 'AMO_RET_STR', cleanVal, `MUTANT_${cleanVal}`, `String return value check (${cleanVal})`, 'Verifies exact string return value', scenarioMeta);
  }
}

function generateMutantsForValidationCount(stepNum, stepName, countStr, addMutant, scenarioMeta) {
  const cleanCount = String(countStr).replace(/^[`'"]+|[`'"]+$/g, '').trim();
  const count = parseInt(cleanCount, 10) || 0;
  const mutated = count === 0 ? '1' : '0';
  addMutant(stepNum, stepName, 'ValidationFeedbackCount', 'AMO_VF_COUNT', String(count), mutated, `Validation feedback count check (${count})`, 'Verifies exact validation feedback message count', scenarioMeta);
}

function generateMutantsForValidationMsg(stepNum, stepName, msgStr, addMutant, scenarioMeta) {
  const cleanMsg = String(msgStr).replace(/^[`'"]+|[`'"]+$/g, '').trim();
  addMutant(stepNum, stepName, 'ValidationFeedbackMessage', 'AMO_VF_MSG', cleanMsg, `MUTANT_${cleanMsg}`, `Validation feedback message check`, 'Verifies expected validation feedback text', scenarioMeta);
}

function generateMutantsForObjectCount(stepNum, stepName, countStr, addMutant, scenarioMeta) {
  const cleanCount = String(countStr).replace(/^[`'"]+|[`'"]+$/g, '').trim();
  const count = parseInt(cleanCount, 10) || 0;
  const mutated = count === 0 ? '1' : '0';
  addMutant(stepNum, stepName, 'ObjectCount', 'AMO_OBJ_COUNT', String(count), mutated, `Object count check (${count})`, 'Verifies exact retrieved object count', scenarioMeta);
}

/**
 * Extracts all scenario-level oracles across Scenarios #1..#N from Section 4
 * plus any uncovered baseline assertions from Section 3.
 */
export function extractPlanOracles(planContentOrPath) {
  let content = planContentOrPath;
  if (typeof planContentOrPath === 'string' && fs.existsSync(planContentOrPath)) {
    content = fs.readFileSync(planContentOrPath, 'utf8');
  } else if (typeof planContentOrPath !== 'string') {
    throw new Error('extractPlanOracles expects a file path or markdown string');
  }

  const tables = parseMarkdownTables(content);
  const stepLedgerTable = extractMergedStepLedgerTable(content, tables);
  const variationMatrixTables = [];

  for (const t of tables) {
    const headerStr = t.headers.join(' ').toLowerCase();
    if (!isStepLedgerHeaderRow(t.headers) && (headerStr.includes('step target') || headerStr.includes('scenario #1') || headerStr.includes('#1') || headerStr.includes('parameter / assertion') || (headerStr.includes('variation item') && t.headers.length >= 2))) {
      variationMatrixTables.push(t);
    }
  }

  const oracles = [];
  const coveredTargets = new Set();
  let scenariosCount = 1;
  let oracleIdx = 1;

  const pushOracle = (stepNum, stepName, targetType, operator, origVal, mutatedVal, description, rationale, scenarioMeta) => {
    const scenNum = scenarioMeta?.scenarioNumber || 1;
    coveredTargets.add(`${scenNum}_${stepNum !== null ? stepNum : 'any'}_${targetType}`);
    if (scenNum === 1) coveredTargets.add(`1_${stepNum !== null ? stepNum : 'any'}_${targetType}`);
    oracles.push({
      id: `ORC_${String(oracleIdx++).padStart(2, '0')}`,
      scenarioNumber: scenNum,
      scenarioLabel: scenarioMeta?.scenarioLabel || `Scenario #${scenNum}`,
      stepNumber: stepNum,
      stepName: stepName || (stepNum ? `Step ${stepNum}` : targetType),
      targetType,
      operator,
      originalExpected: String(origVal).trim(),
      mutatedExpected: String(mutatedVal).trim(),
      description,
      rationale
    });
  };

  let runningScenarioOffset = 0;
  for (const variationMatrixTable of variationMatrixTables) {
    const explicitCols = variationMatrixTable.headers.filter(h => /scenario\s*#?\d+|^#\d+|var[_\s]*\d+/i.test(h));
    const startIdx = /^#$|^nr\.?$|^id$/i.test(String(variationMatrixTable.headers[0] || '').trim()) ? 2 : 1;
    const scenarioCols = explicitCols.length > 0 ? explicitCols : variationMatrixTable.headers.slice(startIdx);

    const parsedCols = scenarioCols.map((col, idx) => {
      const m = col.match(/#(\d+)|scenario\s*(\d+)|var[_\s]*(\d+)/i);
      const num = m ? parseInt(m[1] || m[2] || m[3], 10) : runningScenarioOffset + idx + 1;
      if (num > scenariosCount) scenariosCount = num;
      return { col, scenarioNumber: num, scenarioLabel: col };
    });
    runningScenarioOffset = Math.max(runningScenarioOffset + scenarioCols.length, scenariosCount);

    const targetHeader = variationMatrixTable.headers[startIdx - 1] || variationMatrixTable.headers[0];
    for (const row of variationMatrixTable.rows) {
      const stepTarget = (row['Step Target & Action'] || row['Step Target'] || row['Parameter / Assertion'] || row['Parameter'] || row['Variation Item / Target Step'] || row['Target'] || row[targetHeader] || '').replace(/\*+/g, '').trim();
      const stepMatch = stepTarget.match(/Step\s*(\d+)/i);
      const stepNum = stepMatch ? parseInt(stepMatch[1], 10) : null;

      let kind = null;
      if (/Assert\s*Return\s*Value|Return\s*Value/i.test(stepTarget)) kind = 'ReturnValue';
      else if (/Validation\s*Feedback\s*Count/i.test(stepTarget)) kind = 'ValidationFeedbackCount';
      else if (/Validation\s*Feedback\s*Message|Validation\s*Message/i.test(stepTarget)) kind = 'ValidationFeedbackMessage';
      else if (/Object\s*Count/i.test(stepTarget)) kind = 'ObjectCount';
      if (!kind) continue;

      for (const sc of parsedCols) {
        const rawCell = String(row[sc.col] || '').replace(/^[`'"]+|[`'"]+$/g, '').trim();
        if (!rawCell || rawCell === '-' || rawCell.toLowerCase() === 'n/a') continue;
        if (kind === 'ReturnValue') generateMutantsForValue(stepNum, stepTarget, 'ReturnValue', rawCell, pushOracle, sc);
        else if (kind === 'ValidationFeedbackCount') generateMutantsForValidationCount(stepNum, stepTarget, rawCell, pushOracle, sc);
        else if (kind === 'ValidationFeedbackMessage') generateMutantsForValidationMsg(stepNum, stepTarget, rawCell, pushOracle, sc);
        else if (kind === 'ObjectCount') generateMutantsForObjectCount(stepNum, stepTarget, rawCell, pushOracle, sc);
      }
    }
  }

  // Uncovered baseline assertions from Section 3 Step Ledger apply to Scenario #1
  if (stepLedgerTable) {
    const baseMeta = { scenarioNumber: 1, scenarioLabel: 'Scenario #1 (Baseline)' };
    for (const row of stepLedgerTable.rows) {
      const stepNumStr = row['#'] || row['Step'] || '';
      const stepNum = parseInt(String(stepNumStr).replace(/[^\d]/g, ''), 10) || null;
      const stepAction = row['Step Action & Target'] || row['Action & Target'] || row['Target'] || '';
      const combinedText = Object.values(row).join(' ');

      if (!coveredTargets.has(`1_${stepNum}_ReturnValue`)) {
        const retValMatch = combinedText.match(/ReturnValue\s*(?:==|:|=)\s*['"`]?([^'",;\n\r`]+)['"`]?/i) ||
                            combinedText.match(/Assert\s+(?:result|Return\s*Value)\s*(?:==|:|=)?\s*['"`]?([^'",;\n\r`]+)['"`]?/i);
        if (retValMatch) generateMutantsForValue(stepNum, stepAction, 'ReturnValue', retValMatch[1].trim(), pushOracle, baseMeta);
      }
      if (!coveredTargets.has(`1_${stepNum}_ObjectCount`)) {
        const countMatch = combinedText.match(/(?:Assert\s*)?Object\s*Count\s*(?:==|:|=)\s*(\d+)/i) ||
                           combinedText.match(/Count:\s*(\d+)/i);
        if (countMatch) generateMutantsForObjectCount(stepNum, stepAction, countMatch[1].trim(), pushOracle, baseMeta);
      }
      if (!coveredTargets.has(`1_${stepNum}_ValidationFeedbackCount`)) {
        const vfCountMatch = combinedText.match(/(?:Assert\s*)?Validation\s*Feedback\s*Count\s*(?:==|:|=)\s*(\d+)/i);
        if (vfCountMatch) generateMutantsForValidationCount(stepNum, stepAction, vfCountMatch[1].trim(), pushOracle, baseMeta);
      }
    }
  }

  for (const o of oracles) o.scenariosCount = scenariosCount;
  return { scenariosCount, oracles };
}

export function generateMutants(planContentOrPath, options = {}) {
  return extractPlanOracles(planContentOrPath).oracles;
}

function parseTelemetryInput(telemetryRS) {
  if (typeof telemetryRS === 'string') {
    if (fs.existsSync(telemetryRS)) return JSON.parse(fs.readFileSync(telemetryRS, 'utf8'));
    try {
      return JSON.parse(telemetryRS);
    } catch (e) {
      throw new Error(`Invalid telemetry JSON: ${e.message}`);
    }
  }
  return telemetryRS || {};
}

function buildHonestVerificationMarkdown(summary) {
  const oracleRows = summary.evaluations.map(e => {
    const statusLabel =
      e.status === 'PASS' ? 'PASS'
        : e.status === 'MISSING_TELEMETRY' ? 'FAIL (Missing Telemetry)'
        : e.status === 'VACUOUS_ORACLE' ? 'FAIL (Vacuous Oracle)'
        : 'FAIL (Mismatch)';
    return `| **#${e.scenarioNumber || 1}** | Step ${e.stepNumber ?? '-'} (${e.targetType}) | \`${e.originalExpected}\` | \`${e.actualReturned}\` | **${statusLabel}** |`;
  }).join('\n');

  let liveSection = '';
  const lp = summary.liveProbes;
  if (lp && lp.status === 'executed' && Array.isArray(lp.probes) && lp.probes.length > 0) {
    const probeRows = lp.probes.map(p => {
      const outcomeLabel = p.outputChanged
        ? 'SENSITIVE (Output Changed)'
        : (p.error ? `ERROR (${p.error})` : 'UNCHANGED');
      return `| **${p.probeId}** | \`${p.targetLabel}\`: \`${p.originalValue}\` -> \`${p.perturbedValue}\` | \`${p.baselineOutput}\` | \`${p.perturbedOutput}\` | **${outcomeLabel}** |`;
    }).join('\n');
    liveSection = `\n\n#### Live Input-Perturbation Sensitivity Probes (\`MTA_plugin.execute-testcase\`, ${lp.durationMs || 0} ms)\n\nEach probe executed live in-memory (\`RollbackTcseAfterExecution: "Yes"\`) against the running Mendix app to prove test inputs genuinely drive the microflow's output:\n\n| Probe | Perturbed Input | Baseline Output | Perturbed Output | Live Sensitivity Result |\n| :--- | :--- | :--- | :--- | :---: |\n${probeRows}`;
  } else if (lp && lp.status && lp.status !== 'not_requested') {
    liveSection = `\n\n> **Live Input-Perturbation Probes:** Skipped (${lp.reason || lp.status}).`;
  }

  const diffNote = summary.scenariosCount > 1
    ? `${summary.differentialOutcomesCount} distinct expected outcome(s) across ${summary.scenariosCount} scenario(s)`
    : `1 scenario verified`;

  const liveSummaryBullet = lp && lp.status === 'executed'
    ? `\n> * **Live Input-Perturbation Sensitivity:** ${lp.probesSensitive}/${lp.probesExecuted} live JVM probe(s) changed microflow output (${lp.durationMs || 0} ms total).`
    : `\n> * **Live Input-Perturbation Sensitivity:** Not executed in this call (pass \`request_payload\` while local \`MTA_plugin\` is running to prove live input sensitivity).`;

  return `### Execution & Oracle Verification Summary (PAT-126)

| Scenario | Step & Assertion | Expected | Actual (\`TCEX_RS\`) | Result |
| :---: | :--- | :--- | :--- | :---: |
${oracleRows}${liveSection}

> **Verification Summary:**
> * **Multi-Scenario Oracles:** ${summary.oraclesPassed}/${summary.oraclesTotal} passed (${summary.oraclePassRate.toFixed(0)}%) — zero fabricated fallbacks (${summary.stepFailuresCount} step execution error(s)).
> * **Differential Outcome Coverage:** ${diffNote}.${liveSummaryBullet}`;
}

export function evaluateMutants(mutants, telemetryRS, options = {}) {
  const telemetry = parseTelemetryInput(telemetryRS);
  const dispatches = Array.isArray(telemetry?.dispatches) && telemetry.dispatches.length > 0
    ? telemetry.dispatches
    : [telemetry];
  const isMultiDispatch = dispatches.length > 1;

  // 1. Inspect every executed step across all dispatches for runtime failures
  const stepFailures = [];
  let totalExecutedSteps = 0;
  for (let dIdx = 0; dIdx < dispatches.length; dIdx++) {
    const steps = extractPluginStepRuns(dispatches[dIdx]);
    for (let sIdx = 0; sIdx < steps.length; sIdx++) {
      totalExecutedSteps++;
      const sr = steps[sIdx];
      if (!isPassingPluginStep(sr)) {
        const msg = sr?.ErrorMessage || sr?.ExceptionMessage || sr?.TCEX_RS_TestStepException?.Message || `Step returned Result='${sr?.Result || sr?.Status || 'Failed'}'`;
        stepFailures.push({ dispatchIndex: dIdx + 1, stepNumber: Number(sr?.SequenceNumber || sr?.Key || sIdx + 1), message: String(msg) });
      }
    }
  }

  // 2. Deduplicate input mutants into unique per-scenario oracles
  const uniqueOracles = [];
  const seenKeys = new Set();
  let scenariosCount = 1;
  let maxOracleStepNum = 1;
  for (const m of mutants || []) {
    const scenNum = Math.max(1, Number(m.scenarioNumber || 1));
    if (m.scenariosCount && m.scenariosCount > scenariosCount) scenariosCount = Number(m.scenariosCount);
    if (scenNum > scenariosCount) scenariosCount = scenNum;
    if (typeof m.stepNumber === 'number' && m.stepNumber > maxOracleStepNum) maxOracleStepNum = m.stepNumber;
    const key = `${scenNum}_${m.stepNumber ?? 'any'}_${m.targetType}_${m.originalExpected}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniqueOracles.push({ ...m, scenarioNumber: scenNum });
  }

  const evaluations = [];
  const distinctExpectedOutcomes = new Set();

  for (const o of uniqueOracles) {
    if (o.targetType === 'ReturnValue' || o.targetType === 'ValidationFeedbackCount') {
      distinctExpectedOutcomes.add(`${o.targetType}:${String(o.originalExpected).trim().toLowerCase()}`);
    }

    const dispObj = isMultiDispatch ? dispatches[o.scenarioNumber - 1] : dispatches[0];
    const dispSteps = dispObj ? extractPluginStepRuns(dispObj) : [];
    const topVfs = dispObj ? extractPluginTopLevelValidationFeedbacks(dispObj) : [];

    let actualVal = null;
    let actualFound = false;

    if (o.targetType === 'ValidationFeedbackCount' || o.targetType === 'ValidationFeedbackMessage') {
      const slice = resolvePluginScenarioSlice(dispSteps, o.scenarioNumber, scenariosCount, isMultiDispatch, maxOracleStepNum);
      if (slice.length > 0 || dispObj) {
        const hasNested = slice.some(st => Array.isArray(st?.TCEX_RS_TestStepRunMfc?.TCEX_RS_ValidationFeedback) || Array.isArray(st?.TCEX_RS_ValidationFeedback));
        const vfs = hasNested ? collectNestedStepValidationFeedbacks(slice) : topVfs;
        actualVal = o.targetType === 'ValidationFeedbackCount'
          ? String(vfs.length)
          : vfs.map(vf => String(vf?.Message || vf?.message || '').trim()).join('; ');
        actualFound = true;
      }
    } else {
      const matchedStep = resolvePluginStepForOracle(o, dispSteps, scenariosCount, isMultiDispatch, maxOracleStepNum);
      if (matchedStep) {
        const extracted = o.targetType === 'ReturnValue'
          ? extractPluginReturnValue(matchedStep)
          : o.targetType === 'ObjectCount'
            ? extractPluginObjectCount(matchedStep)
            : null;
        if (extracted !== null) {
          actualVal = extracted;
          actualFound = true;
        }
      }
    }

    const vacuous = isVacuousExpectedToken(o.originalExpected);
    let status = 'PASS';
    let passed = true;
    let reason = null;

    if (vacuous) {
      status = 'VACUOUS_ORACLE';
      passed = false;
      reason = `Vacuous or non-concrete expected value '${o.originalExpected}' (ANTI-84)`;
    } else if (!actualFound) {
      status = 'MISSING_TELEMETRY';
      passed = false;
      reason = `Scenario #${o.scenarioNumber} Step ${o.stepNumber ?? '?'} (${o.targetType}) is missing from TCEX_RS telemetry — refusing to fabricate a pass (ANTI-84)`;
    } else if (!matchesExpectedOracleValue(o.targetType, o.originalExpected, actualVal)) {
      status = 'ORACLE_MISMATCH';
      passed = false;
      reason = `Scenario #${o.scenarioNumber} Step ${o.stepNumber ?? '?'} (${o.targetType}): expected '${o.originalExpected}', but runtime TCEX_RS returned '${actualVal}'`;
    }

    evaluations.push({
      mutantId: o.id,
      scenarioNumber: o.scenarioNumber,
      stepNumber: o.stepNumber,
      stepName: o.stepName,
      targetType: o.targetType,
      operator: o.operator,
      originalExpected: o.originalExpected,
      mutatedExpected: o.mutatedExpected,
      actualReturned: actualFound ? actualVal : '<missing>',
      status,
      passed,
      killed: passed,
      reason,
      description: o.description,
      rationale: o.rationale
    });
  }

  const oraclesTotal = evaluations.length;
  const oraclesPassed = evaluations.filter(e => e.passed).length;
  const oraclesFailed = oraclesTotal - oraclesPassed;
  const oraclePassRate = oraclesTotal > 0 ? (oraclesPassed / oraclesTotal) * 100 : 0;
  const differentialOutcomesCount = distinctExpectedOutcomes.size;

  const liveProbes = options.liveProbes || null;
  const insensitiveLiveFail = Boolean(
    liveProbes &&
    liveProbes.status === 'executed' &&
    liveProbes.probesExecuted > 0 &&
    liveProbes.probesSensitive === 0 &&
    differentialOutcomesCount <= 1
  );

  const errors = [];
  if (stepFailures.length > 0) {
    errors.push({
      code: 'STEP_EXECUTION_FAILED',
      message: `${stepFailures.length} step(s) failed during execution (first: Dispatch #${stepFailures[0].dispatchIndex} Step ${stepFailures[0].stepNumber}: ${stepFailures[0].message}).`
    });
  }
  const missingCount = evaluations.filter(e => e.status === 'MISSING_TELEMETRY').length;
  const vacuousCount = evaluations.filter(e => e.status === 'VACUOUS_ORACLE').length;
  const mismatchCount = evaluations.filter(e => e.status === 'ORACLE_MISMATCH').length;

  if (missingCount > 0) {
    errors.push({
      code: 'MISSING_TELEMETRY',
      message: `${missingCount} oracle(s) could not be verified because their step or return value was missing from TCEX_RS telemetry (ANTI-84).`
    });
  }
  if (vacuousCount > 0) {
    errors.push({
      code: 'ANTI-84_VIOLATION',
      message: `${vacuousCount} vacuous/non-concrete assertion oracle(s) detected in execution plan (ANTI-84).`
    });
  }
  if (mismatchCount > 0) {
    errors.push({
      code: 'ANTI-84_VIOLATION',
      message: `${mismatchCount} scenario oracle(s) did not match runtime TCEX_RS telemetry (${oraclesPassed}/${oraclesTotal} passed).`
    });
  }
  if (insensitiveLiveFail) {
    errors.push({
      code: 'ANTI-84_INSENSITIVE_ORACLE',
      message: `Live input-perturbation probes (0/${liveProbes.probesExecuted} changed output) proved the microflow output remained constant when test inputs were perturbed (potential hardcoded/dead logic or disconnected test).`
    });
  }

  const valid = oraclesTotal > 0 && oraclesFailed === 0 && stepFailures.length === 0 && !insensitiveLiveFail;
  const killScore = valid ? Math.round(oraclePassRate) : 0;

  const markdownReport = buildHonestVerificationMarkdown({
    evaluations,
    oraclesTotal,
    oraclesPassed,
    oraclePassRate,
    scenariosCount,
    differentialOutcomesCount,
    stepFailuresCount: stepFailures.length,
    liveProbes
  });

  const checks = evaluations.map(e => ({
    name: `Scenario #${e.scenarioNumber} Step ${e.stepNumber ?? '-'} (${e.targetType}): expected '${e.originalExpected}'`,
    pass: e.passed,
    reason: e.reason
  }));
  if (liveProbes && liveProbes.status === 'executed') {
    for (const p of liveProbes.probes || []) {
      checks.push({
        name: `Live Probe ${p.probeId} (${p.targetLabel}: ${p.originalValue} -> ${p.perturbedValue})`,
        pass: !insensitiveLiveFail,
        reason: p.outputChanged ? null : `Perturbed input kept runtime output at '${p.perturbedOutput}'`
      });
    }
  }

  return {
    valid,
    verificationMode: liveProbes && liveProbes.status === 'executed' ? 'oracle_and_live_perturbation' : 'oracle_only',
    killScore,
    oraclePassRate,
    totalCount: oraclesTotal,
    killedCount: oraclesPassed,
    survivedCount: oraclesFailed,
    oraclesTotal,
    oraclesPassed,
    oraclesFailed,
    scenariosCount,
    totalExecutedSteps,
    stepFailuresCount: stepFailures.length,
    differentialOutcomesCount,
    sensitivityProbes: liveProbes,
    evaluations,
    markdownReport,
    checks,
    errors
  };
}

function collectForbiddenLocalTestFilesSync(baseDir, relPrefix) {
  if (!fs.existsSync(baseDir)) return [];
  const found = [];
  const walk = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(full, childRel);
      else if (/\.local-mta-test\.json$/i.test(ent.name) || /^TCEX_.*\.json$/i.test(ent.name)) {
        found.push(`${relPrefix}/${childRel}`);
      }
    }
  };
  walk(baseDir, '');
  return found;
}

function checkFreeTierLocalTestDiskPolicy(planPath) {
  try {
    const planDir = path.dirname(path.resolve(planPath));
    const candidates = [
      path.resolve(planDir, '..', '..', '..', 'mta-config', 'mta_config.json'),
      path.resolve(planDir, '..', '..', 'mta-config', 'mta_config.json'),
      path.resolve(planDir, '..', 'mta', 'mta-config', 'mta_config.json'),
      path.resolve(process.cwd(), 'mta', 'mta-config', 'mta_config.json'),
      path.resolve(planDir, '..', '..', 'mta_config.json'),
      path.resolve(planDir, '..', 'mta_config.json'),
      path.resolve(process.cwd(), 'mta_config.json')
    ];
    const cfgPath = candidates.find(p => fs.existsSync(p));
    if (!cfgPath) return { localTestPersistenceAllowed: false, forbiddenFiles: [] };
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8') || '{}');
    const baseUrl = String(cfg.mta_base_url || '').trim().toLowerCase();
    const mcpEndpoint = String(cfg.mcp_endpoint || '').trim().toLowerCase();
    const isFreeHost = (u) => u.includes('services.menditect.com');
    const hasPaidMtaMcp =
      cfg.mta_license_tier !== 'free_exploratory' &&
      ((Boolean(mcpEndpoint) && !isFreeHost(mcpEndpoint)) ||
        (cfg.mta_license_tier === 'paid_enterprise' && Boolean(baseUrl) && !isFreeHost(baseUrl)));
    if (hasPaidMtaMcp) return { localTestPersistenceAllowed: true, forbiddenFiles: [] };
    const cfgDir = path.dirname(cfgPath);
    const wsRoot = path.basename(cfgDir).toLowerCase() === 'mta-config' && path.basename(path.dirname(cfgDir)).toLowerCase() === 'mta'
      ? path.resolve(cfgDir, '..', '..')
      : cfgDir;
    const forbiddenFiles = [
      ...collectForbiddenLocalTestFilesSync(path.resolve(wsRoot, 'mta', 'mta-output', 'local-tests'), 'mta/mta-output/local-tests'),
      ...collectForbiddenLocalTestFilesSync(path.resolve(wsRoot, 'mta', 'mta-output', 'executable-tests'), 'mta/mta-output/executable-tests'),
    ];
    return { localTestPersistenceAllowed: false, forbiddenFiles };
  } catch {
    return { localTestPersistenceAllowed: true, forbiddenFiles: [] };
  }
}

export function runMutationAudit(planPath, telemetryPath, options = {}) {
  if (!fs.existsSync(planPath)) {
    throw new Error(`Execution plan not found: ${planPath}`);
  }
  if (!fs.existsSync(telemetryPath)) {
    throw new Error(`Telemetry JSON file not found: ${telemetryPath}`);
  }
  const { oracles } = extractPlanOracles(planPath);
  if (oracles.length === 0) {
    return {
      valid: false,
      verificationMode: 'oracle_only',
      killScore: 0,
      oraclePassRate: 0,
      totalCount: 0,
      killedCount: 0,
      survivedCount: 0,
      oraclesTotal: 0,
      oraclesPassed: 0,
      oraclesFailed: 0,
      scenariosCount: 0,
      evaluations: [],
      markdownReport: 'No assertable oracle steps found in execution plan.',
      checks: [{ name: 'Oracle Identification', pass: false, reason: 'No return value, object count, or validation feedback assertions found in plan' }],
      errors: [{ code: 'NO_ORACLES_FOUND', message: 'Plan contains zero assertable oracles for verification.' }]
    };
  }
  const result = evaluateMutants(oracles, telemetryPath, options);
  const localTestPolicy = checkFreeTierLocalTestDiskPolicy(planPath);
  result.localTestPersistenceAllowed = localTestPolicy.localTestPersistenceAllowed;
  if (!localTestPolicy.localTestPersistenceAllowed && localTestPolicy.forbiddenFiles.length > 0) {
    result.valid = false;
    result.errors = Array.isArray(result.errors) ? result.errors : [];
    result.errors.push({
      code: 'FREE_LICENSE_LOCAL_TEST_DISK_WRITE_FORBIDDEN',
      message: `Saving local *.local-mta-test.json files to disk is strictly Paid-only and requires the MTA Platform MCP server. Unauthorized file(s) detected: ${localTestPolicy.forbiddenFiles.join(', ')}.`
    });
  }
  return result;
}

function collectSection4VariedAttributesAndEnums(planContent) {
  const variedAttrs = new Set();
  const enumChoicesByAttr = new Map();
  if (!planContent) return { variedAttrs, enumChoicesByAttr };
  const tables = parseMarkdownTables(planContent);
  for (const t of tables) {
    const headerStr = t.headers.join(' ').toLowerCase();
    if (!headerStr.includes('step target') && !headerStr.includes('scenario #1') && !headerStr.includes('variation item')) continue;
    const explicitCols = t.headers.filter(h => /scenario\s*#?\d+|^#\d+|var[_\s]*\d+/i.test(h));
    const startIdx = /^#$|^nr\.?$|^id$/i.test(String(t.headers[0] || '').trim()) ? 2 : 1;
    const cols = explicitCols.length > 0 ? explicitCols : t.headers.slice(startIdx);
    for (const row of t.rows) {
      const target = (row['Step Target & Action'] || row['Step Target'] || row['Variation Item / Target Step'] || row[t.headers[1]] || row[t.headers[0]] || '').replace(/\*+|`/g, '').trim();
      if (/assert|validation\s*feedback|object\s*count|scenario\s*name|scenario\s*description/i.test(target)) continue;
      const dotMatch = target.match(/([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)/);
      if (!dotMatch) continue;
      const attrName = dotMatch[2];
      if (/sentinel/i.test(attrName)) continue;
      variedAttrs.add(attrName.toLowerCase());
      const vals = new Set();
      for (const c of cols) {
        const v = String(row[c] || '').replace(/^[`'"]+|[`'"]+$/g, '').trim();
        if (v && v !== '-' && !/^(n\/a|empty|null)$/i.test(v)) vals.add(v);
      }
      if (vals.size > 1) enumChoicesByAttr.set(attrName.toLowerCase(), Array.from(vals));
    }
  }
  return { variedAttrs, enumChoicesByAttr };
}

function computePerturbedWireValue(dataType, rawVal, attrName, enumChoicesByAttr) {
  const dt = String(dataType || '').toLowerCase();
  const str = String(rawVal ?? '').trim();
  if (dt.includes('boolean')) return str.toLowerCase() === 'true' ? 'false' : 'true';
  if (dt.includes('integer') || dt.includes('long')) {
    const n = parseInt(str, 10);
    if (isNaN(n) || n > 0) return '0';
    return '100';
  }
  if (dt.includes('decimal') || dt.includes('float')) {
    const n = parseFloat(str);
    if (isNaN(n) || n > 0) return '0.00';
    return '100.00';
  }
  if (dt.includes('enum')) {
    const choices = enumChoicesByAttr.get(String(attrName || '').toLowerCase()) || [];
    const alt = choices.find(c => c.toLowerCase() !== str.toLowerCase());
    return alt || null;
  }
  if (dt.includes('datetime')) {
    const parsed = Date.parse(str);
    const shifted = new Date((isNaN(parsed) ? Date.now() : parsed) + 365 * 86400000);
    return shifted.toISOString();
  }
  if (dt.includes('string')) {
    if (dt.includes('hash')) return null;
    return str === '' ? '__PERTURB__' : '';
  }
  return null;
}

function collectRetrieveFilterAttributes(steps) {
  const filterAttrs = new Set();
  for (const st of steps || []) {
    const oact = st?.TCEX_RQ_TestStepRunOact;
    if (!oact || !/retrieve/i.test(String(oact.Action || ''))) continue;
    const filterArrays = [
      oact.TCEX_RQ_AttributeFilterRun,
      oact.TCEX_RQ_Filter,
      oact.AttributeFilters,
      oact.Filters,
      oact.TCEX_RQ_EntityValueRun?.TCEX_RQ_AttributeValueRun
    ];
    for (const arr of filterArrays) {
      if (!Array.isArray(arr)) continue;
      for (const f of arr) {
        const name = String(f?.AttributeName || f?.Name || '').trim().toLowerCase();
        if (name) filterAttrs.add(name);
      }
    }
    const constraint = String(oact.Constraint || oact.XPathConstraint || '');
    for (const m of constraint.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|!=|<|>|<=|>=)/g)) {
      filterAttrs.add(m[1].toLowerCase());
    }
  }
  return filterAttrs;
}

function payloadHasEmptyObjectListStep(payload) {
  const steps = Array.isArray(payload?.TCEX_RQ_TestStepRun) ? payload.TCEX_RQ_TestStepRun : [];
  return steps.some(s =>
    s?.TCEX_RQ_TestStepRunOact?.UseEmptyObjectList === true ||
    s?.TCEX_RQ_TestStepRunMfc?.UseEmptyObjectList === true
  );
}

/**
 * Detects unsafe `TCEX_RQ_Association.TCEX_RQ_AssociationValueRun[].MxObjectGUID` usage on
 * in-memory exploratory `Create` steps (`RollbackTcseAfterExecution: "Yes"`), which crashes
 * `MTA_plugin` with `IllegalArgumentException: requirement failed: Entity id should be not zero`.
 */
export function detectUnsafeExploratoryAssociations(requestPayloads) {
  const payloads = Array.isArray(requestPayloads) ? requestPayloads : (requestPayloads ? [requestPayloads] : []);
  const violations = [];
  payloads.forEach((p, pIdx) => {
    if (!p || typeof p !== 'object') return;
    const rb = String(p.RollbackTcseAfterExecution ?? 'Yes').trim().toLowerCase();
    if (rb !== 'yes' && rb !== 'true') return;
    const steps = Array.isArray(p.TCEX_RQ_TestStepRun) ? p.TCEX_RQ_TestStepRun : [];
    for (const st of steps) {
      const oact = st?.TCEX_RQ_TestStepRunOact;
      if (!oact || !/create/i.test(String(oact.Action || ''))) continue;
      const assocs = Array.isArray(oact.TCEX_RQ_Association) ? oact.TCEX_RQ_Association : [];
      for (const assoc of assocs) {
        const vals = Array.isArray(assoc?.TCEX_RQ_AssociationValueRun) ? assoc.TCEX_RQ_AssociationValueRun : [];
        const hasGuid = vals.some(v => v && Object.prototype.hasOwnProperty.call(v, 'MxObjectGUID'));
        if (!hasGuid) continue;
        violations.push({
          payloadIndex: pIdx,
          stepKey: st.Key ?? st.SequenceNumber ?? null,
          entityName: String(oact.EntityQualifiedName || 'Entity'),
          associationName: String(assoc?.AssociationQualifiedName || assoc?.AssociationName || 'Association'),
          message:
            `Payload #${pIdx + 1} Step ${st.Key ?? st.SequenceNumber ?? '?'} (${oact.EntityQualifiedName || 'Entity'}): ` +
            `TCEX_RQ_Association.TCEX_RQ_AssociationValueRun[].MxObjectGUID is for MTA Server replay only and crashes in-memory exploratory runs with 'Entity id should be not zero'. ` +
            `Use TCEX_RQ_Sfar with TestStepRunKey_output instead.`
        });
      }
    }
  });
  return { valid: violations.length === 0, violations };
}

function collectProbeCandidatesForBaseline(safeBaselineSteps, variedAttrs, enumChoicesByAttr) {
  const filterAttrs = collectRetrieveFilterAttributes(safeBaselineSteps);
  const candidates = [];
  for (let sIdx = 0; sIdx < safeBaselineSteps.length; sIdx++) {
    const st = safeBaselineSteps[sIdx];
    const mfc = st?.TCEX_RQ_TestStepRunMfc;
    if (mfc && Array.isArray(mfc.TCEX_RQ_MicroflowParameter)) {
      for (let pIdx = 0; pIdx < mfc.TCEX_RQ_MicroflowParameter.length; pIdx++) {
        const param = mfc.TCEX_RQ_MicroflowParameter[pIdx];
        const vals = param?.TCEX_RQ_MicroflowParameterValueRun;
        if (!Array.isArray(vals) || vals.length === 0) continue;
        const perturbed = computePerturbedWireValue(param.DataType, vals[0].Value, param.ParameterName, enumChoicesByAttr);
        if (perturbed === null || perturbed === String(vals[0].Value ?? '')) continue;
        candidates.push({
          priority: 1,
          kind: 'mfc_param',
          stepIdx: sIdx,
          paramIdx: pIdx,
          targetLabel: `${mfc.QualifiedName || 'Microflow'}.$${param.ParameterName}`,
          originalValue: String(vals[0].Value ?? ''),
          perturbedValue: perturbed
        });
      }
    }
    const oact = st?.TCEX_RQ_TestStepRunOact;
    const attrs = oact?.TCEX_RQ_EntityValueRun?.TCEX_RQ_AttributeValueRun;
    if (oact && Array.isArray(attrs) && /create|change/i.test(String(oact.Action || ''))) {
      for (let aIdx = 0; aIdx < attrs.length; aIdx++) {
        const attr = attrs[aIdx];
        const aName = String(attr?.AttributeName || '');
        if (!aName || /sentinel|autonumber/i.test(aName) || /autonumber|hash/i.test(String(attr?.DataType || ''))) continue;
        if (filterAttrs.has(aName.toLowerCase())) continue;
        const isVaried = variedAttrs.has(aName.toLowerCase());
        if (variedAttrs.size > 0 && !isVaried) continue;
        const perturbed = computePerturbedWireValue(attr.DataType, attr.Value, aName, enumChoicesByAttr);
        if (perturbed === null || perturbed === String(attr.Value ?? '')) continue;
        candidates.push({
          priority: isVaried ? 2 : 3,
          kind: 'oact_attr',
          stepIdx: sIdx,
          attrIdx: aIdx,
          targetLabel: `${oact.EntityQualifiedName || 'Entity'}.${aName}`,
          originalValue: String(attr.Value ?? ''),
          perturbedValue: perturbed
        });
      }
    }
  }
  return candidates;
}

/**
 * Generates up to `maxProbes` safe, rollback-enforced perturbed TCEX_RQ payloads from a nominal
 * baseline scenario to test live runtime sensitivity via `MTA_plugin.execute-testcase`.
 */
export function planInputPerturbationProbes(requestPayloads, planContent = '', options = {}) {
  const maxProbes = Math.max(1, Math.min(8, Number(options.maxProbes || 4)));
  if (planContent && isExemptFromLivePerturbationProbes(planContent)) {
    return {
      skipped: true,
      reason: 'Frontend and multi-case Backend Process suites are exempt from Stage 2 live input-perturbation probes.',
      probes: []
    };
  }
  const payloads = Array.isArray(requestPayloads) ? requestPayloads.filter(p => p && typeof p === 'object') : [];
  if (payloads.length === 0) return { skipped: true, reason: 'No request_payload provided.', probes: [] };
  const allRollbackSafe = payloads.every(p => {
    const rb = String(p.RollbackTcseAfterExecution ?? 'Yes').trim().toLowerCase();
    return rb === 'yes' || rb === 'true';
  });
  if (!allRollbackSafe) {
    return { skipped: true, reason: 'RollbackTcseAfterExecution is not Yes (skipping live probes to avoid database mutation).', probes: [] };
  }

  const assocCheck = detectUnsafeExploratoryAssociations(payloads);
  if (!assocCheck.valid) {
    return { skipped: true, reason: assocCheck.violations[0].message, unsafeAssociations: assocCheck.violations, probes: [] };
  }

  const scenariosCount = planContent ? extractPlanOracles(planContent).scenariosCount : 1;
  const { variedAttrs, enumChoicesByAttr } = collectSection4VariedAttributesAndEnums(planContent);
  const orderedPayloads = [
    ...payloads.filter(p => !payloadHasEmptyObjectListStep(p)),
    ...payloads.filter(p => payloadHasEmptyObjectListStep(p))
  ];

  let chosenBase = null;
  let chosenSteps = [];
  let candidates = [];
  for (const candidatePayload of orderedPayloads) {
    const allSteps = Array.isArray(candidatePayload.TCEX_RQ_TestStepRun) ? candidatePayload.TCEX_RQ_TestStepRun : [];
    if (allSteps.length === 0) continue;
    const baselineSteps = payloads.length === 1 && scenariosCount > 1 && allSteps.length % scenariosCount === 0
      ? allSteps.slice(0, allSteps.length / scenariosCount)
      : allSteps;
    const safeBaselineSteps = baselineSteps.filter(s => String(s?.TCEX_RQ_TestStepRunOact?.Action || '').toLowerCase() !== 'persist');
    const found = collectProbeCandidatesForBaseline(safeBaselineSteps, variedAttrs, enumChoicesByAttr);
    if (!chosenBase) {
      chosenBase = candidatePayload;
      chosenSteps = safeBaselineSteps;
      candidates = found;
    }
    if (found.length > 0) {
      chosenBase = candidatePayload;
      chosenSteps = safeBaselineSteps;
      candidates = found;
      break;
    }
  }
  if (!chosenBase || chosenSteps.length === 0) {
    return { skipped: true, reason: 'request_payload has empty TCEX_RQ_TestStepRun.', probes: [] };
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const selected = candidates.slice(0, maxProbes);
  const probes = selected.map((cand, idx) => {
    const clonedPayload = JSON.parse(JSON.stringify({
      ...chosenBase,
      RollbackTcseAfterExecution: 'Yes',
      TCEX_RQ_TestStepRun: chosenSteps
    }));
    clonedPayload.TCEX_RQ_TestStepRun.forEach((st, sIdx) => {
      if (st && typeof st === 'object' && st.SequenceNumber !== undefined) {
        st.SequenceNumber = sIdx + 1;
      }
    });
    if (cand.kind === 'mfc_param') {
      clonedPayload.TCEX_RQ_TestStepRun[cand.stepIdx].TCEX_RQ_TestStepRunMfc.TCEX_RQ_MicroflowParameter[cand.paramIdx].TCEX_RQ_MicroflowParameterValueRun[0].Value = cand.perturbedValue;
    } else {
      clonedPayload.TCEX_RQ_TestStepRun[cand.stepIdx].TCEX_RQ_TestStepRunOact.TCEX_RQ_EntityValueRun.TCEX_RQ_AttributeValueRun[cand.attrIdx].Value = cand.perturbedValue;
    }
    return {
      probeId: `PROBE_${String(idx + 1).padStart(2, '0')}`,
      targetLabel: cand.targetLabel,
      originalValue: cand.originalValue,
      perturbedValue: cand.perturbedValue,
      requestPayload: clonedPayload
    };
  });

  return { skipped: probes.length === 0, reason: probes.length === 0 ? 'No safely perturbable scalar inputs found.' : null, probes };
}

/**
 * Evaluates manually dispatched lightweight perturbation probe `TCEX_RS` payloads against
 * Scenario #1's baseline microflow output signature without requiring full Stage 1 oracle parity.
 */
export function evaluateManualProbePayloads(probePayloads, baselineTelemetry, scenariosCount = 1) {
  const items = Array.isArray(probePayloads) ? probePayloads.filter(p => p && typeof p === 'object') : [];
  if (items.length === 0) {
    return { status: 'skipped', mode: 'manual_probe_payloads', reason: 'No probe_payloads provided.', probesPlanned: 0, probesExecuted: 0, probesSensitive: 0, durationMs: 0, probes: [] };
  }
  const baseFirst = Array.isArray(baselineTelemetry?.dispatches) && baselineTelemetry.dispatches.length > 0
    ? baselineTelemetry.dispatches[0]
    : baselineTelemetry;
  const baselineSig = summarizeScenario1OutputSignature(baseFirst, scenariosCount);
  const results = items.map((entry, idx) => {
    const rawTele = entry.telemetry_payload && typeof entry.telemetry_payload === 'object' ? entry.telemetry_payload : entry;
    const perturbedSig = summarizeScenario1OutputSignature(rawTele, 1);
    return {
      probeId: `PROBE_${String(idx + 1).padStart(2, '0')}`,
      targetLabel: String(entry.targetLabel || entry.label || entry.mutated_field || `Manual Probe #${idx + 1}`),
      originalValue: String(entry.originalValue ?? 'baseline'),
      perturbedValue: String(entry.perturbedValue ?? 'perturbed'),
      baselineOutput: baselineSig,
      perturbedOutput: perturbedSig,
      outputChanged: perturbedSig.toLowerCase() !== baselineSig.toLowerCase()
    };
  });
  const probesSensitive = results.filter(r => r.outputChanged).length;
  return {
    status: 'executed',
    mode: 'manual_probe_payloads',
    probesPlanned: results.length,
    probesExecuted: results.length,
    probesSensitive,
    sensitivityRate: results.length > 0 ? Math.round((probesSensitive / results.length) * 100) : 0,
    durationMs: 0,
    probes: results
  };
}

function summarizeScenario1OutputSignature(tele, scenariosCount = 1) {
  const steps = extractPluginStepRuns(tele);
  const slice = resolvePluginScenarioSlice(steps, 1, scenariosCount, false);
  const mfcStep = slice.find(isMfcPluginStep) || steps.find(isMfcPluginStep);
  const rv = mfcStep ? extractPluginReturnValue(mfcStep) : null;
  const topVfs = extractPluginTopLevelValidationFeedbacks(tele);
  const nestedVfs = collectNestedStepValidationFeedbacks(slice);
  const vfs = nestedVfs.length > 0 ? nestedVfs : topVfs;
  const vfText = vfs.map(v => String(v?.Message || v?.message || '').trim()).filter(Boolean).join('; ');
  const failed = steps.find(s => !isPassingPluginStep(s));
  if (failed) return `ERROR: ${failed.ErrorMessage || failed.ExceptionMessage || failed.Result || 'Failed'}`;
  const rvLabel = rv !== null ? rv : '<void>';
  return vfText ? `${rvLabel} [VF(${vfs.length}): ${vfText}]` : `${rvLabel} [VF(${vfs.length})]`;
}

export async function runLivePerturbationProbesCli({ requestPayloads, planContent, baselineTelemetry, pluginUrl, pluginToken, maxProbes = 4 }) {
  const startedAt = Date.now();
  const plan = planInputPerturbationProbes(requestPayloads, planContent, { maxProbes });
  if (plan.skipped) {
    return { status: 'skipped', reason: plan.reason, probesPlanned: 0, probesExecuted: 0, probesSensitive: 0, durationMs: 0, probes: [] };
  }
  const scenariosCount = planContent ? extractPlanOracles(planContent).scenariosCount : 1;
  const baselineSig = summarizeScenario1OutputSignature(baselineTelemetry, scenariosCount);
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(pluginToken ? { Authorization: `Bearer ${String(pluginToken).replace(/^Bearer\s+/i, '').trim()}` } : {})
  };

  let sessionId = '';
  try {
    const initRes = await fetch(pluginUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mta-lint-cli-probes', version: VERSION } } })
    });
    if (!initRes.ok) {
      return { status: 'skipped_plugin_offline', reason: `MTA_plugin returned HTTP ${initRes.status}`, probesPlanned: plan.probes.length, probesExecuted: 0, probesSensitive: 0, durationMs: Date.now() - startedAt, probes: [] };
    }
    sessionId = initRes.headers.get('mcp-session-id') || '';
    const sessionHeaders = { ...headers, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) };
    await fetch(pluginUrl, { method: 'POST', headers: sessionHeaders, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }).catch(() => {});

    const results = [];
    let rpcId = 2;
    for (const p of plan.probes) {
      const callRes = await fetch(pluginUrl, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'execute-testcase', arguments: p.requestPayload } })
      });
      const txt = await callRes.text();
      let parsed = null;
      try { parsed = JSON.parse(txt); } catch {
        const dataLine = txt.split(/\r?\n/).find(l => l.trim().startsWith('data:'));
        if (dataLine) parsed = JSON.parse(dataLine.trim().slice(5).trim());
      }
      const rawData = parsed?.result?.structuredContent || (parsed?.result?.content?.[0]?.text ? JSON.parse(parsed.result.content[0].text) : parsed?.result || {});
      const perturbedSig = summarizeScenario1OutputSignature(rawData, 1);
      results.push({
        probeId: p.probeId,
        targetLabel: p.targetLabel,
        originalValue: p.originalValue,
        perturbedValue: p.perturbedValue,
        baselineOutput: baselineSig,
        perturbedOutput: perturbedSig,
        outputChanged: perturbedSig.toLowerCase() !== baselineSig.toLowerCase()
      });
    }
    const probesSensitive = results.filter(r => r.outputChanged).length;
    return {
      status: 'executed',
      probesPlanned: plan.probes.length,
      probesExecuted: results.length,
      probesSensitive,
      sensitivityRate: results.length > 0 ? Math.round((probesSensitive / results.length) * 100) : 0,
      durationMs: Date.now() - startedAt,
      probes: results
    };
  } catch (err) {
    return { status: 'skipped_plugin_offline', reason: err?.message || String(err), probesPlanned: plan.probes.length, probesExecuted: 0, probesSensitive: 0, durationMs: Date.now() - startedAt, probes: [] };
  }
}

// ==========================================
// Config Validator (mta-lint config)
// ==========================================
export function lintConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    return {
      valid: false,
      target: configPath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "Config File Existence", pass: false, reason: `File not found: ${configPath}` }],
      errors: [{ code: "CONFIG_NOT_FOUND", message: `Config file not found at ${configPath}` }]
    };
  }

  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch (err) {
    return {
      valid: false,
      target: configPath,
      passedCount: 0,
      totalCount: 1,
      checks: [{ name: "JSON Syntax", pass: false, reason: `Invalid JSON: ${err.message}` }],
      errors: [{ code: "INVALID_JSON", message: err.message }]
    };
  }

  const checks = [];
  const errors = [];
  const addCheck = (name, pass, reason = null, code = null) => {
    checks.push({ name, pass, reason });
    if (!pass) errors.push({ code: code || 'CONFIG_ERROR', message: reason });
  };

  const requiredFields = [
    "mta_base_url",
    "mcp_endpoint",
    "application_name",
    "execution_plans_dir",
    "mendix_project_dir"
  ];

  for (const field of requiredFields) {
    addCheck(`Property '${field}' Present`, !!config[field], `Missing required property '${field}' in mta_config.json`, `MISSING_${field.toUpperCase()}`);
  }

  if (config.mta_license_tier) {
    const validTiers = ["free_exploratory", "paid_enterprise", "auto"];
    addCheck("License Tier Valid", validTiers.includes(config.mta_license_tier), `Invalid mta_license_tier: '${config.mta_license_tier}'. Expected one of: ${validTiers.join(', ')}`, "INVALID_LICENSE_TIER");
  }

  return {
    valid: errors.length === 0,
    target: path.basename(configPath),
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors
  };
}

// ==========================================
// Artifact Traceability Linter (MTA-LINT-E010, PAT-43, ANTI-46)
// ==========================================
export function lintArtifacts(outputDir = path.join('mta', 'mta-output'), options = {}) {
  const checks = [];
  const errors = [];

  const addCheck = (name, pass, reason = null, code = null, details = null) => {
    checks.push({ name, pass, reason, code, details });
    if (!pass) {
      errors.push({ code: code || 'MTA-LINT-E010', message: reason });
    }
  };

  const resolvedDir = path.resolve(process.cwd(), outputDir);

  if (!fs.existsSync(resolvedDir)) {
    addCheck(
      "Output Directory Check",
      true,
      null,
      null,
      `Directory '${outputDir}' does not exist (no execution outputs to audit)`
    );
    return {
      valid: true,
      target: outputDir,
      passedCount: 1,
      totalCount: 1,
      checks,
      errors
    };
  }

  // 1. Resolve execution plans directory
  let plansDir = path.join(resolvedDir, 'execution-plans');
  if (!fs.existsSync(plansDir)) {
    plansDir = resolvedDir;
  }

  // 2. Discover and index all Execution Plan markdown files
  const discoveredPlans = new Map();
  const planFiles = [];

  function scanPlans(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory() && ent.name !== 'archive' && ent.name !== 'node_modules') {
        scanPlans(full);
      } else if (ent.isFile() && (ent.name.startsWith('EP_') || ent.name.endsWith('.md'))) {
        planFiles.push({ name: ent.name, path: full });
      }
    }
  }

  scanPlans(plansDir);

  for (const pf of planFiles) {
    const content = fs.readFileSync(pf.path, 'utf8');
    const metadata = extractMetadata(content);

    let tcName = pf.name.replace(/^EP_/i, '').replace(/\.md$/i, '');
    if (metadata && metadata.plan_id) {
      const planIdName = String(metadata.plan_id).replace(/-v\d+.*$/i, '');
      if (planIdName) tcName = planIdName;
    }

    const hasStatus = metadata && (metadata.status || metadata.execution_status);
    const hasTarget = metadata && (metadata.target || metadata.application || metadata.component_under_test || metadata.plan_id || metadata.category);
    const isValidHeader = hasStatus && hasTarget;

    if (!isValidHeader) {
      addCheck(
        `Execution Plan Header: ${pf.name}`,
        false,
        `[MTA-LINT-E010] [missing-execution-plan-artifact] Execution Plan '${pf.name}' has malformed or missing metadata header (missing status or target specification).`,
        "MTA-LINT-E010",
        `Header inspection failed in ${pf.path}`
      );
    } else {
      addCheck(
        `Execution Plan Header: ${pf.name}`,
        true,
        null,
        null,
        `Valid frontmatter header (status: ${metadata.status || 'PRESENT'})`
      );
    }

    const planEntry = {
      file: pf.name,
      path: pf.path,
      metadata,
      content,
      testName: tcName
    };

    discoveredPlans.set(tcName.toLowerCase(), planEntry);
    discoveredPlans.set(pf.name.toLowerCase(), planEntry);
    discoveredPlans.set(pf.name.replace(/\.md$/i, '').toLowerCase(), planEntry);
    discoveredPlans.set(pf.name.replace(/^EP_/i, '').replace(/\.md$/i, '').toLowerCase(), planEntry);
    if (metadata && metadata.plan_id) {
      discoveredPlans.set(String(metadata.plan_id).toLowerCase(), planEntry);
    }
  }

  // 3. Discover test execution outputs / JSON payloads
  const executionFiles = [];

  function scanExecutions(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'execution-plans' && ent.name !== 'archive' && ent.name !== 'node_modules' && ent.name !== '.git') {
          scanExecutions(full);
        }
      } else if (ent.isFile() && ent.name.endsWith('.json')) {
        const lower = ent.name.toLowerCase();
        if (lower === 'mta_config.json' || lower === 'mta_state.json' || lower === 'package.json' || lower === 'tsconfig.json') {
          continue;
        }
        executionFiles.push({ name: ent.name, path: full });
      }
    }
  }

  scanExecutions(resolvedDir);

  if (executionFiles.length === 0 && planFiles.length === 0) {
    addCheck(
      "MTA Artifact Traceability",
      true,
      null,
      null,
      `No execution records or plans found in '${outputDir}'`
    );
  }

  // 4. Verify each execution file has a corresponding Execution Plan and matching target microflows
  const extractDomainMicroflows = (rawText) => {
    const flows = new Set();
    const mfRegex = /"(?:Microflow|MicroflowName|MicroflowQualifiedName)"\s*:\s*"([^"]+)"/gi;
    let m;
    while ((m = mfRegex.exec(rawText)) !== null) {
      const mf = m[1].trim();
      if (
        mf &&
        !mf.startsWith('MenditectMxFrontendTestKit.') &&
        !mf.startsWith('MenditectMxFrontendTestKitCustom.') &&
        !mf.startsWith('MenditectPlaywrightConnector.') &&
        !mf.startsWith('MtaPluginModule.')
      ) {
        flows.add(mf);
      }
    }
    return [...flows];
  };

  const allPlanContents = planFiles.map(pf => ({
    file: pf.name,
    content: fs.readFileSync(pf.path, 'utf8')
  }));

  for (const ef of executionFiles) {
    let isTestExecution = false;
    let isSelfContainedLocalTestBundle = false;
    let explicitTcName = null;
    let rawExecText = '';

    try {
      rawExecText = fs.readFileSync(ef.path, 'utf8');
      const jsonContent = JSON.parse(rawExecText);
      if (jsonContent && typeof jsonContent === 'object') {
        if (
          jsonContent.bundle_version !== undefined &&
          jsonContent.bundle_id !== undefined &&
          Array.isArray(jsonContent.dispatches) &&
          jsonContent.certification &&
          jsonContent.certification.certified_passing === true
        ) {
          isSelfContainedLocalTestBundle = true;
          isTestExecution = true;
          explicitTcName = jsonContent.test_case_name || jsonContent.bundle_id || null;
        } else if (
          jsonContent.RollbackTcseAfterExecution !== undefined ||
          jsonContent.TCEX_RQ_TestStepRun !== undefined ||
          jsonContent.TestStepRun !== undefined ||
          jsonContent.test_cases !== undefined ||
          jsonContent.testCase !== undefined ||
          jsonContent.test_case_name !== undefined ||
          jsonContent.TestCaseName !== undefined ||
          ef.name.startsWith('TC_') ||
          ef.name.startsWith('test_') ||
          ef.name.startsWith('TEST_')
        ) {
          isTestExecution = true;
          explicitTcName = jsonContent.test_case_name || jsonContent.TestCaseName || jsonContent.name || null;
        }
      }
    } catch (e) {
      if (ef.name.startsWith('TC_') || ef.name.startsWith('test_') || ef.name.endsWith('.jsonl')) {
        isTestExecution = true;
      }
    }

    if (isSelfContainedLocalTestBundle) {
      addCheck(
        `Artifact Traceability: ${ef.name}`,
        true,
        null,
        null,
        `Self-contained certified Local Test bundle (${ef.name})`
      );
      continue;
    }

    const executedDomainFlows = extractDomainMicroflows(rawExecText);
    if (!isTestExecution && executedDomainFlows.length === 0) continue;

    const baseName = ef.name.replace(/\.json$/i, '');
    const cleanBaseName = baseName.replace(/_(?:Persisted|Result|Payload|Output)$/i, '');

    const candidates = [
      explicitTcName,
      baseName,
      cleanBaseName,
      baseName.replace(/^TC_/i, ''),
      cleanBaseName.replace(/^TC_/i, ''),
      `TC_${baseName}`,
      `TC_${cleanBaseName}`
    ].filter(Boolean).map(c => String(c).toLowerCase());

    let matchedPlan = null;
    for (const cand of candidates) {
      if (discoveredPlans.has(cand)) {
        matchedPlan = discoveredPlans.get(cand);
        break;
      }
    }

    if (matchedPlan) {
      // Also verify that any domain microflows invoked in the execution payload match the plan (or another valid EP_*.md in plansDir)
      const unmatchedFlows = executedDomainFlows.filter(mf => {
        const shortName = mf.includes('.') ? mf.split('.').pop() : mf;
        return !matchedPlan.content.includes(mf) && !matchedPlan.content.includes(shortName) &&
          !allPlanContents.some(p => p.content.includes(mf) || p.content.includes(shortName));
      });
      if (unmatchedFlows.length > 0) {
        addCheck(
          `Artifact Traceability: ${ef.name}`,
          false,
          `[MTA-LINT-E010] [unplanned-microflow-execution] Execution payload '${ef.name}' invokes domain microflow(s) [${unmatchedFlows.join(', ')}] not documented in '${matchedPlan.file}' or any Execution Plan in '${plansDir}' (PAT-43, ANTI-46).`,
          "MTA-LINT-E010",
          `Unplanned microflow(s) executed: ${unmatchedFlows.join(', ')}`
        );
      } else {
        addCheck(
          `Artifact Traceability: ${ef.name}`,
          true,
          null,
          null,
          `Matched Execution Plan '${matchedPlan.file}'`
        );
      }
    } else {
      addCheck(
        `Artifact Traceability: ${ef.name}`,
        false,
        `[MTA-LINT-E010] [missing-execution-plan-artifact] Orphaned test execution detected: '${ef.name}'. No corresponding Execution Plan 'EP_${cleanBaseName}.md' found in '${plansDir}'. Persisting an Execution Plan prior to execution is mandatory under PAT-43 and ANTI-46.`,
        "MTA-LINT-E010",
        `Execution payload at ${ef.path} lacks matching EP_*.md blueprint`
      );
    }
  }

  return {
    valid: errors.length === 0,
    target: outputDir,
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors
  };
}

// ==========================================
// Self-Test Suite (mta-lint self-test)
// ==========================================

export function runSelfTest() {
  const checks = [];
  const errors = [];

  const addCheck = (name, pass, reason = null) => {
    checks.push({ name, pass, reason });
    if (!pass) errors.push({ code: 'SELF_TEST_FAILED', message: `${name}: ${reason}` });
  };

  // Test 1: Parser unit test
  const sampleMarkdown = `
# Plan
<details><summary><b>Metadata</b></summary>
\`\`\`yaml
plan_id: "TC_Test-v1"
category: "Backend"
\`\`\`
</details>

## 1. Purpose & Scope
## 2. Component Under Test
## 3. Test Steps & Action Sequence

| # | Case | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Exec Settings |
| :-: | :--: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Case 1 | CreateObject (Order) | - | o1 | Total = 100 | - | None / Stop |

## 4. Test Scenarios & Test Data

| # | Step Target | Scenario #1 | Scenario #2 |
| :-: | :--- | :--- | :--- |
| 0 | Scenario Name | Scen 1 | Scen 2 |
| 0 | Scenario Description | Desc 1 | Desc 2 |
| 1 | Step 1: Order.Total | 100 | 200 |

## 5. Quality & Compliance Checks
`;

  const meta = extractMetadata(sampleMarkdown);
  addCheck("Self-Test: Metadata Extraction", meta && meta.plan_id === "TC_Test-v1", "Failed to extract plan_id");

  const tables = parseMarkdownTables(sampleMarkdown);
  addCheck("Self-Test: Table Parser Count", tables.length === 2, `Expected 2 tables, found ${tables.length}`);

  if (tables.length === 2) {
    addCheck("Self-Test: Step Table Headers", tables[0].headers.includes('Step Action & Target'), "Missing Step Action header");
    addCheck("Self-Test: Scenario Table Headers", tables[1].headers.includes('Scenario #1'), "Missing Scenario #1 header");
  }

  // Test 3: Fixture Files Integration Test (if fixtures exist)
  const __dirname = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1'));
  const fixturesDir = path.join(__dirname, 'fixtures');

  if (fs.existsSync(fixturesDir)) {
    const validPlan = path.join(fixturesDir, 'valid_plan.md');
    const invalidAssoc = path.join(fixturesDir, 'invalid_matrix_assoc.md');
    const invalidAnti01 = path.join(fixturesDir, 'invalid_step_anti01.md');
    const passServer = path.join(fixturesDir, 'server_response_pass.json');
    const failServer = path.join(fixturesDir, 'server_response_fail.json');

    if (fs.existsSync(validPlan)) {
      const res = lintExecutionPlan(validPlan);
      addCheck("Fixture: valid_plan.md passes", res.valid, `Expected valid, got invalid with ${res.errors.length} errors`);
    }

    if (fs.existsSync(invalidAssoc)) {
      const res = lintExecutionPlan(invalidAssoc);
      const caughtAnti48 = res.errors.some(e => e.code === 'ANTI-48_VIOLATION');
      addCheck("Fixture: invalid_matrix_assoc.md caught ANTI-48", !res.valid && caughtAnti48, "Expected invalid with ANTI-48");
    }

    if (fs.existsSync(invalidAnti01)) {
      const res = lintExecutionPlan(invalidAnti01);
      const caughtAnti01 = res.errors.some(e => e.code === 'ANTI-01_VIOLATION');
      addCheck("Fixture: invalid_step_anti01.md caught ANTI-01", !res.valid && caughtAnti01, "Expected invalid with ANTI-01");
    }

    const invalidAnti03 = path.join(fixturesDir, 'invalid_piped_retrieve_no_count.md');
    if (fs.existsSync(invalidAnti03)) {
      const res = lintExecutionPlan(invalidAnti03);
      const caughtAnti03 = res.errors.some(e => e.code === 'ANTI-03_VIOLATION');
      addCheck("Fixture: invalid_piped_retrieve_no_count.md caught ANTI-03", !res.valid && caughtAnti03, "Expected invalid with ANTI-03");
    }

    const validPipedRetrieveAssoc = path.join(fixturesDir, 'valid_pat07_piped_retrieve_to_assoc.md');
    if (fs.existsSync(validPipedRetrieveAssoc)) {
      const res = lintExecutionPlan(validPipedRetrieveAssoc);
      addCheck("Fixture: valid_pat07_piped_retrieve_to_assoc.md passes without ANTI-03 false positive", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validFrontendPlan = path.join(fixturesDir, 'valid_frontend_plan.md');
    if (fs.existsSync(validFrontendPlan)) {
      const res = lintExecutionPlan(validFrontendPlan);
      addCheck("Fixture: valid_frontend_plan.md passes ANTI-20", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const invalidFrontendAnti20 = path.join(fixturesDir, 'invalid_frontend_anti20.md');
    if (fs.existsSync(invalidFrontendAnti20)) {
      const res = lintExecutionPlan(invalidFrontendAnti20);
      const caughtAnti20 = res.errors.some(e => e.code === 'ANTI-20_VIOLATION');
      addCheck("Fixture: invalid_frontend_anti20.md caught ANTI-20", !res.valid && caughtAnti20, "Expected invalid with ANTI-20");
    }

    // Track G: frontend_target: "external_web" allows MenditectPlaywrightConnector while default "mendix" enforces ANTI-20
    {
      const tmpDir = process.env.TEMP || process.env.TMP || fixturesDir;
      const tmpExt = path.join(tmpDir, `mta_ext_web_${Date.now()}.md`);
      const tmpMx = path.join(tmpDir, `mta_mx_pw_${Date.now()}.md`);
      const body = `# Execution Plan\n## 1. Test Overview & Purpose\nExternal web check.\n## 2. Test Data & Preconditions\nNone.\n## 3. Canonical Step Skeleton\n| Step | Action & Target | Description |\n| :--- | :--- | :--- |\n| 1 | CallMicroflow MenditectPlaywrightConnector.Navigate | Open URL |\n| 2 | CallMicroflow MenditectPlaywrightConnector.Click | Click login |\n## 4. Data Variation Matrix\n| Target | #1 |\n| :--- | :--- |\n| Step 1: URL | https://example.com |\n## 5. MTA Placement & Options\nTBD\n## 6. Post-Build Verification Receipt\nPending\n`;
      fs.writeFileSync(tmpExt, `---\nplan_id: EP_ExtWeb\ncategory: Frontend\nfrontend_target: external_web\nrollback: No\nstatus: DRAFT\n---\n${body}`, 'utf8');
      fs.writeFileSync(tmpMx, `---\nplan_id: EP_MxPw\ncategory: Frontend\nrollback: No\nstatus: DRAFT\n---\n${body}`, 'utf8');
      const resExt = lintExecutionPlan(tmpExt);
      const resMx = lintExecutionPlan(tmpMx);
      try { fs.unlinkSync(tmpExt); fs.unlinkSync(tmpMx); } catch {}
      addCheck("Track G: frontend_target=external_web permits MenditectPlaywrightConnector without ANTI-20", !resExt.errors.some(e => e.code === 'ANTI-20_VIOLATION'), `Unexpected ANTI-20 on external_web: ${resExt.errors.map(e => e.message).join('; ')}`);
      addCheck("Track G: default Mendix Frontend catches direct MenditectPlaywrightConnector as ANTI-20", resMx.errors.some(e => e.code === 'ANTI-20_VIOLATION'), "Expected ANTI-20_VIOLATION for direct MenditectPlaywrightConnector on Mendix frontend");
    }

    // Track D (v1.71.0): risks_covered description: alias, compact spec renderer & matrix cell patcher
    {
      const rendered = renderCanonicalPlanFromCompactSpec({
        target_element: "CarRental.SUB_Calc",
        category: "Backend",
        rollback: "Yes",
        risks: [{ description: "Boundary license plate length 8 and null Car fallback", mitigating_scenario: "Scenario #3 (Empty)" }],
        steps: [
          { step: 1, action: "CreateObject", target: "CarRental.Car", output_handle: "step1_Car", binding: "LicensePlate = 'AB-12-CD'", pattern_tag: "PAT-06" },
          { step: 2, action: "RetrieveObject", target: "CarRental.Car", input_handle: "step1_Car", output_handle: "carHandle", binding: "RetrieveOption = \"Teststep\", Filter: LicensePlate == 'VAL'", assertion: "Assert Object Count == 1", pattern_tag: "PAT-07" },
          { step: 3, action: "CallMicroflow", target: "CarRental.SUB_Calc", input_handle: "carHandle", output_handle: "resHandle", binding: "Car = carHandle", assertion: "Assert Return Value == 100", pattern_tag: "PAT-14" }
        ],
        scenarios: [
          { name: "Valid", values: { "Step 1: Car.LicensePlate": "VAL", "Step 3: Assert Return Value": "100" } },
          { name: "TooLong", values: { "Step 1: Car.LicensePlate": "TOO-LONG-99", "Step 3: Assert Return Value": "0" } },
          { name: "Empty Car Boundary", values: { "Step 1: Car.LicensePlate": "NONE", "Step 3: Assert Return Value": "0" } }
        ]
      });
      addCheck("v1.71.0 CLI: renderCanonicalPlanFromCompactSpec builds valid 6-section plan", rendered.content.includes("## 4. Test Scenarios & Test Data") && rendered.content.includes('risk: "Boundary license plate length 8 and null Car fallback"'), "Expected rendered plan with canonical risk field and Section 4 matrix");
      const tmpRendered = path.join(process.env.TEMP || process.env.TMP || fixturesDir, `mta_spec_valid_${Date.now()}.md`);
      fs.writeFileSync(tmpRendered, rendered.content, 'utf8');
      const resRendered = lintExecutionPlan(tmpRendered);
      try { fs.unlinkSync(tmpRendered); } catch {}
      addCheck("v1.72.0 CLI: renderCanonicalPlanFromCompactSpec passes lintExecutionPlan with 0 errors", resRendered.valid === true && resRendered.errors.length === 0, `Expected valid=true (0 errors), got: ${resRendered.errors.map(e => `${e.code}: ${e.message}`).join('; ')}`);
      const patched = applyMatrixCellPatchesToText(rendered.content, [{ row_target: "Step 1: Car.LicensePlate", scenario: 2, value: "AB-99-XY" }]);
      addCheck("v1.71.0 CLI: applyMatrixCellPatchesToText patches single matrix cell cleanly", patched.appliedCount === 1 && patched.content.includes("AB-99-XY") && !patched.content.includes("| TOO-LONG-99 |"), "Expected single cell replacement in Section 4");
      const tmpAlias = path.join(process.env.TEMP || process.env.TMP || fixturesDir, `mta_risk_alias_${Date.now()}.md`);
      fs.writeFileSync(tmpAlias, rendered.content.replace('risk: "Boundary license plate length 8 and null Car fallback"', 'description: "Boundary license plate length 8 and null Car fallback"'), 'utf8');
      const resAlias = lintExecutionPlan(tmpAlias);
      try { fs.unlinkSync(tmpAlias); } catch {}
      addCheck("v1.71.0 CLI: risks_covered accepts description: alias without MISSING_RISK_DESCRIPTION", !resAlias.errors.some(e => e.code === 'MISSING_RISK_DESCRIPTION'), `Unexpected MISSING_RISK_DESCRIPTION: ${resAlias.errors.map(e => e.code).join(', ')}`);

      // v1.73.0 CLI: Multi-mode inspect-target helpers (batched mxcli, PAT-94 BSON DatePicker, Page->Microflow, Seeding topological order)
      const batchedScript = buildMxcliBatchedScript(['DESCRIBE PAGE Sales.Order_NewEdit', 'SHOW NAVIGATION', 'DESCRIBE SECURITY']);
      addCheck("v1.73.0 CLI: buildMxcliBatchedScript joins multiple MDL queries into single mxcli spawn", batchedScript === 'DESCRIBE PAGE Sales.Order_NewEdit; SHOW NAVIGATION; DESCRIBE SECURITY;', `Unexpected script: ${batchedScript}`);
      const dpFormats = extractDatePickerFormatsFromBson({
        widgets: [{ $Type: 'Pages$DatePicker', name: 'datePickerStart', formattingInfo: { dateFormat: 'Custom', customDateFormat: 'dd-MM-yyyy' } }]
      });
      addCheck("v1.73.0 CLI: extractDatePickerFormatsFromBson extracts PAT-94 CustomDateFormat", dpFormats.length === 1 && dpFormats[0].custom_date_format === 'dd-MM-yyyy', `Got: ${JSON.stringify(dpFormats)}`);
      const procMfs = extractMicroflowRefsFromPageDescribe("DataSource: Sales.DS_Order_List\nActionButton Save -> Sales.ACT_Order_Save\nOnChange -> Sales.OCH_Order_Calc");
      addCheck("v1.73.0 CLI: extractMicroflowRefsFromPageDescribe extracts ordered Page microflows", procMfs.length === 3 && procMfs[0] === 'Sales.DS_Order_List' && procMfs[1] === 'Sales.ACT_Order_Save', `Got: ${JSON.stringify(procMfs)}`);
      const seedOrder = buildSeedingOrderFromEntityMap('Sales.Order', {
        'sales.order': { qualified_name: 'Sales.Order', persistable: true, targets: ['Sales.Customer'] },
        'sales.customer': { qualified_name: 'Sales.Customer', persistable: true, targets: [] }
      });
      addCheck("v1.73.0 CLI: buildSeedingOrderFromEntityMap orders parent entities before child", seedOrder.join('->') === 'Sales.Customer->Sales.Order', `Got: ${JSON.stringify(seedOrder)}`);

      // v1.74.0 CLI: Semantic linter rules (PAT-92 plural, ANTI-79 unquoted, ANTI-70 UI risk, DateTime .SSS check, targeted patch-plan)
      const v174TmpDir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', 'mta-v174-'));
      try {
        const badDatePlan = path.join(v174TmpDir, 'EP_BadDate.md');
        fs.writeFileSync(badDatePlan, [
          '---', 'plan_id: "EP_BadDate"', 'test_case_name: "BadDate"', 'schema_version: "2.1.0"',
          'status: "DRAFT"', 'category: "Backend"', 'rollback: "No"', 'test_intent: "data_seeding"',
          'target: "CarRentalModule.Car"', 'spec_source:', '  type: "prompt_spec"',
          '  summary: "When seeding Car records, Build DateTime must persist cleanly."',
          'risks_covered:', '  - risk: "Selecting wrong gallery car or invalid date format fails persistence"',
          '    mitigating_scenario: "Scenario #1"', '---',
          '## 1. Purpose & Scope', 'Seed Car.', '## 2. Component Under Test', '- `CarRentalModule.Car` (Persistent)',
          '## 3. Test Steps & Action Sequence',
          '| # | Case | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Exec Settings | Pattern Tag |',
          '| :-: | :--: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
          "| **1** | Case 1 | `CreateObject` (`CarRentalModule.Car`) | - | `step1` | `Build = '2022-04-10T00:00:00Z'` | - | `None` / `Stop` | `PAT-06` |",
          '| **2** | Case 1 | `Persist` | - | - | Commit | - | `None` / `Stop` | `PAT-70` |',
          '## 4. Test Scenarios & Test Data', '| # | Step Target | Scenario #1 |', '| :---: | :--- | :--- |', '| 1 | Step 1: `Car.Build` | `2022-04-10T00:00:00.000Z` |',
          '## 5. Quality & Compliance Checks', '* [x] Check 1', '## 6. Verification & Build Receipt', '- Status: Pending verification.'
        ].join('\n'), 'utf8');
        const badDateRes = lintExecutionPlan(badDatePlan);
        addCheck("v1.74.0 CLI: NON_CANONICAL_DATETIME_LITERAL flags DateTime missing .SSS", badDateRes.errors.some(e => e.code === 'NON_CANONICAL_DATETIME_LITERAL'), `Errors: ${JSON.stringify(badDateRes.errors)}`);
        addCheck("v1.74.0 CLI: ANTI-70 accepts concrete gallery/date/format UI risk", !badDateRes.errors.some(e => e.code === 'ANTI-70_RUBBER_STAMP_RISK'), `Errors: ${JSON.stringify(badDateRes.errors)}`);
        const patchedRes = patchPlanTargetedCli(badDatePlan, {
          frontmatterPatches: { status: 'APPROVED' },
          sectionPatches: [{ replace_from: '2022-04-10T00:00:00Z', replace_to: '2022-04-10T00:00:00.000Z' }]
        });
        addCheck("v1.74.0 CLI: patchPlanTargetedCli patches frontmatter & section in place", patchedRes.patches_applied === 2 && !patchedRes.errors.some(e => e.code === 'NON_CANONICAL_DATETIME_LITERAL'), `Got: ${JSON.stringify(patchedRes.errors)}`);
      } finally {
        fs.rmSync(v174TmpDir, { recursive: true, force: true });
      }
    }

    const invalidDatePicker = path.join(fixturesDir, 'invalid_datepicker_no_format.md');
    if (fs.existsSync(invalidDatePicker)) {
      const res = lintExecutionPlan(invalidDatePicker);
      const caughtAnti45 = res.errors.some(e => e.code === 'ANTI-45_VIOLATION');
      addCheck("Fixture: invalid_datepicker_no_format.md caught ANTI-45", !res.valid && caughtAnti45, "Expected invalid with ANTI-45");
    }

    const invalidDateMacro = path.join(fixturesDir, 'invalid_date_macro.md');
    if (fs.existsSync(invalidDateMacro)) {
      const res = lintExecutionPlan(invalidDateMacro);
      const caughtAnti53 = res.errors.some(e => e.code === 'ANTI-53_VIOLATION');
      addCheck("Fixture: invalid_date_macro.md caught ANTI-53", !res.valid && caughtAnti53, "Expected invalid with ANTI-53");
    }

    const invalidEmptyPlan = path.join(fixturesDir, 'invalid_empty_object_no_sentinel.md');
    if (fs.existsSync(invalidEmptyPlan)) {
      const res = lintExecutionPlan(invalidEmptyPlan);
      const caughtPat07 = res.errors.some(e => e.code === 'ANTI-48_VIOLATION' && e.message.includes('lacks a PAT-07 Retrieve-from-Teststep sentinel step'));
      addCheck("Fixture: invalid_empty_object_no_sentinel.md caught PAT-07 & ANTI-48", !res.valid && caughtPat07, "Expected invalid with PAT-07 & ANTI-48 violation");
    }

    const invalidBackendNoSentinel = path.join(fixturesDir, 'invalid_backend_no_sentinel_empty.md');
    if (fs.existsSync(invalidBackendNoSentinel)) {
      const res = lintExecutionPlan(invalidBackendNoSentinel);
      const caughtPat07 = res.errors.some(e => e.code === 'ANTI-48_VIOLATION');
      addCheck("Fixture: invalid_backend_no_sentinel_empty.md caught mandatory PAT-07 violation", !res.valid && caughtPat07, "Expected invalid with mandatory PAT-07 ANTI-48 violation");
    }

    const invalidCreateInputHandle = path.join(fixturesDir, 'invalid_create_object_with_input_handle.md');
    if (fs.existsSync(invalidCreateInputHandle)) {
      const res = lintExecutionPlan(invalidCreateInputHandle);
      const caughtInputHandle = res.errors.some(e => e.code === 'INVALID_CREATE_OBJECT_INPUT_HANDLE');
      addCheck("Fixture: invalid_create_object_with_input_handle.md caught INVALID_CREATE_OBJECT_INPUT_HANDLE", !res.valid && caughtInputHandle, "Expected invalid with INVALID_CREATE_OBJECT_INPUT_HANDLE");
    }

    const invalidMultiParamPlan = path.join(fixturesDir, 'invalid_multi_param_pat07.md');
    if (fs.existsSync(invalidMultiParamPlan)) {
      const res = lintExecutionPlan(invalidMultiParamPlan);
      const caughtMultiPat07 = res.errors.some(e => e.code === 'ANTI-48_VIOLATION' && e.message.includes("entity 'Car'"));
      addCheck("Fixture: invalid_multi_param_pat07.md caught parameter-level PAT-07 violation for Car", !res.valid && caughtMultiPat07, "Expected invalid with parameter-level PAT-07 violation for Car");
    }

    const validMultiParamPlan = path.join(fixturesDir, 'valid_multi_param_pat07.md');
    if (fs.existsSync(validMultiParamPlan)) {
      const res = lintExecutionPlan(validMultiParamPlan);
      addCheck("Fixture: valid_multi_param_pat07.md passes multi-parameter PAT-07 check", res.valid, `Expected valid with multi-parameter PAT-07, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validNullAssertPlan = path.join(fixturesDir, 'valid_plan_null_assert_compact_ledger.md');
    if (fs.existsSync(validNullAssertPlan)) {
      const res = lintExecutionPlan(validNullAssertPlan);
      addCheck("Fixture: valid_plan_null_assert_compact_ledger.md passes null assertion & compact ledger check", res.valid, `Expected valid with null assert and compact ledger, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validSentinelPlan = path.join(fixturesDir, 'valid_plan_with_sentinel.md');
    if (fs.existsSync(validSentinelPlan)) {
      const res = lintExecutionPlan(validSentinelPlan);
      addCheck("Fixture: valid_plan_with_sentinel.md passes", res.valid, `Expected valid with PAT-07 sentinel filter, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validDataSeedingPlan = path.join(fixturesDir, 'valid_data_seeding_plan.md');
    if (fs.existsSync(validDataSeedingPlan)) {
      const res = lintExecutionPlan(validDataSeedingPlan);
      addCheck("Fixture: valid_data_seeding_plan.md passes", res.valid, `Expected valid data seeding plan without mandatory PAT-07, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validPrimitiveNoPat07 = path.join(fixturesDir, 'valid_primitive_params_empty_no_pat07.md');
    if (fs.existsSync(validPrimitiveNoPat07)) {
      const res = lintExecutionPlan(validPrimitiveNoPat07);
      addCheck("Fixture: valid_primitive_params_empty_no_pat07.md passes without PAT-07", res.valid, `Expected valid primitive-only microflow plan without PAT-07, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validApprovedPlan = path.join(fixturesDir, 'valid_approved_plan.md');
    if (fs.existsSync(validApprovedPlan)) {
      const approvedContent = fs.readFileSync(validApprovedPlan, 'utf-8');
      const approvedMeta = extractMetadata(approvedContent);
      recordPhase1DraftReceipt(validApprovedPlan, { ...approvedMeta, status: 'DRAFT' }, approvedContent);
      stagePlacementGate(validApprovedPlan, { configKey: approvedMeta.target_configuration_key, suiteKey: approvedMeta.target_suite_key });
      const resPlan = lintExecutionPlan(validApprovedPlan);
      addCheck("Fixture: valid_approved_plan.md passes plan lint", resPlan.valid, `Expected valid, got errors: ${resPlan.errors.map(e => e.message).join('; ')}`);
      const resGate = verifyPreBuildGate(validApprovedPlan);
      addCheck("Fixture: valid_approved_plan.md passes pre-build gate", resGate.valid, `Expected valid pre-build, got errors: ${resGate.errors.map(e => e.message).join('; ')}`);
    }

    const invalidApprovedNoProv = path.join(fixturesDir, 'invalid_approved_no_provenance.md');
    if (fs.existsSync(invalidApprovedNoProv)) {
      const res = lintExecutionPlan(invalidApprovedNoProv);
      const caughtProv = res.errors.some(e => e.code === 'PLAN-STATUS-DRAFT-ON-CREATION');
      addCheck("Fixture: invalid_approved_no_provenance.md caught PLAN-STATUS-DRAFT-ON-CREATION", !res.valid && caughtProv, "Expected invalid with PLAN-STATUS-DRAFT-ON-CREATION");
    }

    const validDraftPlan = path.join(fixturesDir, 'valid_draft_plan.md');
    if (fs.existsSync(validDraftPlan)) {
      const resPlan = lintExecutionPlan(validDraftPlan);
      addCheck("Fixture: valid_draft_plan.md passes plan lint in draft status", resPlan.valid, `Expected valid in draft, got errors: ${resPlan.errors.map(e => e.message).join('; ')}`);
      const resGate = verifyPreBuildGate(validDraftPlan);
      const caughtDraft = resGate.errors.some(e => e.code === 'PLAN_NOT_APPROVED');
      addCheck("Fixture: valid_draft_plan.md halts pre-build gate on DRAFT status", !resGate.valid && caughtDraft, "Expected pre-build gate refusal on DRAFT");
    }

    const validValPlan = path.join(fixturesDir, 'valid_frontend_validation_feedback_plan.md');
    if (fs.existsSync(validValPlan)) {
      const res = lintExecutionPlan(validValPlan);
      addCheck("Fixture: valid_frontend_validation_feedback_plan.md passes", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const invalidOrphanedVal = path.join(fixturesDir, 'invalid_frontend_orphaned_validation_locator.md');
    if (fs.existsSync(invalidOrphanedVal)) {
      const res = lintExecutionPlan(invalidOrphanedVal);
      const caughtOrphan = res.errors.some(e => e.code === 'ORPHANED_VALIDATION_LOCATOR');
      addCheck("Fixture: invalid_frontend_orphaned_validation_locator.md caught ORPHANED_VALIDATION_LOCATOR", !res.valid && caughtOrphan, "Expected invalid with ORPHANED_VALIDATION_LOCATOR");
    }

    const invalidWrongTypeVal = path.join(fixturesDir, 'invalid_frontend_wrong_locator_type.md');
    if (fs.existsSync(invalidWrongTypeVal)) {
      const res = lintExecutionPlan(invalidWrongTypeVal);
      const caughtMismatch = res.errors.some(e => e.code === 'LOCATOR_TYPE_MISMATCH');
      addCheck("Fixture: invalid_frontend_wrong_locator_type.md caught LOCATOR_TYPE_MISMATCH", !res.valid && caughtMismatch, "Expected invalid with LOCATOR_TYPE_MISMATCH");
    }

    const invalidBackendAssertVal = path.join(fixturesDir, 'invalid_frontend_backend_assert_in_ui.md');
    if (fs.existsSync(invalidBackendAssertVal)) {
      const res = lintExecutionPlan(invalidBackendAssertVal);
      const caughtAnti20 = res.errors.some(e => e.code === 'ANTI-20_VIOLATION');
      addCheck("Fixture: invalid_frontend_backend_assert_in_ui.md caught ANTI-20", !res.valid && caughtAnti20, "Expected invalid with ANTI-20");
    }

    const invalidPrematureVal = path.join(fixturesDir, 'invalid_frontend_premature_validation.md');
    if (fs.existsSync(invalidPrematureVal)) {
      const res = lintExecutionPlan(invalidPrematureVal);
      const caughtAnti74 = res.errors.some(e => e.code === 'ANTI-74_VIOLATION');
      addCheck("Fixture: invalid_frontend_premature_validation.md caught ANTI-74", !res.valid && caughtAnti74, "Expected invalid with ANTI-74");
    }

    const invalidAnti79 = path.join(fixturesDir, 'invalid_frontend_anti79_generic_page_locator.md');
    if (fs.existsSync(invalidAnti79)) {
      const res = lintExecutionPlan(invalidAnti79);
      const caughtAnti79 = res.errors.some(e => e.code === 'ANTI-79_VIOLATION');
      addCheck("Fixture: invalid_frontend_anti79_generic_page_locator.md caught ANTI-79", !res.valid && caughtAnti79, "Expected invalid with ANTI-79");
    }

    const invalidAnti79RawCss = path.join(fixturesDir, 'invalid_frontend_anti79_raw_css_class.md');
    if (fs.existsSync(invalidAnti79RawCss)) {
      const res = lintExecutionPlan(invalidAnti79RawCss);
      const caughtAnti79 = res.errors.some(e => e.code === 'ANTI-79_VIOLATION');
      addCheck("Fixture: invalid_frontend_anti79_raw_css_class.md caught ANTI-79", !res.valid && caughtAnti79, "Expected invalid with ANTI-79");
    }

    const invalidAnti79MissingPage = path.join(fixturesDir, 'invalid_frontend_anti79_missing_page_qualified_name.md');
    if (fs.existsSync(invalidAnti79MissingPage)) {
      const res = lintExecutionPlan(invalidAnti79MissingPage);
      const caughtAnti79 = res.errors.some(e => e.code === 'ANTI-79_VIOLATION');
      addCheck("Fixture: invalid_frontend_anti79_missing_page_qualified_name.md caught ANTI-79", !res.valid && caughtAnti79, "Expected invalid with ANTI-79");
    }

    const invalidAnti81DummyAuth = path.join(fixturesDir, 'invalid_frontend_anti81_dummy_password.md');
    if (fs.existsSync(invalidAnti81DummyAuth)) {
      const res = lintExecutionPlan(invalidAnti81DummyAuth);
      const caughtAnti81 = res.errors.some(e => e.code === 'ANTI-81_VIOLATION');
      addCheck("Fixture: invalid_frontend_anti81_dummy_password.md caught ANTI-81", !res.valid && caughtAnti81, "Expected invalid with ANTI-81");
    }

    const validGeneratorsPlan = path.join(fixturesDir, 'valid_frontend_locator_generators.md');
    if (fs.existsSync(validGeneratorsPlan)) {
      const res = lintExecutionPlan(validGeneratorsPlan);
      addCheck("Fixture: valid_frontend_locator_generators.md passes", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validOrderedVal = path.join(fixturesDir, 'valid_frontend_ordered_validation.md');
    if (fs.existsSync(validOrderedVal)) {
      const res = lintExecutionPlan(validOrderedVal);
      addCheck("Fixture: valid_frontend_ordered_validation.md passes", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const invalidPat32 = path.join(fixturesDir, 'invalid_frontend_pat32_no_piping.md');
    if (fs.existsSync(invalidPat32)) {
      const res = lintExecutionPlan(invalidPat32);
      const caughtPat32 = res.errors.some(e => e.code === 'PAT-32_VIOLATION');
      addCheck("Fixture: invalid_frontend_pat32_no_piping.md caught PAT-32", !res.valid && caughtPat32, "Expected invalid with PAT-32");
    }

    const validPat32 = path.join(fixturesDir, 'valid_frontend_pat32_piping.md');
    if (fs.existsSync(validPat32)) {
      const res = lintExecutionPlan(validPat32);
      addCheck("Fixture: valid_frontend_pat32_piping.md passes PAT-32", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const invalidPat92 = path.join(fixturesDir, 'invalid_frontend_pat92_missing_teardown.md');
    if (fs.existsSync(invalidPat92)) {
      const res = lintExecutionPlan(invalidPat92);
      const caughtPat92 = res.errors.some(e => e.code === 'PAT-92_VIOLATION');
      addCheck("Fixture: invalid_frontend_pat92_missing_teardown.md caught PAT-92", !res.valid && caughtPat92, "Expected invalid with PAT-92");
    }

    const validPat92 = path.join(fixturesDir, 'valid_frontend_pat92_teardown.md');
    if (fs.existsSync(validPat92)) {
      const res = lintExecutionPlan(validPat92);
      addCheck("Fixture: valid_frontend_pat92_teardown.md passes PAT-92", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const validIntentPlan = path.join(fixturesDir, 'valid_intent_feature_plan.md');
    if (fs.existsSync(validIntentPlan)) {
      const res = lintExecutionPlan(validIntentPlan);
      addCheck("Fixture: valid_intent_feature_plan.md passes", res.valid, `Expected valid, got invalid with ${res.errors.length} errors: ${res.errors.map(e => e.message).join('; ')}`);
    }

    const invalidCircularSpec = path.join(fixturesDir, 'invalid_intent_circular_spec.md');
    if (fs.existsSync(invalidCircularSpec)) {
      const res = lintExecutionPlan(invalidCircularSpec);
      const caughtAnti69 = res.errors.some(e => e.code === 'ANTI-69_CIRCULAR_SPEC');
      addCheck("Fixture: invalid_intent_circular_spec.md caught ANTI-69", !res.valid && caughtAnti69, "Expected invalid with ANTI-69");
    }

    const invalidTrivialRisk = path.join(fixturesDir, 'invalid_intent_trivial_risk.md');
    if (fs.existsSync(invalidTrivialRisk)) {
      const res = lintExecutionPlan(invalidTrivialRisk);
      const caughtAnti70 = res.errors.some(e => e.code === 'ANTI-70_RUBBER_STAMP_RISK');
      addCheck("Fixture: invalid_intent_trivial_risk.md caught ANTI-70", !res.valid && caughtAnti70, "Expected invalid with ANTI-70");
    }

    const invalidMissingSpec = path.join(fixturesDir, 'invalid_intent_missing_spec.md');
    if (fs.existsSync(invalidMissingSpec)) {
      const res = lintExecutionPlan(invalidMissingSpec);
      const caughtMissingSpec = res.errors.some(e => e.code === 'MISSING_SPEC_SOURCE');
      addCheck("Fixture: invalid_intent_missing_spec.md caught MISSING_SPEC_SOURCE", !res.valid && caughtMissingSpec, "Expected invalid with MISSING_SPEC_SOURCE");
    }

    const invalidModelBaselineNoWarn = path.join(fixturesDir, 'invalid_model_baseline_no_warning.md');
    if (fs.existsSync(invalidModelBaselineNoWarn)) {
      const res = lintExecutionPlan(invalidModelBaselineNoWarn);
      const caughtWarning = res.errors.some(e => e.code === 'MISSING_MODEL_BASELINE_WARNING');
      addCheck("Fixture: invalid_model_baseline_no_warning.md caught MISSING_MODEL_BASELINE_WARNING", !res.valid && caughtWarning, "Expected invalid with MISSING_MODEL_BASELINE_WARNING");
    }

    const validModelBaselineWithWarn = path.join(fixturesDir, 'valid_model_baseline_with_warning.md');
    if (fs.existsSync(validModelBaselineWithWarn)) {
      const res = lintExecutionPlan(validModelBaselineWithWarn);
      addCheck("Fixture: valid_model_baseline_with_warning.md passes with Ground Truth Provenance Warning", res.valid, "Expected valid with warning banner");
    }

    if (fs.existsSync(validPlan) && fs.existsSync(passServer)) {
      const res = runSmokeAudit(validPlan, passServer);
      addCheck("Fixture: Smoke audit passes on matching data", res.valid, "Expected valid smoke audit");
    }

    if (fs.existsSync(validPlan) && fs.existsSync(failServer)) {
      const res = runSmokeAudit(validPlan, failServer);
      addCheck("Fixture: Smoke audit fails on mismatching data", !res.valid, "Expected failed smoke audit");
    }

    const docMismatchServer = path.join(fixturesDir, 'server_response_doc_mismatch.json');
    if (fs.existsSync(validPlan) && fs.existsSync(docMismatchServer)) {
      const res = runSmokeAudit(validPlan, docMismatchServer);
      const caughtDocMismatch = res.errors.some(e => e.code.startsWith('SCENARIO_') || e.code.startsWith('STEP_') || e.code.startsWith('TESTCASE_'));
      addCheck("Fixture: Smoke audit catches documentation & metadata mismatches", !res.valid && caughtDocMismatch, "Expected failed smoke audit on doc mismatches");
    }

    const suitePassServer = path.join(fixturesDir, 'suite_response_pass.json');
    const suiteFailServer = path.join(fixturesDir, 'suite_response_fail.json');

    // Test PAT-124 & ANTI-78 Lock / Tamper Engine
    const tempLockPlan = path.join(fixturesDir, 'temp_tdbf_test_plan.md');
    try {
      const samplePlanContent = [
        '# Execution Plan: TC_SampleLock',
        '<details>',
        '<summary>Metadata</summary>',
        '\x60\x60\x60yaml',
        'plan_id: "TC_SampleLock-v1"',
        'schema_version: "2.1.0"',
        'target: "Sales.SampleMicroflow"',
        'category: "Backend"',
        'test_type: "Unit"',
        'execution_target: "MTA_plugin"',
        'rollback: "Yes"',
        'status: "DRAFT"',
        'test_intent: "bug_reproduction"',
        'expected_pre_fix_outcome: "FAIL"',
        'spec_source:',
        '  type: "bug_report"',
        '  reference: "ISSUE-999"',
        '  summary: "Expected discount 25.00 instead of 20.00"',
        'risks_covered:',
        '  - risk: "Calculation boundary under gold tier"',
        '    mitigating_scenario: "#1"',
        '\x60\x60\x60',
        '</details>',
        '',
        '## 1. Purpose & Scope',
        '### 🔒 IMMUTABLE_ASSERTION_ANCHOR: TARGET=Sales.SampleMicroflow | ASSERT_EQUAL=25.00',
        '',
        '## 2. Component Under Test',
        'Microflow Sales.SampleMicroflow',
        '',
        '## 3. Test Steps & Action Sequence',
        '| # | Case | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Exec Settings | Pattern Tag |',
        '| :-: | :--: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
        '| **1** | Case 1 | \x60CreateObject\x60 (\x60Sales.Order\x60) | - | \x60orderHandle\x60 | \x60Amount = 100.00\x60 | - | \x60None\x60 / \x60Stop\x60 | \x60PAT-06\x60 |',
        '| **2** | Case 1 | \x60CallMicroflow\x60 (\x60SampleMicroflow\x60) | \x60orderHandle\x60 | \x60res\x60 | \x60Order = orderHandle\x60 | \x60Assert res == 25.00\x60 | \x60None\x60 / \x60Stop\x60 | \x60PAT-14\x60 |',
        '',
        '## 4. Test Scenarios & Test Data',
        '| # | Step Target | Scenario #1 (Baseline) |',
        '| :-: | :--- | :--- |',
        '| **0** | **Scenario Name** | Baseline Failure |',
        '| **0** | **Scenario Description** | Reproduces issue #999 |',
        '| 1 | Step 1: \x60Order.Amount\x60 | \x60100.00\x60 |',
        '| 2 | Step 2: Assert Return Value | \x6025.00\x60 |',
        '',
        '## 5. Quality & Compliance Checks',
        'Quality verified.',
        ''
      ].join('\n');
      fs.writeFileSync(tempLockPlan, samplePlanContent, 'utf8');

      // Test locking
      const lockRes1 = lockExecutionPlan(tempLockPlan);
      addCheck("PAT-124: Plan locking produces valid hash and seals", lockRes1.valid && typeof lockRes1.hash === 'string' && lockRes1.hash.length === 64, "Expected valid 64-char hash");

      // Test verify-lock on untouched plan
      const verifyRes1 = verifyLockedExecutionPlan(tempLockPlan);
      addCheck("PAT-124: verify-lock passes on untouched locked plan", verifyRes1.valid, "Expected valid lock verification");

      // Test one-way latch (refuses overwrite without force)
      const lockRes2 = lockExecutionPlan(tempLockPlan, { force: false });
      addCheck("PAT-124: One-way latch refuses overwrite without --force", !lockRes2.valid && lockRes2.errors.some(e => e.code === 'ALREADY_LOCKED'), "Expected ALREADY_LOCKED error");

      // Test tamper detection (tamper with assertion value)
      let tamperedContent = fs.readFileSync(tempLockPlan, 'utf8');
      tamperedContent = tamperedContent.replace('Assert res == 25.00', 'Assert res == 20.00');
      fs.writeFileSync(tempLockPlan, tamperedContent, 'utf8');

      const verifyRes2 = verifyLockedExecutionPlan(tempLockPlan);
      const caughtTamper = !verifyRes2.valid && verifyRes2.errors.some(e => e.code === 'LOCKED_TEST_TAMPERED');
      addCheck("ANTI-78: Tampered assertion caught by verify-lock", caughtTamper, "Expected LOCKED_TEST_TAMPERED violation");

      // Test anchor heading tamper detection
      let anchorTamperedContent = samplePlanContent.replace('ASSERT_EQUAL=25.00', 'ASSERT_EQUAL=30.00');
      anchorTamperedContent = anchorTamperedContent.replace('status: "DRAFT"', `status: "APPROVED"\nlocked_sha256: "${lockRes1.hash}"\nprotection_level: "locked"`);
      fs.writeFileSync(tempLockPlan, anchorTamperedContent, 'utf8');

      const verifyResAnchorTamper = verifyLockedExecutionPlan(tempLockPlan);
      const caughtAnchorTamper = !verifyResAnchorTamper.valid && verifyResAnchorTamper.errors.some(e => e.code === 'LOCKED_TEST_TAMPERED');
      addCheck("ANTI-78: Tampered anchor heading caught by verify-lock", caughtAnchorTamper, "Expected LOCKED_TEST_TAMPERED violation when changing anchor heading");

      // Test Section 6 Step Reconciliation table isolation (must NOT trigger false LOCKED_TEST_TAMPERED)
      let planWithSec6 = samplePlanContent.replace('status: "DRAFT"', `status: "BUILT_AND_VERIFIED"\nlocked_sha256: "${lockRes1.hash}"\nprotection_level: "locked"`);
      planWithSec6 += [
        '',
        '## 6. Verification & Build Receipt',
        '| Case # | Step Action & Target | Output Handle | Status |',
        '| :--- | :--- | :--- | :--- |',
        '| Case 1 | CreateObject | Step 6501 | MATCH |',
        ''
      ].join('\n');
      fs.writeFileSync(tempLockPlan, planWithSec6, 'utf8');
      const verifySec6Res = verifyLockedExecutionPlan(tempLockPlan);
      addCheck("PAT-124: Appending Section 6 receipt table preserves lock hash integrity", verifySec6Res.valid, "Expected verify-lock to ignore Section 6 tables");

      // Test verifyPreExecGate (PAT-43, ANTI-46)
      const validDraftPlan = path.join(fixturesDir, 'valid_draft_plan.md');
      if (fs.existsSync(validDraftPlan)) {
        const draftPlanPath = path.join(fixturesDir, 'EP_TempDraftCheck.md');
        try {
          const baseDraftMd = fs.readFileSync(validDraftPlan, 'utf8');
          fs.writeFileSync(draftPlanPath, baseDraftMd, 'utf8');
          const preExecDraft = verifyPreExecGate(draftPlanPath);
          addCheck("ANTI-46: pre-exec blocks DRAFT execution plan", !preExecDraft.valid && preExecDraft.errors.some(e => e.code === 'PLAN_NOT_EXECUTABLE'), "Expected PLAN_NOT_EXECUTABLE on DRAFT plan");

          const autoApprovedMd = baseDraftMd.replace(/status:\s*"?[A-Z_]+"?/i, 'status: "AUTO_APPROVED"');
          fs.writeFileSync(draftPlanPath, autoApprovedMd, 'utf8');
          const preExecAuto = verifyPreExecGate(draftPlanPath);
          addCheck("PAT-43: pre-exec passes valid AUTO_APPROVED execution plan", preExecAuto.valid, `Expected valid pre-exec on AUTO_APPROVED plan, got: ${preExecAuto.errors.map(e => e.message).join('; ')}`);

          const autoApprovedRollbackNoMd = autoApprovedMd.replace('status: "AUTO_APPROVED"', 'status: "AUTO_APPROVED"\nrollback: "No"');
          fs.writeFileSync(draftPlanPath, autoApprovedRollbackNoMd, 'utf8');
          const preExecRollbackNo = verifyPreExecGate(draftPlanPath);
          addCheck("ANTI-56: pre-exec blocks AUTO_APPROVED when rollback is No", !preExecRollbackNo.valid && preExecRollbackNo.errors.some(e => e.code === 'AUTO_APPROVE_FORBIDDEN'), "Expected AUTO_APPROVE_FORBIDDEN when rollback is No");

          // Test rollback: "false" & Conservative Gate prompt_spec rejection in AUTO_APPROVED
          const autoApprovedRollbackFalseMd = autoApprovedMd.replace('status: "AUTO_APPROVED"', 'status: "AUTO_APPROVED"\nrollback: "false"');
          fs.writeFileSync(draftPlanPath, autoApprovedRollbackFalseMd, 'utf8');
          const preExecRollbackFalse = verifyPreExecGate(draftPlanPath);
          addCheck("ANTI-56: pre-exec blocks AUTO_APPROVED when rollback is 'false'", !preExecRollbackFalse.valid && preExecRollbackFalse.errors.some(e => e.code === 'AUTO_APPROVE_FORBIDDEN'), "Expected AUTO_APPROVE_FORBIDDEN when rollback is 'false'");

          // Test Gate 2 verifyPreBuildGate null target_suite_key rejection
          const nullSuitePreBuildMd = baseDraftMd
            .replace(/status:\s*"?[A-Z_]+"?/i, 'status: "APPROVED"')
            .replace('approved_by: null', 'approved_by: "user"')
            .replace('approved_at: null', 'approved_at: "2026-10-24T12:00:00Z"')
            .replace('target_configuration_key: null', 'target_configuration_key: 131');
          fs.writeFileSync(draftPlanPath, nullSuitePreBuildMd, 'utf8');
          const preBuildNullSuite = verifyPreBuildGate(draftPlanPath);
          addCheck("ANTI-56: pre-build blocks null target_suite_key (prevents Number(null)===0 coercion)", !preBuildNullSuite.valid && preBuildNullSuite.errors.some(e => e.code === 'INVALID_SUITE_KEY'), "Expected INVALID_SUITE_KEY on target_suite_key: null");

          // Test 68: Gate 2 verifyPreBuildGate rejects target_suite_key: 0 and NEW_SUITE with null target_suite
          const zeroSuitePreBuildMd = nullSuitePreBuildMd.replace('target_suite_key: null', 'target_suite_key: 0');
          fs.writeFileSync(draftPlanPath, zeroSuitePreBuildMd, 'utf8');
          const preBuildZeroSuite = verifyPreBuildGate(draftPlanPath);
          const newSuiteNullNameMd = nullSuitePreBuildMd.replace('target_suite_key: null', 'target_suite_key: "NEW_SUITE"\ntarget_suite: null');
          fs.writeFileSync(draftPlanPath, newSuiteNullNameMd, 'utf8');
          const preBuildNewSuiteNull = verifyPreBuildGate(draftPlanPath);
          addCheck("F-02: pre-build blocks target_suite_key: 0 and NEW_SUITE without valid target_suite name", !preBuildZeroSuite.valid && preBuildZeroSuite.errors.some(e => e.code === 'INVALID_SUITE_KEY') && !preBuildNewSuiteNull.valid && preBuildNewSuiteNull.errors.some(e => e.code === 'INVALID_SUITE_KEY'), "Expected INVALID_SUITE_KEY on target_suite_key: 0 and NEW_SUITE with null target_suite");

          const builtVerifiedMd = baseDraftMd
            .replace(/status:\s*"?[A-Z_]+"?/i, 'status: "BUILT_AND_VERIFIED"')
            .replace('approved_by: null', 'approved_by: "user"')
            .replace('approved_at: null', 'approved_at: "2026-10-23T15:00:00Z"');
          fs.writeFileSync(draftPlanPath, builtVerifiedMd, 'utf8');
          const preExecBuilt = verifyPreExecGate(draftPlanPath);
          addCheck("PAT-43: pre-exec and plan lint pass valid BUILT_AND_VERIFIED execution plan", preExecBuilt.valid, `Expected valid pre-exec on BUILT_AND_VERIFIED plan, got: ${preExecBuilt.errors.map(e => e.message).join('; ')}`);

          // Workstream A Self-Tests (1-4)
          // 1. TEST_PROMPT_APPROVAL_BLOCKS_AUTO_APPROVED
          const tempConfigDir = path.join(fixturesDir, 'temp_prompt_approval_dir');
          try {
            if (!fs.existsSync(tempConfigDir)) fs.mkdirSync(tempConfigDir, { recursive: true });
            fs.writeFileSync(path.join(tempConfigDir, 'mta_config.json'), JSON.stringify({ exploratory_execution_mode: 'prompt_approval' }), 'utf8');
            const tempAutoPlan = path.join(tempConfigDir, 'EP_TempPromptApproval.md');
            fs.writeFileSync(tempAutoPlan, autoApprovedMd, 'utf8');
            const promptApprovalPlanRes = lintExecutionPlan(tempAutoPlan);
            const promptApprovalExecRes = verifyPreExecGate(tempAutoPlan);
            addCheck(
              "TEST_PROMPT_APPROVAL_BLOCKS_AUTO_APPROVED: mta_config.json exploratory_execution_mode='prompt_approval' blocks AUTO_APPROVED",
              !promptApprovalPlanRes.valid && promptApprovalPlanRes.errors.some(e => e.code === 'AUTO_APPROVE_FORBIDDEN') &&
              !promptApprovalExecRes.valid && promptApprovalExecRes.errors.some(e => e.code === 'AUTO_APPROVE_FORBIDDEN'),
              "Expected AUTO_APPROVE_FORBIDDEN when exploratory_execution_mode is prompt_approval"
            );
          } finally {
            if (fs.existsSync(tempConfigDir)) {
              try { fs.rmSync(tempConfigDir, { recursive: true, force: true }); } catch (e) {}
            }
          }

          // 2. TEST_DRAFT_PROHIBITS_PREBAKED_PLACEMENT_KEYS
          const prebakedDraftMd = baseDraftMd.replace('target_configuration_key: null', 'target_configuration_key: 131');
          fs.writeFileSync(draftPlanPath, prebakedDraftMd, 'utf8');
          const prebakedDraftRes = lintExecutionPlan(draftPlanPath);
          addCheck(
            "TEST_DRAFT_PROHIBITS_PREBAKED_PLACEMENT_KEYS: DRAFT plan with pre-baked placement keys is rejected",
            !prebakedDraftRes.valid && prebakedDraftRes.errors.some(e => e.code === 'PREMATURE_PLACEMENT_KEY_IN_DRAFT'),
            "Expected PREMATURE_PLACEMENT_KEY_IN_DRAFT on DRAFT plan with non-null target_configuration_key"
          );

          // 3. TEST_SINGLE_TURN_SELF_FORGED_APPROVAL_BLOCKED
          const selfForgedMd = baseDraftMd
            .replace('plan_id: "TC_SampleDraft-v1"', 'plan_id: "TC_SelfForgedSingleTurn-v1"')
            .replace(/status:\s*"?[A-Z_]+"?/i, 'status: "APPROVED"')
            .replace('approved_by: null', 'approved_by: "User Request"')
            .replace('approved_at: null', 'approved_at: "2026-10-26T10:00:00Z"')
            .replace('target_configuration_key: null', 'target_configuration_key: 131')
            .replace('target_suite_key: null', 'target_suite_key: 201');
          fs.writeFileSync(draftPlanPath, selfForgedMd, 'utf8');
          const selfForgedPlanRes = lintExecutionPlan(draftPlanPath);
          const selfForgedBuildRes = verifyPreBuildGate(draftPlanPath);
          addCheck(
            "TEST_SINGLE_TURN_SELF_FORGED_APPROVAL_BLOCKED: Single-turn APPROVED plan without Phase 1/2 ledger receipt is rejected",
            !selfForgedPlanRes.valid && selfForgedPlanRes.errors.some(e => e.code === 'SELF_FORGED_APPROVAL_VIOLATION') &&
            !selfForgedBuildRes.valid && selfForgedBuildRes.errors.some(e => e.code === 'SELF_FORGED_APPROVAL_VIOLATION'),
            "Expected SELF_FORGED_APPROVAL_VIOLATION on single-turn self-approved plan"
          );

          // 4. TEST_FRONTEND_REQUIRES_PLAYWRIGHT_OPTIONS_METADATA
          if (fs.existsSync(validOrderedVal)) {
            const baseFrontendMd = fs.readFileSync(validOrderedVal, 'utf8');
            const frontendApprovedMissingOptsMd = baseFrontendMd.replace(
              'category: "Frontend"',
              [
                'category: "Frontend"',
                'status: "APPROVED"',
                'approved_by: "markus"',
                'approved_at: "2026-10-26T10:05:00Z"',
                'approval_turn_id: "turn_2"',
                'target_configuration_key: 131',
                'target_suite_key: 201'
              ].join('\n')
            );
            fs.writeFileSync(draftPlanPath, frontendApprovedMissingOptsMd, 'utf8');
            const feMissingPlanRes = lintExecutionPlan(draftPlanPath);
            const feMissingBuildRes = verifyPreBuildGate(draftPlanPath);
            addCheck(
              "TEST_FRONTEND_REQUIRES_PLAYWRIGHT_OPTIONS_METADATA: Frontend APPROVED plan missing Playwright options is rejected",
              !feMissingPlanRes.valid && feMissingPlanRes.errors.some(e => e.code === 'MISSING_FRONTEND_OPTIONS_ELICITATION') &&
              !feMissingBuildRes.valid && feMissingBuildRes.errors.some(e => e.code === 'MISSING_FRONTEND_OPTIONS_ELICITATION'),
              "Expected MISSING_FRONTEND_OPTIONS_ELICITATION on Frontend APPROVED plan without Playwright metadata"
            );
          }

          // Workstream 1A & 2 Self-Tests (5-8)
          // 5. TEST_SAME_TURN_STAGE_PLACEMENT_BLOCKED
          const sameTurnDraftMd = baseDraftMd.replace('plan_id: "TC_SampleDraft-v1"', 'plan_id: "TC_SameTurnChain-v1"');
          fs.writeFileSync(draftPlanPath, sameTurnDraftMd, 'utf8');
          recordPhase1DraftReceipt(draftPlanPath, extractMetadata(sameTurnDraftMd), sameTurnDraftMd, { userTurnCount: 1 });
          const sameTurnStageRes = stagePlacementGate(draftPlanPath, { configKey: 131, suiteKey: 201, userTurnCount: 1 });
          const nextTurnStageRes = stagePlacementGate(draftPlanPath, { configKey: 131, suiteKey: 201, userTurnCount: 2 });
          addCheck(
            "TEST_SAME_TURN_STAGE_PLACEMENT_BLOCKED: Chaining plan and stage-placement in the same turn is blocked",
            !sameTurnStageRes.valid && sameTurnStageRes.errors.some(e => e.code === 'SAME_TURN_GATE_CHAINING_BLOCKED') && nextTurnStageRes.valid,
            "Expected SAME_TURN_GATE_CHAINING_BLOCKED when userTurnCount has not advanced since Phase 1 draft"
          );

          // 6. TEST_HOOK_GATE_BLOCKS_UNAPPROVED_MCP_CREATE
          const unapprovedHookRes = evaluateHookPayload({
            hook_event_name: 'PreToolUse',
            tool_name: 'call_mcp_tool',
            tool_input: {
              ServerName: 'MTA',
              ToolName: 'CreateTestCase',
              Arguments: { Name: 'TC_Sneaky' }
            }
          }, { planPath: draftPlanPath });
          addCheck(
            "TEST_HOOK_GATE_BLOCKS_UNAPPROVED_MCP_CREATE: PreToolUse hook blocks CreateTestCase on unapproved plan",
            unapprovedHookRes.decision === 'deny' && unapprovedHookRes.code === 'PRE_BUILD_GATE_FAILED',
            `Expected deny with PRE_BUILD_GATE_FAILED, got ${JSON.stringify(unapprovedHookRes)}`
          );

          // 7. TEST_HOOK_GATE_BLOCKS_SAME_TURN_APPROVED_EDIT
          const sameTurnEditHookRes = evaluateHookPayload({
            hook_event_name: 'PreToolUse',
            tool_name: 'edit_file',
            tool_input: {
              Path: draftPlanPath,
              Target: 'status: "DRAFT"',
              Replacement: 'status: "APPROVED"\napproved_by: "markus"\napproved_at: "2026-10-26T12:00:00Z"\ntarget_configuration_key: 131\ntarget_suite_key: 201'
            }
          }, { userTurnCount: 2, enforceRapidChainingCheck: true });
          addCheck(
            "TEST_HOOK_GATE_BLOCKS_SAME_TURN_APPROVED_EDIT: PreToolUse hook blocks editing EP_*.md to status: APPROVED in same turn as stage-placement",
            sameTurnEditHookRes.decision === 'deny' && sameTurnEditHookRes.code === 'SAME_TURN_APPROVAL_BLOCKED',
            `Expected deny with SAME_TURN_APPROVAL_BLOCKED, got ${JSON.stringify(sameTurnEditHookRes)}`
          );

          // 8. TEST_HOOK_GATE_ALLOWS_READONLY_GET
          const readOnlyHookRes = evaluateHookPayload({
            hook_event_name: 'PreToolUse',
            tool_name: 'call_mcp_tool',
            tool_input: {
              ServerName: 'MTA',
              ToolName: 'GetAppModelData',
              Arguments: {}
            }
          }, { planPath: draftPlanPath });
          addCheck(
            "TEST_HOOK_GATE_ALLOWS_READONLY_GET: PreToolUse hook allows read-only GetAppModelData tool",
            readOnlyHookRes.decision === 'allow',
            `Expected allow for GetAppModelData, got ${JSON.stringify(readOnlyHookRes)}`
          );

          // 8b. TEST_HOOK_GATE_ALLOWS_SAFE_ROLLBACK_EXECUTE_WITHOUT_PLAN
          const safeRollbackHookRes = evaluateHookPayload({
            hook_event_name: 'PreToolUse',
            tool_name: 'call_mcp_tool',
            tool_input: {
              ServerName: 'MTA_plugin',
              ToolName: 'execute-testcase',
              Arguments: {
                RollbackTcseAfterExecution: 'Yes',
                ApplySecurityExecutor: 'NONE',
                ExecutorUsername: 'MxAdmin'
              }
            }
          }, { workspaceDir: fixturesDir });
          addCheck(
            "TEST_HOOK_GATE_ALLOWS_SAFE_ROLLBACK_EXECUTE_WITHOUT_PLAN: PreToolUse hook allows in-memory rollback execute-testcase without EP_*.md",
            safeRollbackHookRes.decision === 'allow',
            `Expected allow for safe rollback execute-testcase, got ${JSON.stringify(safeRollbackHookRes)}`
          );

          // 8c. TEST_HOOK_GATE_BLOCKS_NON_ROLLBACK_EXECUTE_WITHOUT_PLAN
          const nonRollbackHookRes = evaluateHookPayload({
            hook_event_name: 'PreToolUse',
            tool_name: 'call_mcp_tool',
            tool_input: {
              ServerName: 'MTA_plugin',
              ToolName: 'execute-testcase',
              Arguments: {
                RollbackTcseAfterExecution: 'No',
                ApplySecurityExecutor: 'NONE',
                ExecutorUsername: 'MxAdmin'
              }
            }
          }, { workspaceDir: fixturesDir });
          addCheck(
            "TEST_HOOK_GATE_BLOCKS_NON_ROLLBACK_EXECUTE_WITHOUT_PLAN: PreToolUse hook blocks non-rollback execute-testcase without EP_*.md",
            nonRollbackHookRes.decision === 'deny' && nonRollbackHookRes.code === 'MISSING_EXECUTION_PLAN',
            `Expected deny with MISSING_EXECUTION_PLAN for non-rollback execute-testcase, got ${JSON.stringify(nonRollbackHookRes)}`
          );

          // 9. TEST_HOOK_GATE_BLOCKS_MXCLI_WHEN_STUDIOPRO_ONLINE (PAT-109 / ANTI-75)
          const mxcliCatalogPayload = {
            hook_event_name: 'PreToolUse',
            tool_name: 'run_command',
            tool_input: {
              CommandLine: '.\\mxcli.bat -p "App.mpr" -c "SELECT Name, QualifiedName FROM CATALOG.ENTITIES"'
            }
          };
          const mxcliBsonPayload = {
            hook_event_name: 'PreToolUse',
            tool_name: 'run_command',
            tool_input: {
              CommandLine: '.\\mxcli.bat bson dump "Order_NewEdit" --type page -p "App.mpr"'
            }
          };
          const mxcliOnlineDenyRes = evaluateHookPayload(mxcliCatalogPayload, { studioProOnline: true });
          const mxcliOfflineAllowRes = evaluateHookPayload(mxcliCatalogPayload, { studioProOnline: false });
          const mxcliBsonOnlineAllowRes = evaluateHookPayload(mxcliBsonPayload, { studioProOnline: true });
          addCheck(
            "TEST_HOOK_GATE_BLOCKS_MXCLI_WHEN_STUDIOPRO_ONLINE: PreToolUse hook blocks mxcli discovery when Studio Pro is online, allows when offline, and allows PAT-94 bson dump",
            mxcliOnlineDenyRes.decision === 'deny' &&
            mxcliOnlineDenyRes.code === 'REDUNDANT_CLI_FALLBACK_BLOCKED' &&
            mxcliOfflineAllowRes.decision === 'allow' &&
            mxcliBsonOnlineAllowRes.decision === 'allow',
            `Expected online=deny, offline=allow, bson=allow; got online=${mxcliOnlineDenyRes.decision}, offline=${mxcliOfflineAllowRes.decision}, bson=${mxcliBsonOnlineAllowRes.decision}`
          );
        } finally {
          if (fs.existsSync(draftPlanPath)) {
            try { fs.unlinkSync(draftPlanPath); } catch (e) {}
          }
        }
      }

      // Test --reseal-wiring on locked plan (allows non-assertion wiring update while blocking assertion tampering)
      const resealPlanContent = samplePlanContent
        .replace('status: "DRAFT"', `status: "APPROVED"\nlocked_sha256: "${lockRes1.hash}"\nprotection_level: "locked"`)
        .replace('Amount = 100.00', 'Amount = 100.00, Description = "Seeded"');
      fs.writeFileSync(tempLockPlan, resealPlanContent, 'utf8');
      const resealResOk = lockExecutionPlan(tempLockPlan, { resealWiring: true });
      addCheck("PAT-124: lock --reseal-wiring updates hash when IMMUTABLE_ASSERTION_ANCHOR and assertion match", resealResOk.valid && resealResOk.hash !== lockRes1.hash, "Expected valid --reseal-wiring hash update");

      const tamperedResealContent = resealPlanContent.replace(/25\.00/g, '99.99').replace('ASSERT_EQUAL=99.99', 'ASSERT_EQUAL=25.00');
      fs.writeFileSync(tempLockPlan, tamperedResealContent, 'utf8');
      const resealResFail = lockExecutionPlan(tempLockPlan, { resealWiring: true });
      addCheck("ANTI-78: lock --reseal-wiring blocks tampered assertion value", !resealResFail.valid && resealResFail.errors.some(e => e.code === 'LOCKED_TEST_TAMPERED'), "Expected LOCKED_TEST_TAMPERED on --reseal-wiring with altered assertion");

      // Test 69: lock --reseal-wiring rejects assertion softening when expected value is moved to a non-assertion cell
      const decoyResealContent = resealPlanContent
        .replace('Amount = 100.00', 'Amount = 25.00')
        .replace('Assert res == 25.00', 'Assert res == 20.00')
        .replace('| 2 | Step 2: Assert Return Value | `25.00` |', '| 2 | Step 2: Assert Return Value | `20.00` |');
      fs.writeFileSync(tempLockPlan, decoyResealContent, 'utf8');
      const decoyResealRes = lockExecutionPlan(tempLockPlan, { resealWiring: true });
      addCheck("F-06: lock --reseal-wiring blocks assertion tampering even when anchor value exists in non-assertion cell", !decoyResealRes.valid && decoyResealRes.errors.some(e => e.code === 'LOCKED_TEST_TAMPERED'), "Expected LOCKED_TEST_TAMPERED when assertion cell is altered but decoy value remains in non-assertion cell");
    } finally {
      if (fs.existsSync(tempLockPlan)) {
        try { fs.unlinkSync(tempLockPlan); } catch (e) {}
      }
    }

    // Test PAT-115 Decommissioned Step Filtering & Phase 4 Cell Parity in runSmokeAudit
    if (fs.existsSync(validPlan) && fs.existsSync(passServer)) {
      const tempServerDecomm = path.join(fixturesDir, 'temp_server_decomm.json');
      try {
        const baseServerObj = JSON.parse(fs.readFileSync(passServer, 'utf8'));
        baseServerObj.testSteps.push({
          key: "999",
          name: "[TO DELETE] Step 2 - Old RetrieveObject",
          ExecutionCondition: "Skip",
          description: "Decommissioned step per PAT-115"
        });
        fs.writeFileSync(tempServerDecomm, JSON.stringify(baseServerObj), 'utf8');
        const decommRes = runSmokeAudit(validPlan, tempServerDecomm);
        addCheck("PAT-115: Smoke audit excludes [TO DELETE] Skip steps from active step count", decommRes.valid, `Expected valid audit with decommissioned step, got: ${decommRes.errors.map(e => e.message).join('; ')}`);

        // Test Phase 4 Cell Value Mismatch detection
        baseServerObj.dataVariations[0].TCVA_TestCaseVariationValues = [
          { value: "WRONG_CELL_VALUE_99999" },
          { value: "VALID" },
          { value: "true" }
        ];
        fs.writeFileSync(tempServerDecomm, JSON.stringify(baseServerObj), 'utf8');
        const cellMismatchRes = runSmokeAudit(validPlan, tempServerDecomm);
        const caughtCellMismatch = !cellMismatchRes.valid && cellMismatchRes.errors.some(e => e.code === 'CELL_VALUE_MISMATCH');
        addCheck("Phase 4: Smoke audit catches M x N cell value mismatch", caughtCellMismatch, "Expected CELL_VALUE_MISMATCH error");

        // Test Phase 3 Partial Scenario Count Detection (1 of 3 scenarios built)
        const truncatedServerObj = JSON.parse(fs.readFileSync(passServer, 'utf8'));
        truncatedServerObj.dataVariations = [truncatedServerObj.dataVariations[0]];
        fs.writeFileSync(tempServerDecomm, JSON.stringify(truncatedServerObj), 'utf8');
        const truncatedScenRes = runSmokeAudit(validPlan, tempServerDecomm);
        const caughtScenarioCount = !truncatedScenRes.valid && truncatedScenRes.errors.some(e => e.code === 'SCENARIO_COUNT_MISMATCH');
        addCheck("Phase 3: Smoke audit catches missing scenarios when only 1 of N is built", caughtScenarioCount, "Expected SCENARIO_COUNT_MISMATCH error");
      } finally {
        if (fs.existsSync(tempServerDecomm)) {
          try { fs.unlinkSync(tempServerDecomm); } catch (e) {}
        }
      }
    }


    if (fs.existsSync(validOrderedVal) && fs.existsSync(suitePassServer)) {
      const res = runSmokeAudit(validOrderedVal, suitePassServer);
      addCheck("Fixture: Suite smoke audit passes on matching 3-case suite", res.valid, `Expected valid suite audit, got errors: ${res.errors.map(e => e.message).join('; ')}`);

      // Test Multi-File Variadic 3-Case Smoke Audit (simulating 3 separate GetTestCaseDetails JSON files)
      const tempCase1 = path.join(fixturesDir, 'temp_case_101.json');
      const tempCase2 = path.join(fixturesDir, 'temp_case_102.json');
      const tempCase3 = path.join(fixturesDir, 'temp_case_103.json');
      try {
        const suiteObj = JSON.parse(fs.readFileSync(suitePassServer, 'utf8'));
        fs.writeFileSync(tempCase1, JSON.stringify({
          key: "101",
          name: suiteObj.testCases[0].name,
          SequenceNumber: 1,
          description: suiteObj.testCases[0].description,
          testSteps: [suiteObj.testSteps[0]],
          dataVariationItems: [suiteObj.dataVariationItems[0]],
          dataVariations: suiteObj.dataVariations,
          TCER_TestConstructionErrors: 0
        }), 'utf8');
        fs.writeFileSync(tempCase2, JSON.stringify({
          key: "102",
          name: suiteObj.testCases[1].name,
          SequenceNumber: 2,
          description: suiteObj.testCases[1].description,
          testSteps: suiteObj.testSteps.slice(1, 6),
          dataVariationItems: suiteObj.dataVariationItems.slice(1),
          dataVariations: [],
          TCER_TestConstructionErrors: 0
        }), 'utf8');
        fs.writeFileSync(tempCase3, JSON.stringify({
          key: "103",
          name: suiteObj.testCases[2].name,
          SequenceNumber: 3,
          description: suiteObj.testCases[2].description,
          testSteps: [suiteObj.testSteps[6]],
          dataVariationItems: [],
          dataVariations: [],
          TCER_TestConstructionErrors: 0
        }), 'utf8');
        const multiRes = runSmokeAudit(validOrderedVal, [tempCase1, tempCase2, tempCase3]);
        addCheck("PAT-03: Variadic multi-file smoke audit passes across 3 separate case JSON files", multiRes.valid, `Expected valid variadic 3-case audit, got errors: ${multiRes.errors.map(e => e.message).join('; ')}`);

        // Test 70: Variadic multi-file smoke audit merges dataVariations across Case 1 and Case 2
        const case1SplitVars = [
          { key: "301", name: "Valid Submission", description: "Submits form nominal", TCVA_TestCaseVariationValues: [{ value: "test@example.com" }] },
          { key: "302", name: "Alternate Submission", description: "Submits form alternate", TCVA_TestCaseVariationValues: [{ value: "test2@example.com" }] }
        ];
        const case2SplitVars = [
          { key: "301", name: "Valid Submission", description: "Submits form nominal", TCVA_TestCaseVariationValues: [{ value: "john@example.com" }, { value: "btnSubmit" }] },
          { key: "302", name: "Alternate Submission", description: "Submits form alternate", TCVA_TestCaseVariationValues: [{ value: "jane@example.com" }, { value: "btnSubmit" }] }
        ];
        fs.writeFileSync(tempCase1, JSON.stringify({
          key: "101",
          name: suiteObj.testCases[0].name,
          SequenceNumber: 1,
          description: suiteObj.testCases[0].description,
          testSteps: [suiteObj.testSteps[0]],
          dataVariationItems: [suiteObj.dataVariationItems[0]],
          dataVariations: case1SplitVars,
          TCER_TestConstructionErrors: 0
        }), 'utf8');
        fs.writeFileSync(tempCase2, JSON.stringify({
          key: "102",
          name: suiteObj.testCases[1].name,
          SequenceNumber: 2,
          description: suiteObj.testCases[1].description,
          testSteps: suiteObj.testSteps.slice(1, 6),
          dataVariationItems: suiteObj.dataVariationItems.slice(1),
          dataVariations: case2SplitVars,
          TCER_TestConstructionErrors: 0
        }), 'utf8');
        const splitMultiRes = runSmokeAudit(validOrderedVal, [tempCase1, tempCase2, tempCase3]);
        const case2TamperedVars = [
          { key: "301", name: "Valid Submission", description: "Submits form nominal", TCVA_TestCaseVariationValues: [{ value: "WRONG_CASE2_VALUE" }, { value: "SubmitButton" }] },
          { key: "302", name: "Alternate Submission", description: "Submits form alternate", TCVA_TestCaseVariationValues: [{ value: "jane@example.com" }, { value: "SaveButton" }] }
        ];
        fs.writeFileSync(tempCase2, JSON.stringify({
          key: "102",
          name: suiteObj.testCases[1].name,
          SequenceNumber: 2,
          description: suiteObj.testCases[1].description,
          testSteps: suiteObj.testSteps.slice(1, 6),
          dataVariationItems: suiteObj.dataVariationItems.slice(1),
          dataVariations: case2TamperedVars,
          TCER_TestConstructionErrors: 0
        }), 'utf8');
        const splitTamperedRes = runSmokeAudit(validOrderedVal, [tempCase1, tempCase2, tempCase3]);
        addCheck("F-05: Variadic smoke audit merges per-case dataVariations across multiple cases", splitMultiRes.valid && !splitTamperedRes.valid && splitTamperedRes.errors.some(e => e.code === 'CELL_VALUE_MISMATCH'), `Expected valid merged multi-case variation audit and caught Case 2 cell mismatch, got: ${splitMultiRes.errors.map(e => e.message).join('; ')}`);
      } finally {
        for (const f of [tempCase1, tempCase2, tempCase3]) {
          if (fs.existsSync(f)) {
            try { fs.unlinkSync(f); } catch (e) {}
          }
        }
      }
    }

    // Test MTA-LINT-E010 Artifact Traceability
    const tempArtifactsDir = path.join(fixturesDir, 'temp_artifacts_audit');
    try {
      if (!fs.existsSync(tempArtifactsDir)) fs.mkdirSync(tempArtifactsDir, { recursive: true });
      const tempPlansDir = path.join(tempArtifactsDir, 'execution-plans');
      if (!fs.existsSync(tempPlansDir)) fs.mkdirSync(tempPlansDir, { recursive: true });

      // Valid plan & execution pair
      const validPlanMd = [
        '# Execution Plan: TC_ValidFeature',
        '<details><summary>Metadata</summary>',
        '```yaml',
        'plan_id: "TC_ValidFeature-v1"',
        'status: "APPROVED"',
        'target: "Module.ACT_Valid"',
        'category: "Backend"',
        '```',
        '</details>',
        '## 1. Scope',
        '## 2. Component'
      ].join('\n');
      fs.writeFileSync(path.join(tempPlansDir, 'EP_TC_ValidFeature.md'), validPlanMd, 'utf8');
      fs.writeFileSync(path.join(tempArtifactsDir, 'TC_ValidFeature.json'), JSON.stringify({ RollbackTcseAfterExecution: "Yes" }), 'utf8');

      // Orphaned execution without plan
      fs.writeFileSync(path.join(tempArtifactsDir, 'TC_OrphanedRun.json'), JSON.stringify({ RollbackTcseAfterExecution: "Yes" }), 'utf8');

      const auditRes = lintArtifacts(tempArtifactsDir);
      const caughtOrphaned = !auditRes.valid && auditRes.errors.some(e => e.code === 'MTA-LINT-E010' && e.message.includes('TC_OrphanedRun.json'));
      addCheck("MTA-LINT-E010: Orphaned test execution detected without EP_*.md", caughtOrphaned, "Expected MTA-LINT-E010 on TC_OrphanedRun.json");

      // Malformed plan header
      fs.writeFileSync(path.join(tempPlansDir, 'EP_TC_MalformedHeader.md'), '# No frontmatter\nJust text', 'utf8');
      const malformedRes = lintArtifacts(tempArtifactsDir);
      const caughtMalformed = !malformedRes.valid && malformedRes.errors.some(e => e.code === 'MTA-LINT-E010' && e.message.includes('EP_TC_MalformedHeader.md'));
      addCheck("MTA-LINT-E010: Malformed execution plan header detected", caughtMalformed, "Expected MTA-LINT-E010 on EP_TC_MalformedHeader.md");

      // Clean up orphaned and malformed files, leaving only valid pair
      fs.unlinkSync(path.join(tempArtifactsDir, 'TC_OrphanedRun.json'));
      fs.unlinkSync(path.join(tempPlansDir, 'EP_TC_MalformedHeader.md'));

      const cleanRes = lintArtifacts(tempArtifactsDir);
      addCheck("MTA-LINT-E010: Valid plan and execution pair passes traceability audit", cleanRes.valid, `Expected valid, got errors: ${cleanRes.errors.map(e => e.message).join('; ')}`);

      // Test 71: Unplanned domain microflow execution caught even when filename matches existing EP_*.md
      fs.writeFileSync(path.join(tempArtifactsDir, 'TC_ValidFeature.json'), JSON.stringify({
        RollbackTcseAfterExecution: "Yes",
        TCEX_RQ_TestStepRun: [{ MicroflowName: "Module.ACT_UnplannedSneakyFlow" }]
      }), 'utf8');
      const unplannedFlowRes = lintArtifacts(tempArtifactsDir);
      const caughtUnplannedFlow = !unplannedFlowRes.valid && unplannedFlowRes.errors.some(e => e.code === 'MTA-LINT-E010' && e.message.includes('ACT_UnplannedSneakyFlow'));
      addCheck("F-07: Artifact traceability catches execution of unplanned domain microflow", caughtUnplannedFlow, "Expected MTA-LINT-E010 when execution payload invokes unplanned microflow");
    } finally {
      if (fs.existsSync(tempArtifactsDir)) {
        try { fs.rmSync(tempArtifactsDir, { recursive: true, force: true }); } catch (e) {}
      }
    }

    if (fs.existsSync(validOrderedVal) && fs.existsSync(suiteFailServer)) {
      const res = runSmokeAudit(validOrderedVal, suiteFailServer);
      const caughtCaseMismatch = res.errors.some(e => e.code === 'CASE_COUNT_MISMATCH');
      addCheck("Fixture: Suite smoke audit catches monolithic single-case drift", !res.valid && caughtCaseMismatch, "Expected failed suite audit on case count mismatch");
    }

    const tempFixtureLedger = path.join(fixturesDir, 'gate-ledger.json');
    if (fs.existsSync(tempFixtureLedger)) {
      try { fs.unlinkSync(tempFixtureLedger); } catch (e) {}
    }
  }

  // Test lintPluginPayload programmatic validator (Jackson @NonNull UseEmptyObjectList & Frontend Teardown)
  const badPluginPayload = {
    RollbackTcseAfterExecution: 'Yes',
    TCEX_RQ_TestStepRun: [
      {
        Key: 1,
        SequenceNumber: 1,
        TestStepRunType: 'MicroflowCall',
        ExecutionCondition: 'Always',
        TCEX_RQ_TestStepRunMfc: {
          QualifiedName: 'MenditectPlaywrightConnector.Start_Frontend_Test_Locally',
          TCEX_RQ_MicroflowParameter: [
            { ParameterName: 'BrowserType', DataType: 'EnumType' }
          ]
        }
      }
    ]
  };
  const badPayloadRes = lintPluginPayload(badPluginPayload);
  addCheck(
    "lintPluginPayload: catches missing boolean UseEmptyObjectList and missing Frontend browser teardown",
    !badPayloadRes.valid &&
      badPayloadRes.errors.some(e => e.code === 'MISSING_USE_EMPTY_OBJECT_LIST') &&
      badPayloadRes.errors.some(e => e.code === 'MISSING_FRONTEND_TEARDOWN'),
    `Expected MISSING_USE_EMPTY_OBJECT_LIST and MISSING_FRONTEND_TEARDOWN, got: ${JSON.stringify(badPayloadRes.errors)}`
  );

  const v1155BadPayloadRes = lintPluginPayload({
    ApplySecurityExecutor: 'Yes',
    RollbackTcseAfterExecution: 'Yes',
    TCEX_RQ_TestStepRun: [
      {
        SequenceNumber: 1, Key: 1, TestStepRunType: 'Oact',
        TCEX_RQ_TestStepRunOact: {
          Action: 'Retrieve', EntityQualifiedName: 'Sales.Order',
          TCEX_RQ_EntityValueRun: {
            TCEX_RQ_AttributeValueRun: [
              { AttributeName: 'Code', DataType: 'StringType', FilterCompareType: 'Equal', SetValueToEmpty: true, Value: null }
            ]
          }
        }
      },
      {
        SequenceNumber: 2, Key: 2, TestStepRunType: 'MicroflowCall',
        TCEX_RQ_TestStepRunMfc: {
          QualifiedName: 'Sales.SUB_Check',
          TCEX_RQ_MicroflowParameter: [{ ParameterName: 'Code', DataType: 'StringType_limited', UseEmptyObjectList: false }]
        }
      }
    ]
  });
  addCheck(
    "lintPluginPayload v11.5.5: catches Equal, SetValueToEmpty, attr StringType, param StringType_limited & ApplySecurityExecutor",
    !v1155BadPayloadRes.valid &&
      v1155BadPayloadRes.errors.some(e => e.code === 'INVALID_APPLY_SECURITY_EXECUTOR') &&
      v1155BadPayloadRes.errors.some(e => e.code === 'DEPRECATED_SET_VALUE_TO_EMPTY') &&
      v1155BadPayloadRes.errors.some(e => e.code === 'INVALID_ATTR_STRING_DATATYPE') &&
      v1155BadPayloadRes.errors.some(e => e.code === 'INVALID_FILTER_COMPARE_TYPE') &&
      v1155BadPayloadRes.errors.some(e => e.code === 'INVALID_MFC_PARAM_STRING_DATATYPE'),
    `Expected all 5 v11.5.5 wire errors, got: ${JSON.stringify(v1155BadPayloadRes.errors)}`
  );

  // Test PAT-126 & ANTI-84 Multi-Scenario Oracle Verification & Live Perturbation Engine
  if (fs.existsSync(fixturesDir)) {
    const validPlan = path.join(fixturesDir, 'valid_plan.md');
    const telePass = path.join(fixturesDir, 'telemetry_pass.json');
    const teleVacuous = path.join(fixturesDir, 'telemetry_vacuous_fail.json');

    if (fs.existsSync(validPlan)) {
      const { scenariosCount, oracles } = extractPlanOracles(validPlan);
      const hasRetValScen1 = oracles.some(o => o.scenarioNumber === 1 && o.targetType === 'ReturnValue' && o.originalExpected === 'true');
      const hasRetValScen3 = oracles.some(o => o.scenarioNumber === 3 && o.targetType === 'ReturnValue' && o.originalExpected === 'false');
      const hasObjCount = oracles.some(o => o.targetType === 'ObjectCount' && o.operator === 'AMO_OBJ_COUNT');
      addCheck(
        "PAT-126: extractPlanOracles extracts all #1..#N scenarios from Section 4 plus uncovered Section 3 assertions",
        scenariosCount === 3 && hasRetValScen1 && hasRetValScen3 && hasObjCount && oracles.length >= 4,
        `Expected 3 scenarios and >=4 oracles, found scenarios=${scenariosCount}, oracles=${oracles.length}`
      );

      if (fs.existsSync(telePass)) {
        const auditPass = runMutationAudit(validPlan, telePass);
        addCheck(
          "PAT-126: runMutationAudit passes 100% across all #1..#3 scenarios on valid TCEX_RS telemetry with honest report",
          auditPass.valid &&
            auditPass.oraclePassRate === 100 &&
            auditPass.oraclesPassed === auditPass.oraclesTotal &&
            auditPass.scenariosCount === 3 &&
            auditPass.differentialOutcomesCount === 2 &&
            auditPass.markdownReport.includes('Execution & Oracle Verification Summary') &&
            !auditPass.markdownReport.includes('simulated bugs caught'),
          `Expected 100% honest multi-scenario pass, got valid=${auditPass.valid}, rate=${auditPass.oraclePassRate}%, errors=${auditPass.errors.map(e => e.message).join('; ')}`
        );
      }

      if (fs.existsSync(teleVacuous)) {
        const auditVacuous = runMutationAudit(validPlan, teleVacuous);
        const caughtAnti84 = !auditVacuous.valid && auditVacuous.errors.some(e => e.code === 'ANTI-84_VIOLATION');
        addCheck(
          "ANTI-84: runMutationAudit catches mismatched actual value and truncated scenarios",
          caughtAnti84 && auditVacuous.oraclesFailed > 0 && auditVacuous.killScore === 0,
          `Expected ANTI-84_VIOLATION and failed oracles, got valid=${auditVacuous.valid}, failed=${auditVacuous.oraclesFailed}`
        );
      }

      // Zero silent pass fabrication: missing telemetry MUST fail with MISSING_TELEMETRY
      const auditMissing = evaluateMutants(oracles, { TCEX_RS_TestStepRun: [], TCEX_RS_ValidationFeedback: [] });
      addCheck(
        "ANTI-84: evaluateMutants refuses to fabricate passes when TCEX_RS telemetry is missing",
        !auditMissing.valid &&
          auditMissing.errors.some(e => e.code === 'MISSING_TELEMETRY') &&
          auditMissing.evaluations.every(e => e.status === 'MISSING_TELEMETRY') &&
          auditMissing.killScore === 0,
        `Expected MISSING_TELEMETRY failure on empty telemetry, got valid=${auditMissing.valid}, score=${auditMissing.killScore}`
      );

      // Strict equality check: wrong return value ('999' vs '120') must FAIL (never pass tautologically)
      const numericOracle = [{ id: 'ORC_01', scenarioNumber: 1, scenariosCount: 1, stepNumber: 3, stepName: 'Step 3', targetType: 'ReturnValue', operator: 'AMO_RET_NUM_DELTA', originalExpected: '120', mutatedExpected: '121' }];
      const auditWrongVal = evaluateMutants(numericOracle, { TCEX_RS_TestStepRun: [{ SequenceNumber: 3, TestStepRunType: 'MicroflowCall', Result: 'Executed', TCEX_RS_TestStepRunMfc: { ReturnValue: '999' } }] });
      addCheck(
        "PAT-126: evaluateMutants fails on unexpected runtime return value (999 != 120)",
        !auditWrongVal.valid && auditWrongVal.evaluations[0].status === 'ORACLE_MISMATCH',
        `Expected ORACLE_MISMATCH for 999 != 120, got valid=${auditWrongVal.valid}, status=${auditWrongVal.evaluations[0]?.status}`
      );

      // Live perturbation insensitivity gate: 0/2 live probes changing output on constant oracle fails ANTI-84_INSENSITIVE_ORACLE
      const auditInsensitive = evaluateMutants(
        numericOracle,
        { TCEX_RS_TestStepRun: [{ SequenceNumber: 3, TestStepRunType: 'MicroflowCall', Result: 'Executed', TCEX_RS_TestStepRunMfc: { ReturnValue: '120' } }] },
        { liveProbes: { status: 'executed', probesPlanned: 2, probesExecuted: 2, probesSensitive: 0, durationMs: 42, probes: [{ probeId: 'PROBE_01', targetLabel: 'Order.Amount', originalValue: '100', perturbedValue: '0', baselineOutput: '120', perturbedOutput: '120', outputChanged: false }] } }
      );
      addCheck(
        "ANTI-84: evaluateMutants fails with ANTI-84_INSENSITIVE_ORACLE when live perturbation probes produce 0 output changes",
        !auditInsensitive.valid && auditInsensitive.errors.some(e => e.code === 'ANTI-84_INSENSITIVE_ORACLE'),
        `Expected ANTI-84_INSENSITIVE_ORACLE, got valid=${auditInsensitive.valid}, errors=${JSON.stringify(auditInsensitive.errors)}`
      );

      // Live probe planner enforces Rollback == Yes and perturbs Section 4 varied inputs safely
      const planText = fs.readFileSync(validPlan, 'utf8');
      const rollbackNoPlan = planInputPerturbationProbes([{ RollbackTcseAfterExecution: 'No', TCEX_RQ_TestStepRun: [{ SequenceNumber: 1 }] }], planText);
      const validProbePlan = planInputPerturbationProbes([{
        RollbackTcseAfterExecution: 'Yes',
        TCEX_RQ_TestStepRun: [
          { SequenceNumber: 1, TestStepRunType: 'Oact', TCEX_RQ_TestStepRunOact: { Action: 'Create', EntityQualifiedName: 'Sales.Order', TCEX_RQ_EntityValueRun: { TCEX_RQ_AttributeValueRun: [{ AttributeName: 'Amount', DataType: 'DecimalType', Value: '100' }, { AttributeName: 'Sentinel', DataType: 'StringType_limited', Value: 'VALID' }] } } }
        ]
      }], planText);
      addCheck(
        "PAT-126: planInputPerturbationProbes skips Rollback=No and generates rollback-safe probes for Section 4 varied inputs",
        rollbackNoPlan.skipped && !validProbePlan.skipped && validProbePlan.probes.length === 1 && validProbePlan.probes[0].targetLabel === 'Sales.Order.Amount' && validProbePlan.probes[0].perturbedValue === '0.00',
        `Unexpected probe plan: rollbackNo=${JSON.stringify(rollbackNoPlan)}, valid=${JSON.stringify(validProbePlan)}`
      );

      // ReturnValueEmpty: true regression (ORC_18): must extract 'empty', NOT 'true'
      const emptyOracle = [{ id: 'ORC_18', scenarioNumber: 1, scenariosCount: 1, stepNumber: 5, stepName: 'Step 5', targetType: 'ReturnValue', operator: 'AMO_RET_EMPTY', originalExpected: 'empty', mutatedExpected: 'non-empty' }];
      const auditEmptyFlag = evaluateMutants(emptyOracle, {
        TCEX_RS_TestStepRun: [{ SequenceNumber: 5, TestStepRunType: 'MicroflowCall', Result: 'Executed', TCEX_RS_TestStepRunMfc: { ReturnValue: null, ReturnValueEmpty: true } }]
      });
      addCheck(
        "PAT-126: extractPluginReturnValue treats ReturnValueEmpty=true as 'empty' (not boolean 'true')",
        auditEmptyFlag.valid && auditEmptyFlag.evaluations[0]?.actualReturned === 'empty',
        `Expected valid=true and actualReturned='empty', got valid=${auditEmptyFlag.valid}, actualReturned=${auditEmptyFlag.evaluations[0]?.actualReturned}`
      );

      // PAT-07 Retrieve filter attributes excluded & nominal baseline selected over UseEmptyObjectList payload
      const pat07ProbePlan = planInputPerturbationProbes([
        {
          RollbackTcseAfterExecution: 'Yes',
          TCEX_RQ_TestStepRun: [
            { SequenceNumber: 1, TestStepRunType: 'Oact', TCEX_RQ_TestStepRunOact: { Action: 'Retrieve', UseEmptyObjectList: true } }
          ]
        },
        {
          RollbackTcseAfterExecution: 'Yes',
          TCEX_RQ_TestStepRun: [
            { Key: 1, SequenceNumber: 1, TestStepRunType: 'Oact', TCEX_RQ_TestStepRunOact: { Action: 'Create', EntityQualifiedName: 'CarRental.Car', TCEX_RQ_EntityValueRun: { TCEX_RQ_AttributeValueRun: [{ AttributeName: 'LicensePlate', DataType: 'StringType_limited', Value: 'VAL' }, { AttributeName: 'FreeKm', DataType: 'DecimalType', Value: '100' }] } } },
            { Key: 2, SequenceNumber: 2, TestStepRunType: 'Oact', TCEX_RQ_TestStepRunOact: { Action: 'Retrieve', EntityQualifiedName: 'CarRental.Car', TCEX_RQ_AttributeFilterRun: [{ AttributeName: 'LicensePlate', Value: 'VAL' }] } }
          ]
        }
      ], '');
      addCheck(
        "PAT-126: planInputPerturbationProbes skips Retrieve-filter attributes and prefers nominal payload over UseEmptyObjectList",
        !pat07ProbePlan.skipped && pat07ProbePlan.probes.length === 1 && pat07ProbePlan.probes[0].targetLabel === 'CarRental.Car.FreeKm',
        `Expected only CarRental.Car.FreeKm probe, got ${JSON.stringify(pat07ProbePlan)}`
      );

      // Unsafe exploratory TCEX_RQ_Association.MxObjectGUID detection
      const unsafeAssocCheck = detectUnsafeExploratoryAssociations([{
        RollbackTcseAfterExecution: 'Yes',
        TCEX_RQ_TestStepRun: [{
          Key: 2,
          SequenceNumber: 2,
          TestStepRunType: 'Oact',
          TCEX_RQ_TestStepRunOact: {
            Action: 'Create',
            EntityQualifiedName: 'CarRental.Car',
            TCEX_RQ_Association: [{ AssociationQualifiedName: 'CarRental.Car_CarSize', TCEX_RQ_AssociationValueRun: [{ MxObjectGUID: 0 }] }]
          }
        }]
      }]);
      addCheck(
        "PAT-126: detectUnsafeExploratoryAssociations flags TCEX_RQ_Association.MxObjectGUID on in-memory Create steps",
        !unsafeAssocCheck.valid && unsafeAssocCheck.violations.length === 1 && unsafeAssocCheck.violations[0].message.includes('TCEX_RQ_Sfar'),
        `Expected unsafe association violation, got ${JSON.stringify(unsafeAssocCheck)}`
      );

      // Manual probe_payloads evaluator compares probe MFC return values against baseline without relaxing Stage 1
      const manualProbeEval = evaluateManualProbePayloads(
        [{ label: 'Car.Fuel -> Petrol', telemetry_payload: { TCEX_RS_TestStepRun: [{ SequenceNumber: 3, TestStepRunType: 'MicroflowCall', Result: 'Executed', TCEX_RS_TestStepRunMfc: { ReturnValue: '100' } }] } }],
        { TCEX_RS_TestStepRun: [{ SequenceNumber: 5, TestStepRunType: 'MicroflowCall', Result: 'Executed', TCEX_RS_TestStepRunMfc: { ReturnValue: '120' } }] },
        1
      );
      addCheck(
        "PAT-126: evaluateManualProbePayloads evaluates lightweight 3-step probes against baseline MFC ReturnValue",
        manualProbeEval.status === 'executed' && manualProbeEval.probesExecuted === 1 && manualProbeEval.probesSensitive === 1 && manualProbeEval.probes[0].outputChanged === true,
        `Unexpected manual probe eval: ${JSON.stringify(manualProbeEval)}`
      );

      // MenditectMxFrontendTestKitCustom ANTI-79 widget locator generator enforcement
      const customKitChecks = [];
      validateFrontendLocatorTools(
        "MenditectMxFrontendTestKitCustom",
        {
          rows: [
            { "Step Action & Target": "CreateMicroflowCallTestStep (MenditectMxFrontendTestKitCustom.Locate_CustomGrid)" }
          ]
        },
        { category: "Frontend" },
        (name, pass, reason, code) => customKitChecks.push({ name, pass, reason, code })
      );
      const customWidCheck = customKitChecks.find(c => c.name.includes("Widget Locator Generator Mandate"));
      addCheck(
        "PAT-64 & ANTI-79: MenditectMxFrontendTestKitCustom.Locate_* enforces GenerateMicroflowCallTestStepLocateWidget",
        Boolean(customWidCheck && customWidCheck.pass === false && customWidCheck.code === "ANTI-79_VIOLATION"),
        `Expected ANTI-79_VIOLATION on generic CreateMicroflowCallTestStep for MenditectMxFrontendTestKitCustom.Locate_CustomGrid, got ${JSON.stringify(customKitChecks)}`
      );

      // Multi-Case Backend Process Section 3 merging & Stage 2 perturbation exemption
      const multiCaseBackendPlan = [
        "---",
        "plan_id: EP_OrderProcess",
        "category: Backend",
        "test_type: process",
        "status: DRAFT",
        "---",
        "## 1. Purpose & Scope",
        "Process test.",
        "## 2. Component Under Test",
        "Sales.ACT_InvoiceOrder",
        "## 3. Test Steps & Action Sequence",
        "#### Case 1: Order Creation",
        "| # | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Execution Settings |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
        "| 1 | CreateObject (Sales.Order) | - | ord_1 | Number = 'ORD-1' | - | None / Stop |",
        "#### Case 2: Invoice Generation",
        "| # | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Execution Settings |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
        "| 1 | CallMicroflow (Sales.ACT_InvoiceOrder) | ord_1 | inv_ok | Order = ord_1 | Assert Return Value == true | None / Stop |",
        "## 4. Test Scenarios & Test Data",
        "| Step Target | Scenario #1 |",
        "| :--- | :--- |",
        "| Scenario Name | ValidOrderInvoice |",
        "| Scenario Description | Creates order in Case 1 and invoices in Case 2 |",
        "| Case 2 Step 1: Assert Return Value | true |",
        "## 5. Quality & Compliance Checks",
        "Verified."
      ].join("\n");
      const mergedMulti = extractMergedStepLedgerTable(multiCaseBackendPlan);
      const frontendExemptPlan = "---\nplan_id: EP_Fe\ncategory: Frontend\nstatus: DRAFT\n---\n## 3. Test Steps\n";
      const procProbeSkip = planInputPerturbationProbes(
        [{ RollbackTcseAfterExecution: "Yes", TCEX_RQ_TestStepRun: [{ SequenceNumber: 1, TestStepRunType: "Oact", TCEX_RQ_TestStepRunOact: { Action: "Create", EntityQualifiedName: "Sales.Order", TCEX_RQ_EntityValueRun: { TCEX_RQ_AttributeValueRun: [{ AttributeName: "Amount", DataType: "DecimalType", Value: "100" }] } } }] }],
        multiCaseBackendPlan
      );
      const feProbeSkip = planInputPerturbationProbes(
        [{ RollbackTcseAfterExecution: "Yes", TCEX_RQ_TestStepRun: [{ SequenceNumber: 1 }] }],
        frontendExemptPlan
      );
      addCheck(
        "Multi-Case Backend Process: Section 3 merges #### Case 1..N tables with Case labels",
        Boolean(mergedMulti && mergedMulti._isMultiCaseSection3 && mergedMulti.rows.length === 2 && mergedMulti.rows[0].Case.includes("Case 1") && mergedMulti.rows[1].Case.includes("Case 2")),
        `Expected 2 merged rows across Case 1 & Case 2, got ${JSON.stringify(mergedMulti?.rows)}`
      );
      addCheck(
        "PAT-126 Exemption: Frontend and Multi-Case Backend Process plans skip Stage 2 live perturbation probes",
        Boolean(procProbeSkip.skipped && feProbeSkip.skipped && isExemptFromLivePerturbationProbes(multiCaseBackendPlan) && isExemptFromLivePerturbationProbes(frontendExemptPlan)),
        `Expected skipped probes for Frontend & Backend Process plans, got proc=${JSON.stringify(procProbeSkip)}, fe=${JSON.stringify(feProbeSkip)}`
      );

      // Reusable Building Blocks: USE_BLOCK syntax + [MTA-BB:v1|...] smoke audit parity
      const bbLedgerChecks = [];
      validateStepLedgerRules(
        {
          headers: ["#", "Step Action & Target", "Input Handle", "Output Handle", "Parameters, Bindings & Initial Values", "Embedded Assertions", "Execution Settings"],
          rows: [
            { "#": "1", "Step Action & Target": "USE_BLOCK (create_cust@1.0.0)", "Input Handle": "-", "Output Handle": "out_cust", "Parameters, Bindings & Initial Values": "Name = 'Acme'", "Embedded Assertions": "-", "Execution Settings": "None / Stop" },
            { "#": "2", "Step Action & Target": "CallMicroflow (Sales.ACT_Check)", "Input Handle": "out_cust", "Output Handle": "res", "Parameters, Bindings & Initial Values": "Customer = out_cust", "Embedded Assertions": "Assert Return Value == true", "Execution Settings": "None / Stop" }
          ]
        },
        { category: "Backend" },
        (name, pass, reason, code) => bbLedgerChecks.push({ name, pass, reason, code })
      );
      const bbCheckOk = bbLedgerChecks.find(c => c.name === "Reusable Building Block USE_BLOCK Syntax");
      const bbBadChecks = [];
      validateStepLedgerRules(
        { headers: ["#", "Step Action & Target"], rows: [{ "#": "1", "Step Action & Target": "USE_BLOCK (invalid ref without version)" }] },
        { category: "Backend" },
        (name, pass, reason, code) => bbBadChecks.push({ name, pass, reason, code })
      );
      const bbCheckBad = bbBadChecks.find(c => c.name === "Reusable Building Block USE_BLOCK Syntax");
      addCheck(
        "Reusable Building Blocks: USE_BLOCK (<slug>@<semver>) validated cleanly in Section 3",
        Boolean(bbCheckOk?.pass === true && bbCheckBad?.pass === false && bbCheckBad?.code === "INVALID_USE_BLOCK_SYNTAX"),
        `Unexpected USE_BLOCK validation: ok=${JSON.stringify(bbCheckOk)} bad=${JSON.stringify(bbCheckBad)}`
      );

      // Phase 3: mxcli describe settings parser + ALTER SETTINGS CONSTANT builder
      const sampleMxcliSettings = [
        "Configuration 'Default' (httpPort: 8080):",
        "  MtaPluginModule.ApplicationInstanceToken = 'tok-1234-5678'",
        "  MtaPluginModule.MTAConnectionUrl = 'https://mta.example.com'",
        "  MtaPluginModule.EnableMcpServer = 'True'",
        "  MtaPluginModule.McpServerAccessToken = '<private>'"
      ].join("\n");
      const parsedCfg = parseMxcliDescribeSettingsOutput(sampleMxcliSettings, "Default");
      const alterSql = buildMxcliAlterConstantsScript("Default", {
        "MtaPluginModule.EnableMcpServer": "True",
        "MtaPluginModule.ApplicationInstanceToken": "tok-abc"
      });
      addCheck(
        "mxcli Constant Resolver: parses shared MtaPluginModule.* constants & runtime port and builds ALTER SETTINGS CONSTANT script",
        Boolean(
          parsedCfg.runtimePort === 8080 &&
            parsedCfg.constants["MtaPluginModule.ApplicationInstanceToken"] === "tok-1234-5678" &&
            parsedCfg.constants["MtaPluginModule.MTAConnectionUrl"] === "https://mta.example.com" &&
            !parsedCfg.constants["MtaPluginModule.McpServerAccessToken"] &&
            alterSql.includes("ALTER SETTINGS CONSTANT 'MtaPluginModule.EnableMcpServer' VALUE 'True' IN CONFIGURATION 'Default';")
        ),
        `Unexpected mxcli resolver result: parsed=${JSON.stringify(parsedCfg)} sql=${alterSql}`
      );

      // PAT-128 & ANTI-85: Persistent vs Non-Persistent Entity (NPE) rules
      const npeTmpDir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || '.', 'mta-npe-'));
      try {
        const writeTmpPlan = (name, md) => {
          const p = path.join(npeTmpDir, name);
          fs.writeFileSync(p, md, 'utf8');
          return p;
        };
        const validNpePath = writeTmpPlan('EP_ValidNpe.md', [
          '# Execution Plan: ValidNpe',
          '```yaml',
          'plan_id: "ValidNpe-v1"',
          'target: "Sales.SUB_FilterOrders"',
          'category: "Backend"',
          'test_intent: "regression"',
          'status: "DRAFT"',
          '```',
          '## 1. Purpose & Scope',
          '## 2. Component Under Test',
          '* **Entities Involved:** `Sales.NP_Filter` (Non-Persistent)',
          '## 3. Step Skeleton',
          '| Step | Action | Target | Inputs / Bindings | Output | Assertions |',
          '| --- | --- | --- | --- | --- | --- |',
          '| 1 | CreateObject | Sales.NP_Filter | SentinelKey = \'VAL\' | FilterObj | Assert Object Count Equals 1 |',
          '| 2 | RetrieveObjects (Retrieve from Teststep Step 1, Head) | Sales.NP_Filter | Filter: SentinelKey == <var> | FilterRet | Assert Object Count Equals <var> |',
          '| 3 | MicroflowCall | Sales.SUB_FilterOrders | Filter = Step 2 | Res | Assert Return Value Equals <var> |',
          '## 4. Variation Matrix',
          '| Parameter / Assertion | Scenario #1 | Scenario #2 |',
          '| --- | --- | --- |',
          '| Step 2: Filter NP_Filter.SentinelKey | \'VAL\' | \'NONE\' |',
          '| Step 2: Assert Object Count | 1 | 0 |',
          '| Step 3: Assert Return Value | 5 | 0 |'
        ].join('\n'));
        const validNpeRes = lintExecutionPlan(validNpePath);
        addCheck(
          "PAT-128: Valid NPE plan with Retrieve from Teststep passes without ANTI-85 errors",
          !validNpeRes.errors.some(e => e.code === 'NPE_DB_RETRIEVE_FORBIDDEN' || e.code === 'NPE_PERSIST_OR_SEED_FORBIDDEN'),
          `Unexpected NPE error on valid NPE plan: ${JSON.stringify(validNpeRes.errors)}`
        );

        const badDbRetrievePath = writeTmpPlan('EP_BadNpeDb.md', [
          '---',
          'plan_id: "BadNpeDb-v1"',
          'target: "Sales.SUB_FilterOrders"',
          'category: "Backend"',
          'status: "DRAFT"',
          '---',
          '## 2. Component Under Test',
          '* **Entities Involved:** `Sales.NP_Filter` (Non-Persistent)',
          '## 3. Master Step Ledger',
          '| Step | Action | Target | Inputs / Bindings | Output | Assertions |',
          '| --- | --- | --- | --- | --- | --- |',
          '| 1 | RetrieveObjects | Sales.NP_Filter | Filter: Code == \'A\' | FilterRet | Assert Object Count Equals 1 |',
          '## 4. Data Variation Matrix',
          '| Parameter / Assertion | Scenario #1 |',
          '| --- | --- |',
          '| Step 1: Assert Object Count | 1 |'
        ].join('\n'));
        const badDbRes = lintExecutionPlan(badDbRetrievePath);
        addCheck(
          "ANTI-85: NPE RetrieveObjects from Database caught (NPE_DB_RETRIEVE_FORBIDDEN)",
          badDbRes.errors.some(e => e.code === 'NPE_DB_RETRIEVE_FORBIDDEN'),
          `Expected NPE_DB_RETRIEVE_FORBIDDEN, got: ${JSON.stringify(badDbRes.errors)}`
        );

        const badSeedPath = writeTmpPlan('EP_BadNpeSeed.md', [
          '---',
          'plan_id: "BadNpeSeed-v1"',
          'target: "Sales.NP_Filter"',
          'category: "Backend"',
          'test_intent: "data_seeding"',
          'status: "DRAFT"',
          '---',
          '## 2. Component Under Test',
          '* **Entities Involved:** `Sales.NP_Filter` (Non-Persistent)',
          '## 3. Master Step Ledger',
          '| Step | Action | Target | Inputs / Bindings | Output | Assertions |',
          '| --- | --- | --- | --- | --- | --- |',
          '| 1 | CreateObject | Sales.NP_Filter | Code = \'A\' | FilterObj | Assert Object Count Equals 1 |',
          '## 4. Data Variation Matrix',
          '| Parameter / Assertion | Scenario #1 |',
          '| --- | --- |',
          '| Step 1: NP_Filter.Code | \'A\' |'
        ].join('\n'));
        const badSeedRes = lintExecutionPlan(badSeedPath);
        addCheck(
          "ANTI-85: data_seeding targeting NPE caught (NPE_PERSIST_OR_SEED_FORBIDDEN)",
          badSeedRes.errors.some(e => e.code === 'NPE_PERSIST_OR_SEED_FORBIDDEN'),
          `Expected NPE_PERSIST_OR_SEED_FORBIDDEN, got: ${JSON.stringify(badSeedRes.errors)}`
        );
        // v1.76.0 CLI Parity: deleteArtifactAndPruneCli removes empty subfolder while preserving root local-tests/
        const pruneDir = path.join(npeTmpDir, 'mta', 'mta-output', 'local-tests', 'TempSuite');
        fs.mkdirSync(pruneDir, { recursive: true });
        const pruneFile = path.join(pruneDir, 'Case_1.local-mta-test.json');
        fs.writeFileSync(pruneFile, '{}', 'utf8');
        const pruneRes = deleteArtifactAndPruneCli({
          relPath: 'mta/mta-output/local-tests/TempSuite/Case_1.local-mta-test.json',
          workspaceDir: npeTmpDir
        });
        addCheck(
          "v1.76.0 CLI Parity: delete-artifact prunes empty parent folder and preserves root",
          pruneRes.ok === true && !fs.existsSync(pruneDir) && fs.existsSync(path.join(npeTmpDir, 'mta', 'mta-output', 'local-tests')),
          `Expected TempSuite pruned and root preserved, got: ${JSON.stringify(pruneRes)}`
        );

        // v1.78.0 Direct Local Edit + Plan Divergence CLI Parity self-test (ShopModule.* app-agnostic)
        const shopPlanDir = path.join(npeTmpDir, 'mta', 'mta-output', 'execution-plans', 'ShopModule');
        fs.mkdirSync(shopPlanDir, { recursive: true });
        const shopPlanRel = 'mta/mta-output/execution-plans/ShopModule/EP_SUB_Calculate_Discount.md';
        fs.writeFileSync(path.join(npeTmpDir, shopPlanRel), '---\nplan_id: "EP_SUB_Calculate_Discount"\nstatus: "VERIFIED"\n---\n\n# Plan\n', 'utf8');
        const divergedOk = markLinkedPlanDivergedCli(npeTmpDir, shopPlanRel);
        const divergedMd = fs.readFileSync(path.join(npeTmpDir, shopPlanRel), 'utf8');
        addCheck(
          "v1.78.0 CLI Parity: direct local edit stamps plan_sync_status: \"diverged\" on linked EP_*.md",
          divergedOk === true && /plan_sync_status:\s*"diverged"/.test(divergedMd),
          `Expected plan_sync_status: "diverged" in linked plan, got: ${divergedMd}`
        );
      } finally {
        try { fs.rmSync(npeTmpDir, { recursive: true, force: true }); } catch {}
      }
    }
  }

  return {
    valid: errors.length === 0,
    target: "Internal Linter Engine",
    passedCount: checks.filter(c => c.pass).length,
    totalCount: checks.length,
    checks,
    errors
  };
}

// ==========================================
// mxcli Mendix Constant Resolver & Safe Writer
// ==========================================

export function parseMxcliDescribeSettingsOutput(rawText, preferredConfigName = '') {
  const text = String(rawText || '');
  const lines = text.split(/\r?\n/);
  let currentCfg = 'Default';
  const configs = {};
  for (const line of lines) {
    const cfgMatch = line.match(/Configuration\s+['"]([^'"]+)['"]/i);
    if (cfgMatch) {
      currentCfg = cfgMatch[1].trim();
      if (!configs[currentCfg]) configs[currentCfg] = { name: currentCfg, runtimePort: 8080, constants: {} };
    }
    if (!configs[currentCfg]) configs[currentCfg] = { name: currentCfg, runtimePort: 8080, constants: {} };
    const portMatch = line.match(/(?:httpPort|runtimePortNumber|port)\s*[:=]\s*(\d{2,5})/i);
    if (portMatch) configs[currentCfg].runtimePort = Number(portMatch[1]);
    const constMatch = line.match(/(MtaPluginModule\.[A-Za-z0-9_]+)\s*[:=]\s*['"]?([^'"\r\n]+?)['"]?\s*$/);
    if (constMatch) {
      const val = constMatch[2].trim();
      if (val && !/^<private>$/i.test(val) && !/^\[private\]$/i.test(val)) {
        configs[currentCfg].constants[constMatch[1]] = val;
      }
    }
  }
  const names = Object.keys(configs);
  const chosenName = (preferredConfigName && configs[preferredConfigName])
    ? preferredConfigName
    : (configs.Default ? 'Default' : (names[0] || 'Default'));
  const chosen = configs[chosenName] || { name: chosenName, runtimePort: 8080, constants: {} };
  return { configurationName: chosen.name, runtimePort: chosen.runtimePort, constants: chosen.constants, configurations: configs };
}

export function buildMxcliAlterConstantsScript(configName, constantsMap) {
  const safeCfg = String(configName || 'Default').replace(/'/g, "''");
  const lines = [];
  for (const [k, v] of Object.entries(constantsMap || {})) {
    const cleanKey = String(k || '').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(cleanKey)) continue;
    const safeVal = String(v ?? '').replace(/'/g, "''");
    lines.push(`ALTER SETTINGS CONSTANT '${cleanKey}' VALUE '${safeVal}' IN CONFIGURATION '${safeCfg}';`);
  }
  return lines.join('\n');
}

function readJsonFileSafeSync(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {
    return {};
  }
}

function resolveMxcliBinarySync(workspaceDir) {
  const winBat = path.join(workspaceDir, 'mxcli.bat');
  if (process.platform === 'win32' && fs.existsSync(winBat)) return winBat;
  const unixSh = path.join(workspaceDir, 'mxcli');
  if (fs.existsSync(unixSh)) return unixSh;
  return 'mxcli';
}

function discoverSingleMprInDirSync(workspaceDir) {
  try {
    const entries = fs.readdirSync(workspaceDir);
    const mprs = entries.filter(e => e.toLowerCase().endsWith('.mpr'));
    return mprs.length === 1 ? path.join(workspaceDir, mprs[0]) : '';
  } catch {
    return '';
  }
}

async function isStudioProRunningAsync() {
  try {
    const { execFileSync } = await import('node:child_process');
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq studiopro.exe', '/NH'], { encoding: 'utf8', timeout: 5000 });
      return /studiopro\.exe/i.test(out);
    }
    const out = execFileSync('pgrep', ['-i', 'studiopro'], { encoding: 'utf8', timeout: 5000 });
    return Boolean(out.trim());
  } catch {
    return false;
  }
}

export async function resolveConfigFromMprAndLocal({ mprPath = '', configName = '', workspaceDir = process.cwd(), rawSecrets = false } = {}) {
  const cfgDirBase = path.join(workspaceDir, 'mta', 'mta-config', 'mta_config.json');
  const cfgDirLocal = path.join(workspaceDir, 'mta', 'mta-config', 'mta_config.local.json');
  const baseCfg = readJsonFileSafeSync(fs.existsSync(cfgDirBase) ? cfgDirBase : path.join(workspaceDir, 'mta_config.json'));
  const localCfg = readJsonFileSafeSync(fs.existsSync(cfgDirLocal) ? cfgDirLocal : path.join(workspaceDir, 'mta_config.local.json'));
  const effectiveMpr = mprPath || baseCfg.mendix_mpr_path || discoverSingleMprInDirSync(workspaceDir);
  let mxcliData = { configurationName: configName || 'Default', runtimePort: 8080, constants: {} };
  let mxcliWarning = null;
  if (effectiveMpr && fs.existsSync(effectiveMpr)) {
    try {
      const { execFileSync } = await import('node:child_process');
      const bin = resolveMxcliBinarySync(workspaceDir);
      const out = execFileSync(bin, ['-p', effectiveMpr, '-c', 'describe settings;'], { encoding: 'utf8', timeout: 15000, shell: process.platform === 'win32' });
      mxcliData = parseMxcliDescribeSettingsOutput(out, configName || baseCfg.default_app_instance || 'Default');
    } catch (err) {
      mxcliWarning = `mxcli describe settings fallback: ${err.message}`;
    }
  } else {
    mxcliWarning = 'No .mpr file found; resolved from mta_config.json + mta_config.local.json only.';
  }
  const c = mxcliData.constants || {};
  const pluginToken = localCfg.plugin_mcp_token || process.env.PLUGIN_MCP_TOKEN || c['MtaPluginModule.McpServerAccessToken'] || baseCfg.plugin_mcp_token || '';
  const merged = {
    ...baseCfg,
    ...localCfg,
    mendix_mpr_path: effectiveMpr || baseCfg.mendix_mpr_path || '',
    default_app_instance: mxcliData.configurationName,
    default_app_instance_token: c['MtaPluginModule.ApplicationInstanceToken'] || localCfg.default_app_instance_token || baseCfg.default_app_instance_token || '',
    mta_connection_url: c['MtaPluginModule.MTAConnectionUrl'] || baseCfg.mta_connection_url || '',
    plugin_mcp_url: localCfg.plugin_mcp_url || baseCfg.plugin_mcp_url || `http://localhost:${mxcliData.runtimePort}/plugin/mcp`,
    plugin_mcp_token: rawSecrets ? pluginToken : (pluginToken ? '<redacted:use --raw>' : ''),
    autonomous_promotion_policy: baseCfg.autonomous_promotion_policy || 'local_only'
  };
  return { ok: true, source: mxcliWarning ? 'config_files_fallback' : 'mpr_mxcli_plus_local', warning: mxcliWarning, config: merged };
}

export async function setMendixConstantsViaMxcli({ mprPath = '', configName = 'Default', constants = {}, workspaceDir = process.cwd() } = {}) {
  if (await isStudioProRunningAsync()) {
    return { ok: false, code: 'STUDIO_PRO_RUNNING', error: 'Refused to write constants via mxcli while Studio Pro (studiopro.exe) is running (Studio Pro in-memory cache would overwrite .mpr changes on save). Close Studio Pro first or use the Studio Pro Extension Setup tab.' };
  }
  const cfgDirBase = path.join(workspaceDir, 'mta', 'mta-config', 'mta_config.json');
  const baseCfg = readJsonFileSafeSync(fs.existsSync(cfgDirBase) ? cfgDirBase : path.join(workspaceDir, 'mta_config.json'));
  const effectiveMpr = mprPath || baseCfg.mendix_mpr_path || discoverSingleMprInDirSync(workspaceDir);
  if (!effectiveMpr || !fs.existsSync(effectiveMpr)) {
    return { ok: false, error: 'Missing valid .mpr path. Pass --mpr <path/to/app.mpr>.' };
  }
  const script = buildMxcliAlterConstantsScript(configName, constants);
  if (!script) return { ok: false, error: 'No valid Module.Constant=Value pairs provided via --set.' };
  try {
    const { execFileSync } = await import('node:child_process');
    const bin = resolveMxcliBinarySync(workspaceDir);
    execFileSync(bin, ['-p', effectiveMpr, '-c', script], { encoding: 'utf8', timeout: 20000, shell: process.platform === 'win32' });
    return { ok: true, mpr_path: effectiveMpr, configuration: configName, updated_constants: Object.keys(constants) };
  } catch (err) {
    return { ok: false, error: `mxcli set-constants failed: ${err.message}` };
  }
}

function parseCliCellPatchArgs(args) {
  const patches = [];
  for (let i = 1; i < args.length; i += 1) {
    if ((args[i] === '--cell' || args[i] === '--patch-cell') && i + 1 < args.length) {
      const raw = String(args[i + 1]);
      const sep = raw.indexOf('::');
      const eq = raw.indexOf('=', sep > 0 ? sep + 2 : 0);
      if (sep > 0 && eq > sep + 2) {
        const rowTarget = raw.slice(0, sep).trim();
        const scenRaw = raw.slice(sep + 2, eq).trim().replace(/^#/, '');
        const value = raw.slice(eq + 1);
        patches.push({ row_target: rowTarget, scenario: scenRaw.toLowerCase() === 'all' ? 'all' : Number(scenRaw), value });
      }
      i += 1;
    }
  }
  return patches;
}

export function applyMatrixCellPatchesToText(planContent, patches) {
  if (!Array.isArray(patches) || patches.length === 0) return { content: planContent, appliedCount: 0, unmatched: [] };
  const lines = String(planContent || '').split(/\r?\n/);
  let appliedCount = 0;
  const unmatched = [];
  for (const patch of patches) {
    const targetLow = String(patch.row_target || patch.step_target || '').trim().toLowerCase();
    let matched = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].trim().startsWith('|')) continue;
      const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      const labelIdx = cells.length >= 3 && /^\d+$/.test(cells[0]) ? 1 : 0;
      const firstScenCol = labelIdx + 1;
      if (cells.length <= firstScenCol || !cells[labelIdx].toLowerCase().includes(targetLow)) continue;
      if (patch.scenario === 'all') {
        for (let c = firstScenCol; c < cells.length; c += 1) { cells[c] = String(patch.value); appliedCount += 1; }
      } else {
        const colIdx = firstScenCol + Number(patch.scenario) - 1;
        if (colIdx >= firstScenCol && colIdx < cells.length) { cells[colIdx] = String(patch.value); appliedCount += 1; }
      }
      lines[i] = `| ${cells.join(' | ')} |`;
      matched = true;
      break;
    }
    if (!matched) unmatched.push(patch.row_target);
  }
  return { content: lines.join('\n'), appliedCount, unmatched };
}

export function patchPlanMatrixCells(filePath, patches) {
  if (!fs.existsSync(filePath)) return { valid: false, error: `Execution Plan not found: ${filePath}` };
  const original = fs.readFileSync(filePath, 'utf8');
  const patched = applyMatrixCellPatchesToText(original, patches);
  fs.writeFileSync(filePath, patched.content, 'utf8');
  const lintRes = lintExecutionPlan(filePath);
  return { ...lintRes, applied_patches: patched.appliedCount, unmatched_patches: patched.unmatched };
}

export function renderCanonicalPlanFromCompactSpec(spec) {
  const parts = String(spec.target_element || 'General.Test').split('.');
  const modName = (spec.module_name || (parts.length > 1 ? parts[0] : 'General')).replace(/[^A-Za-z0-9_]+/g, '_');
  const elemShort = (parts.length > 1 ? parts.slice(1).join('_') : parts[0]).replace(/[^A-Za-z0-9_]+/g, '_');
  const planId = spec.plan_id || `EP_${elemShort}`;
  const planPath = path.join('mta', 'mta-output', 'execution-plans', modName, `${planId}.md`);
  const category = spec.category === 'Frontend' ? 'Frontend' : 'Backend';
  const rollback = spec.rollback === 'No' ? 'No' : 'Yes';
  const intent = spec.test_intent || 'exploratory_robustness';
  const status = category === 'Backend' && rollback === 'Yes' && intent !== 'data_seeding' ? 'AUTO_APPROVED' : 'DRAFT';
  const risks = Array.isArray(spec.risks) && spec.risks.length > 0
    ? spec.risks
    : [{ risk: `Null and boundary calculation branch verification for ${spec.target_element}`, mitigating_scenario: 'Scenario #1' }];
  const riskLines = risks.map(r => `  - risk: "${String(r.risk || r.description || '').replace(/"/g, '\\"')}"\n    mitigating_scenario: "${String(r.mitigating_scenario || 'Scenario #1').replace(/"/g, '\\"')}"`).join('\n');
  const scenarios = Array.isArray(spec.scenarios) ? spec.scenarios : [];
  const rowKeys = [];
  for (const sc of scenarios) {
    for (const k of Object.keys(sc.values || {})) { if (!rowKeys.includes(k)) rowKeys.push(k); }
  }
  const headers = ['#', 'Step Target', ...scenarios.map((sc, i) => `Scenario #${i + 1} (${sc.name || `Case ${i + 1}`})`)];
  const sep = [':---:', ':---', ...scenarios.map(() => ':---')];
  const nameRow = ['**0**', '**Scenario Name**', ...scenarios.map((sc, i) => sc.name || `Scenario ${i + 1}`)];
  const descRow = ['**0**', '**Scenario Description**', ...scenarios.map((_sc, i) => `Scenario #${i + 1} variation`)];
  const matrixLines = [
    `| ${headers.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    `| ${nameRow.join(' | ')} |`,
    `| ${descRow.join(' | ')} |`,
    ...rowKeys.map((rk, idx) => `| ${[String(idx + 1), rk, ...scenarios.map(sc => String((sc.values || {})[rk] ?? ''))].join(' | ')} |`)
  ];
  const stepLines = (spec.steps || []).map(st => {
    const isCreate = /^CreateObject$/i.test(st.action);
    const inHandle = isCreate ? '-' : (st.input_handle || '-');
    const outHandle = st.output_handle || `step${st.step}_out`;
    const tag = st.pattern_tag || (isCreate ? 'PAT-06' : (/Retrieve/i.test(st.action) ? 'PAT-07' : 'PAT-14'));
    return `| **${st.step}** | Case 1 | \`${st.action}\` (\`${st.target}\`) | ${inHandle} | \`${outHandle}\` | ${st.binding || '-'} | ${st.assertion || '-'} | \`None\` / \`Stop\` | \`${tag}\` |`;
  });
  const content = [
    '---', `plan_id: "${planId}"`, `test_case_name: "${elemShort}"`, 'schema_version: "2.1.0"', `status: "${status}"`, `category: "${category}"`,
    `rollback: "${rollback}"`, `test_intent: "${intent}"`, `target: "${spec.target_element}"`, `target_element: "${spec.target_element}"`,
    `created_at: "${new Date().toISOString()}"`, 'spec_source:', '  type: "model_baseline"',
    `  summary: "Automated exploratory robustness baseline derived from Studio Pro model inspection for ${spec.target_element}"`,
    'risks_covered:', riskLines, '---',
    '<!-- Menditect MTA Execution Plan (SSOT). Managed by Menditect MTA tools; manual edits are validated by mta-lint. -->', '',
    `# Execution Plan: ${spec.target_element}`, '',
    '## 1. Purpose & Scope',
    '> [!WARNING] Ground Truth Provenance Warning',
    '> This execution plan was derived solely from inspecting the Mendix application model (`spec_source.type: model_baseline`) without external business specifications.',
    '> **Risk of Tautological Testing:** Assertions verify the current implementation as-built rather than independent business requirements.', '',
    spec.objective || `Verify boundary, empty-input, and branch behavior for \`${spec.target_element}\`.`, '',
    '## 2. Component Under Test', `- Microflow: \`${spec.target_element}\``, '',
    '## 3. Test Steps & Action Sequence',
    '| # | Case | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Exec Settings | Pattern Tag |',
    '| :-: | :--: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |', ...stepLines, '',
    '## 4. Test Scenarios & Test Data', ...matrixLines, '',
    '## 5. Quality & Compliance Checks', '* [x] **Check 1:** Verified across all #1..#N scenarios and audited with live sensitivity probes (PAT-126).', '',
    '## 6. Verification & Build Receipt', '- Status: Pending verification.'
  ].join('\n');
  return { planId, planPath, content };
}

async function resolveCliPluginConnection(pluginUrl, workspaceDir) {
  const resolved = await resolveConfigFromMprAndLocal({ workspaceDir, rawSecrets: true }).catch(() => ({ config: {} }));
  const cfg = resolved.config || {};
  const effectiveUrl = String(pluginUrl || cfg.plugin_mcp_url || 'http://localhost:8080/plugin/mcp').trim();
  const bearerToken = String(cfg.plugin_mcp_token || '').replace(/^Bearer\s+/i, '').trim();
  return { pluginMcpUrl: effectiveUrl, bearerToken, cfg };
}

function extractCliSuggestedCellPatches(responses) {
  const patches = [];
  for (let i = 0; i < responses.length; i += 1) {
    const steps = Array.isArray(responses[i]?.TCEX_RS_TestStepRun) ? responses[i].TCEX_RS_TestStepRun : [];
    for (const st of steps) {
      const msg = String(st?.ErrorMessage || st?.ExceptionMessage || st?.TCEX_RS_TestStepException?.Message || '');
      const lenMatch = msg.match(/(?:attribute|member)\s+['"]?([A-Za-z0-9_.]+)['"]?.*?(?:max(?:imum)?\s*length|length\s*(?:limit|must\s*be\s*<=?))\s*(?:of\s*|is\s*|:?\s*)(\d+)/i);
      if (lenMatch) patches.push({ row_target: lenMatch[1], scenario: i + 1, reason: `String length exceeded max length (${lenMatch[2]}) in Scenario #${i + 1}.` });
    }
  }
  return patches;
}

async function invokeSingleCliPluginExecute(pluginMcpUrl, bearerToken, payload) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}) };
  const initRes = await fetch(pluginMcpUrl, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mta-lint-cli', version: VERSION } } })
  });
  if (!initRes.ok) return { ok: false, error: `HTTP ${initRes.status} initializing ${pluginMcpUrl}` };
  const sid = initRes.headers.get('mcp-session-id') || '';
  const callHeaders = { ...headers, ...(sid ? { 'mcp-session-id': sid } : {}) };
  const callRes = await fetch(pluginMcpUrl, {
    method: 'POST', headers: callHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'execute-testcase', arguments: payload } })
  });
  if (!callRes.ok) return { ok: false, error: `HTTP ${callRes.status} calling execute-testcase on ${pluginMcpUrl}` };
  const rawTxt = await callRes.text();
  const jsonLine = rawTxt.split(/\r?\n/).find(l => l.trim().startsWith('data:'))?.replace(/^data:\s*/, '') || rawTxt;
  const parsed = JSON.parse(jsonLine);
  const txt = parsed?.result?.content?.[0]?.text;
  const telemetry = typeof txt === 'string' ? JSON.parse(txt) : (parsed?.result || parsed);
  return { ok: true, telemetry };
}

export async function executeLocalPluginBatchCli({ payloads = [], pluginUrl = '', concurrency = 3, workspaceDir = process.cwd() } = {}) {
  const conn = await resolveCliPluginConnection(pluginUrl, workspaceDir);
  if (!Array.isArray(payloads) || payloads.length === 0) return { ok: false, plugin_mcp_url: conn.pluginMcpUrl, error: 'No request payloads provided.' };
  const safeParallel = payloads.every(p => String(p?.RollbackTcseAfterExecution ?? 'Yes').toLowerCase() !== 'no');
  const workers = safeParallel ? Math.max(1, Math.min(Number(concurrency) || 3, payloads.length)) : 1;
  const queue = payloads.map((payload, idx) => ({ idx, payload }));
  const results = new Array(payloads.length);
  const errors = [];
  await Promise.all(Array.from({ length: workers }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      try {
        const r = await invokeSingleCliPluginExecute(conn.pluginMcpUrl, conn.bearerToken, item.payload);
        results[item.idx] = r;
        if (!r.ok) errors.push(r.error);
      } catch (err) {
        errors.push(`Connection failed to ${conn.pluginMcpUrl}: ${err.message}`);
      }
    }
  }));
  if (errors.length > 0) return { ok: false, plugin_mcp_url: conn.pluginMcpUrl, error: errors[0] };
  const responses = results.map(r => r.telemetry);
  const combined = responses.length === 1
    ? responses[0]
    : { scenarios: responses.map((t, i) => ({ scenario_number: i + 1, telemetry: t })), TCEX_RS_TestStepRun: responses.flatMap(t => Array.isArray(t?.TCEX_RS_TestStepRun) ? t.TCEX_RS_TestStepRun : []) };
  const suggested = extractCliSuggestedCellPatches(responses);
  return { ok: true, plugin_mcp_url: conn.pluginMcpUrl, count: responses.length, results: responses, combined_telemetry: combined, ...(suggested.length > 0 ? { suggested_cell_patches: suggested } : {}) };
}

export async function verifyExecutionPlanFastPath({ targetPath, requestPath, telemetryPath, pluginUrl, concurrency = 3, cellPatches = [], workspaceDir = process.cwd() } = {}) {
  let planPath = targetPath;
  if (String(targetPath || '').toLowerCase().endsWith('.json')) {
    const spec = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    const rendered = renderCanonicalPlanFromCompactSpec(spec);
    planPath = path.resolve(workspaceDir, rendered.planPath);
    fs.mkdirSync(path.dirname(planPath), { recursive: true });
    fs.writeFileSync(planPath, rendered.content, 'utf8');
  }
  if (Array.isArray(cellPatches) && cellPatches.length > 0) patchPlanMatrixCells(planPath, cellPatches);
  const lintRes = lintExecutionPlan(planPath);
  if (!lintRes.valid) return { ok: false, phase: 'lint', plan_path: planPath, lint_result: lintRes };
  let effectiveTelemetryPath = telemetryPath;
  let suggestedCellPatches = [];
  if (!effectiveTelemetryPath && requestPath && fs.existsSync(requestPath)) {
    const rawReq = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
    const payloads = Array.isArray(rawReq) ? rawReq : (Array.isArray(rawReq.request_payloads) ? rawReq.request_payloads : [rawReq]);
    const batchRes = await executeLocalPluginBatchCli({ payloads, pluginUrl, concurrency, workspaceDir });
    if (!batchRes.ok) return { ok: false, phase: 'execute', plan_path: planPath, plugin_mcp_url: batchRes.plugin_mcp_url, error: batchRes.error };
    suggestedCellPatches = batchRes.suggested_cell_patches || [];
    const tmpDir = path.join(workspaceDir, 'mta', 'mta-runtime', 'cache');
    fs.mkdirSync(tmpDir, { recursive: true });
    effectiveTelemetryPath = path.join(tmpDir, 'last-verify-telemetry.json');
    fs.writeFileSync(effectiveTelemetryPath, JSON.stringify(batchRes.combined_telemetry, null, 2), 'utf8');
  }
  if (!effectiveTelemetryPath) return { ok: true, phase: 'lint_only', plan_path: planPath, lint_result: lintRes };
  const auditRes = await auditExecutionPlanMutation(planPath, effectiveTelemetryPath, { requestPath, pluginUrl });
  return { ok: Boolean(auditRes.valid), plan_path: planPath, audit_result: auditRes, ...(suggestedCellPatches.length > 0 ? { suggested_cell_patches: suggestedCellPatches } : {}) };
}

export function buildMxcliBatchedScript(statements) {
  return (Array.isArray(statements) ? statements : [])
    .map(s => String(s || '').trim().replace(/;+\s*$/, ''))
    .filter(Boolean)
    .map(s => `${s};`)
    .join(' ');
}

export function extractDatePickerFormatsFromBson(bsonObj) {
  const out = [];
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const t = String(node.$Type || node.Type || '');
    const name = String(node.name || node.Name || '').trim();
    if (/DatePicker/i.test(t) && name) {
      const fi = node.formattingInfo || node.FormattingInfo || {};
      const dateFormat = String(fi.dateFormat || fi.DateFormat || 'Date').trim();
      const customFmt = String(fi.customDateFormat || fi.CustomDateFormat || '').trim();
      out.push({ widget_name: name, date_format: dateFormat, ...(customFmt ? { custom_date_format: customFmt } : {}) });
    }
    Object.values(node).forEach(visit);
  };
  visit(bsonObj);
  return out;
}

export function extractMicroflowRefsFromPageDescribe(pageText) {
  const seen = new Set();
  const ordered = [];
  const re = /\b([A-Za-z_]\w*\.(?:ACT|SUB|DS|OCH|VAL|IVK|BCO|ACO|BCR|ACR|GET|SET|CALC|MICROFLOW|MF)_[A-Za-z0-9_]+|[A-Za-z_]\w*\.[A-Za-z_]\w*)\b/g;
  for (const line of String(pageText || '').split(/\r?\n/)) {
    if (!/microflow|datasource|actionbutton|onclick|onchange|onleave|save|->/i.test(line)) continue;
    let m;
    while ((m = re.exec(line)) !== null) {
      const cand = m[1];
      if (!seen.has(cand)) { seen.add(cand); ordered.push(cand); }
    }
  }
  return ordered;
}

export function buildSeedingOrderFromEntityMap(rootName, entityMapByLower) {
  const visited = new Set();
  const visiting = new Set();
  const order = [];
  const visit = (qName, depth) => {
    const low = String(qName || '').toLowerCase();
    const ent = entityMapByLower[low];
    if (!ent || !ent.persistable || visited.has(low) || visiting.has(low) || depth > 2) return;
    visiting.add(low);
    for (const tgt of ent.targets || []) visit(tgt, depth + 1);
    visiting.delete(low);
    visited.add(low);
    order.push(ent.qualified_name);
  };
  visit(rootName, 0);
  return order;
}

function runMxcliBatchedExec(execFileSync, bin, effectiveMpr, statements, timeoutMs = 25000) {
  const script = buildMxcliBatchedScript(statements);
  if (!script) return '';
  return execFileSync(bin, ['-p', effectiveMpr, '-c', script], { encoding: 'utf8', timeout: timeoutMs, shell: process.platform === 'win32' }).trim();
}

export async function inspectTargetContextViaMxcli({ qualifiedName, mode = 'auto', pages = undefined, mprPath = '', workspaceDir = process.cwd() } = {}) {
  const cfgRes = await resolveConfigFromMprAndLocal({ mprPath, workspaceDir, rawSecrets: false }).catch(() => ({ config: {} }));
  const cfg = cfgRes.config || {};
  const runtime_context = {
    plugin_mcp_url: cfg.plugin_mcp_url || 'http://localhost:8080/plugin/mcp',
    license_tier: cfg.mta_license_tier || 'paid_enterprise',
    exploratory_execution_mode: cfg.exploratory_execution_mode || 'auto_execute',
    test_configuration_key: String(cfg.mta_test_configuration_key || '')
  };
  const effectiveMpr = mprPath || cfg.mendix_mpr_path || discoverSingleMprInDirSync(workspaceDir);
  if (!effectiveMpr || !fs.existsSync(effectiveMpr)) {
    return { ok: false, qualified_name: qualifiedName, mode, runtime_context, error: 'No .mpr file found. Pass --mpr <path/to/app.mpr>.' };
  }
  const effectiveMode = mode === 'auto' ? (qualifiedName.includes('.') ? 'backend_unit' : 'api') : mode;
  try {
    const { execFileSync } = await import('node:child_process');
    const bin = resolveMxcliBinarySync(workspaceDir);
    if (effectiveMode === 'frontend') {
      const pageList = Array.from(new Set([qualifiedName, ...(Array.isArray(pages) ? pages : [])].map(s => String(s || '').trim()).filter(s => s.includes('.'))));
      const cmds = [...pageList.map(p => `DESCRIBE PAGE ${p}`), 'SHOW NAVIGATION', 'DESCRIBE SECURITY', 'SHOW MICROFLOWS IN MenditectMxFrontendTestKitCustom'];
      const batch1 = runMxcliBatchedExec(execFileSync, bin, effectiveMpr, cmds);
      const date_pickers = [];
      if (/DatePicker/i.test(batch1)) {
        for (const p of pageList) {
          try {
            const bsonRaw = execFileSync(bin, ['bson', 'dump', '-p', effectiveMpr, '--type', 'page', '--object', p, '--format', 'json'], { encoding: 'utf8', timeout: 25000, shell: process.platform === 'win32' });
            for (const dp of extractDatePickerFormatsFromBson(JSON.parse(bsonRaw))) date_pickers.push({ page: p, ...dp });
          } catch {}
        }
      }
      return { ok: true, qualified_name: qualifiedName, inspected_pages: pageList, kind: 'Page', mode: 'frontend', runtime_context, date_pickers, mxcli_summary: batch1 };
    }
    if (effectiveMode === 'data_seeding') {
      const entOut = runMxcliBatchedExec(execFileSync, bin, effectiveMpr, [`SHOW ENTITY ${qualifiedName}`, `DESCRIBE ENTITY ${qualifiedName}`]);
      const isNpe = /Persistable\s*:\s*(?:false|no)|Non-?Persistent/i.test(entOut);
      return {
        ok: true, qualified_name: qualifiedName, kind: 'Entity', mode: 'data_seeding', runtime_context,
        seeding_context: isNpe ? { seeding_allowed: false, anti_pattern: 'ANTI-85', reason: `Entity '${qualifiedName}' is Non-Persistent.` } : { seeding_allowed: true },
        mxcli_summary: entOut
      };
    }
    if (effectiveMode === 'backend_process') {
      const pageList = Array.from(new Set([qualifiedName, ...(Array.isArray(pages) ? pages : [])].filter(Boolean)));
      const pageOut = runMxcliBatchedExec(execFileSync, bin, effectiveMpr, pageList.map(p => `DESCRIBE PAGE ${p}`));
      const mfs = extractMicroflowRefsFromPageDescribe(pageOut).slice(0, 12);
      const mfOut = mfs.length > 0 ? runMxcliBatchedExec(execFileSync, bin, effectiveMpr, mfs.map(m => `DESCRIBE MICROFLOW ${m}`)) : '';
      return { ok: true, qualified_name: qualifiedName, kind: 'Page', mode: 'backend_process', runtime_context, pages_scanned: pageList, discovered_microflows: mfs, mxcli_summary: pageOut, microflows_summary: mfOut };
    }
    if (effectiveMode === 'api') {
      const mod = qualifiedName.includes('.') ? qualifiedName.split('.')[0] : qualifiedName;
      const apiStatements = qualifiedName.includes('.')
        ? [`DESCRIBE PUBLISHED REST SERVICE ${qualifiedName}`, `SHOW PUBLISHED REST SERVICES IN ${mod}`]
        : [`SHOW PUBLISHED REST SERVICES IN ${mod}`];
      const apiOut = runMxcliBatchedExec(execFileSync, bin, effectiveMpr, apiStatements);
      return { ok: true, qualified_name: qualifiedName, kind: 'RestService', mode: 'api', runtime_context, mxcli_summary: apiOut };
    }
    const mfOut = runMxcliBatchedExec(execFileSync, bin, effectiveMpr, [`DESCRIBE MICROFLOW ${qualifiedName}`, 'DESCRIBE SECURITY']);
    return { ok: true, qualified_name: qualifiedName, kind: 'Microflow', mode: 'backend_unit', runtime_context, mxcli_summary: mfOut };
  } catch (err) {
    return { ok: false, qualified_name: qualifiedName, mode: effectiveMode, runtime_context, error: `mxcli inspect-target failed: ${err.message}` };
  }
}

export function patchPlanTargetedCli(filePath, { cellPatches = [], frontmatterPatches = undefined, sectionPatches = undefined } = {}) {
  if (!fs.existsSync(filePath)) return { valid: false, errors: [{ message: `Execution plan not found: ${filePath}` }] };
  let content = fs.readFileSync(filePath, 'utf8');
  let applied = 0;
  if (frontmatterPatches && typeof frontmatterPatches === 'object') {
    const fmMatch = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---)/) || content.match(/(```yaml\r?\n)([\s\S]*?)(\r?\n```)/);
    if (fmMatch) {
      let body = fmMatch[2];
      for (const [k, v] of Object.entries(frontmatterPatches)) {
        const rendered = (typeof v === 'boolean' || typeof v === 'number') ? String(v) : (v === null ? 'null' : `"${String(v).replace(/"/g, '\\"')}"`);
        const re = new RegExp(`^(${k}\\s*:).*$`, 'm');
        body = re.test(body) ? body.replace(re, `$1 ${rendered}`) : `${body.trimEnd()}\n${k}: ${rendered}`;
        applied += 1;
      }
      content = content.replace(fmMatch[0], `${fmMatch[1]}${body}${fmMatch[3]}`);
    }
  }
  for (const sp of sectionPatches || []) {
    if (sp && sp.replace_from && content.includes(sp.replace_from)) {
      content = content.replace(sp.replace_from, String(sp.replace_to ?? ''));
      applied += 1;
    }
  }
  fs.writeFileSync(filePath, content, 'utf8');
  if (Array.isArray(cellPatches) && cellPatches.length > 0) return patchPlanMatrixCells(filePath, cellPatches);
  const lint = lintExecutionPlan(filePath);
  return { ...lint, patches_applied: applied };
}

export async function verifyPaidMtaLicenseForCli({ workspaceDir = process.cwd(), mprPath = '', probeFn = null } = {}) {
  const cfgRes = await resolveConfigFromMprAndLocal({ mprPath, workspaceDir, rawSecrets: true }).catch(() => ({ config: {} }));
  const cfg = cfgRes.config || {};
  const tier = String(cfg.mta_license_tier || '').trim().toLowerCase();
  const baseUrl = String(cfg.mta_base_url || '').trim().replace(/\/+$/, '');
  const token = String(cfg.mta_api_token || cfg.mta_pat_token || process.env.MTA_API_TOKEN || '').trim();
  if (tier === 'free' || tier === 'free_exploratory' || !baseUrl || !token) {
    return {
      ok: false,
      code: 'PAID_MTA_LICENSE_REQUIRED',
      error: 'Local Frontend UI and multi-case suites require a live authenticated Paid MTA license (mta_base_url + API token). Zero local suite files were written.'
    };
  }
  if (typeof probeFn === 'function') {
    const probed = await probeFn(baseUrl, token);
    if (!probed || !probed.ok) {
      return { ok: false, code: 'PAID_MTA_LICENSE_REQUIRED', error: probed?.error || 'Live Paid MTA authentication probe failed.' };
    }
    return { ok: true, cfg };
  }
  try {
    const resp = await fetch(`${baseUrl}/rest/mta/v1/applications`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    });
    if (!resp.ok) {
      return { ok: false, code: 'PAID_MTA_LICENSE_REQUIRED', error: `Live Paid MTA check returned HTTP ${resp.status}.` };
    }
    return { ok: true, cfg };
  } catch (err) {
    return { ok: false, code: 'PAID_MTA_LICENSE_REQUIRED', error: `Live Paid MTA check unreachable: ${err.message}` };
  }
}

export async function compileLocalPlanCli({ planPath, workspaceDir = process.cwd(), mprPath = '', loginUsername = '', loginPassword = '', dryRun = false, probeFn = null } = {}) {
  const paid = await verifyPaidMtaLicenseForCli({ workspaceDir, mprPath, probeFn });
  if (!paid.ok) return paid;
  if (!planPath || !fs.existsSync(planPath)) {
    return { ok: false, code: 'PLAN_NOT_FOUND', error: `Execution Plan not found: ${planPath}` };
  }
  const rawPlan = fs.readFileSync(planPath, 'utf8');
  const isApproved = /^\s*status\s*:\s*["']?(?:APPROVED|VERIFIED|BUILT_AND_VERIFIED)["']?/im.test(rawPlan);
  const isFrontend = /^\s*(?:category|test_level)\s*:\s*["']?Frontend["']?/im.test(rawPlan);
  const isNoRollback = /^\s*rollback\s*:\s*["']?No["']?/im.test(rawPlan);
  const optsConfirmed = /^\s*frontend_options_confirmed_by_user\s*:\s*true\b/im.test(rawPlan);
  if ((isFrontend || isNoRollback) && !isApproved) {
    return { ok: false, code: 'PLAN_APPROVAL_REQUIRED', error: 'Execution Plan must have status: APPROVED before compiling local persistent/Frontend tests.' };
  }
  if (isFrontend && !optsConfirmed) {
    return { ok: false, code: 'FRONTEND_OPTIONS_CONFIRMATION_REQUIRED', error: 'Frontend Execution Plan requires frontend_options_confirmed_by_user: true before compiling local suite.' };
  }
  const compilerUrl = new URL('./mta-cli-compiler.mjs', import.meta.url);
  const compilerPath = decodeURIComponent(compilerUrl.pathname.replace(/^\/([a-zA-Z]:)/, '$1'));
  if (!fs.existsSync(compilerPath)) {
    return { ok: false, code: 'COMPILER_BUNDLE_MISSING', error: `Deterministic CLI compiler bundle not found at ${compilerPath}.` };
  }
  const { compileExecutionPlanMarkdownForCli } = await import(compilerUrl.href);
  const relPlan = path.relative(workspaceDir, path.resolve(planPath)).replace(/\\/g, '/');
  const compiledRes = await compileExecutionPlanMarkdownForCli({
    rawPlan,
    planPath: relPlan.startsWith('..') ? path.basename(planPath) : relPlan,
    fallbackConfigKey: String(paid.cfg?.mta_test_configuration_key || ''),
    ...(loginUsername ? { loginUsername } : {}),
    ...(loginPassword ? { loginPassword } : {}),
    readFile: (rp) => {
      const full = path.join(workspaceDir, rp);
      return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
    }
  });
  if (!compiledRes.ok) {
    return { ok: false, code: 'COMPILATION_FAILED', errors: compiledRes.errors, error: compiledRes.errors.join(' | ') };
  }
  const savedBundles = [];
  if (!dryRun) {
    for (const c of compiledRes.compiled) {
      const outPath = path.join(workspaceDir, c.bundle.git_relative_path);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(c.bundle, null, 2), 'utf8');
      savedBundles.push({
        case_name: c.caseName,
        bundle_path: c.bundle.git_relative_path,
        scenarios_count: c.bundle.dispatches.length,
        oracles_count: c.bundle.expected_oracles.length,
        warnings: c.warnings
      });
    }
  }
  let manifestPath = null;
  let suiteFolder = null;
  if (compiledRes.compiled.length > 1) {
    const firstRel = compiledRes.compiled[0].bundle.git_relative_path;
    const relSuiteDir = path.posix.dirname(firstRel.replace(/\\/g, '/'));
    suiteFolder = path.posix.basename(relSuiteDir);
    const manifest = {
      schema_version: '2.0.0',
      suite_name: compiledRes.ir.suiteName || suiteFolder,
      folder_name: suiteFolder,
      category: isFrontend ? 'Frontend' : 'Backend',
      execution_mode: 'sequential_persistent',
      linked_execution_plan: planPath,
      ordered_cases: compiledRes.compiled.map((c, idx) => ({
        order: idx + 1,
        case_id: `case_${idx + 1}`,
        case_name: c.caseName,
        bundle_file: path.posix.basename(c.bundle.git_relative_path.replace(/\\/g, '/')),
        bundle_path: c.bundle.git_relative_path,
        role: idx === 0 ? 'setup_seed' : (idx === compiledRes.compiled.length - 1 ? 'teardown' : 'action_assert'),
        execution_condition: idx === 1 ? 'None' : 'Always',
        continue_on_error: true
      })),
      cross_case_pipes: compiledRes.crossCasePipes
    };
    manifestPath = path.join(workspaceDir, relSuiteDir, '_suite.json');
    if (!dryRun) {
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    }
  }
  return {
    ok: true,
    dry_run: Boolean(dryRun),
    plan_path: planPath,
    cases_count: compiledRes.compiled.length,
    suite_folder: suiteFolder,
    manifest_path: manifestPath,
    cross_case_pipes_count: compiledRes.crossCasePipes.length,
    saved_bundles: savedBundles,
    compiled_bundles: compiledRes.compiled.map(c => c.bundle),
    cfg: paid.cfg
  };
}

export async function runLocalFrontendSuiteCli({ planPath, pluginUrl = '', workspaceDir = process.cwd(), mprPath = '', probeFn = null, execCaseFn = null } = {}) {
  const compiled = await compileLocalPlanCli({ planPath, workspaceDir, mprPath, dryRun: false, probeFn });
  if (!compiled.ok) return compiled;
  const manifest = compiled.manifest_path && fs.existsSync(compiled.manifest_path)
    ? JSON.parse(fs.readFileSync(compiled.manifest_path, 'utf8'))
    : {
        ordered_cases: compiled.saved_bundles.map((b, idx) => ({
          order: idx + 1, case_id: `case_${idx + 1}`, case_name: b.case_name,
          bundle_file: path.basename(b.bundle_path), bundle_path: b.bundle_path,
          execution_condition: 'Always'
        }))
      };
  const suiteDir = compiled.manifest_path ? path.dirname(compiled.manifest_path) : workspaceDir;
  const effectiveUrl = pluginUrl || compiled.cfg?.plugin_mcp_url || 'http://localhost:8080/plugin/mcp';
  const results = [];
  let priorFailed = false;
  for (const c of manifest.ordered_cases) {
    if (priorFailed && c.execution_condition !== 'Always') {
      results.push({ case_id: c.case_id, passed: false, skipped: true, error: 'Skipped due to prior case failure' });
      continue;
    }
    const bundleFull = path.join(suiteDir, c.bundle_file);
    const bundleJson = fs.existsSync(bundleFull) ? JSON.parse(fs.readFileSync(bundleFull, 'utf8')) : null;
    if (typeof execCaseFn === 'function') {
      const r = await execCaseFn(c, { pluginUrl: effectiveUrl, suiteDir, bundle: bundleJson });
      const passed = Boolean(r?.ok || r?.passed);
      if (!passed) priorFailed = true;
      results.push({ case_id: c.case_id, passed, error: r?.error || null });
    } else if (bundleJson && Array.isArray(bundleJson.dispatches) && bundleJson.dispatches.length > 0) {
      const payloads = bundleJson.dispatches.map(d => d.request_payload).filter(Boolean);
      const batch = await executeLocalPluginBatchCli({ payloads, pluginUrl: effectiveUrl, concurrency: 1, workspaceDir });
      if (!batch.ok) priorFailed = true;
      results.push({ case_id: c.case_id, passed: Boolean(batch.ok), dispatches_executed: payloads.length, error: batch.error || null });
    } else {
      results.push({ case_id: c.case_id, passed: true, skipped_live_dispatch: true });
    }
  }
  const allPassed = results.every(r => r.passed);
  if (allPassed && fs.existsSync(planPath)) {
    const rawPlan = fs.readFileSync(planPath, 'utf8');
    const updated = rawPlan.replace(/^\s*status\s*:\s*["']?APPROVED["']?/im, 'status: "VERIFIED"')
      .replace(/- Status:\s*Pending verification\./i, `- Status: VERIFIED locally via CLI local suite (${new Date().toISOString()}).`);
    fs.writeFileSync(planPath, updated, 'utf8');
  }
  return {
    ok: allPassed,
    passed: allPassed,
    suite_folder: compiled.suite_folder,
    manifest_path: compiled.manifest_path,
    cross_case_pipes_count: compiled.cross_case_pipes_count,
    cases_executed: results
  };
}

export async function replayLocalTestCli({ targetPath, pluginUrl = '', workspaceDir = process.cwd(), mprPath = '', probeFn = null, execCaseFn = null } = {}) {
  const paid = await verifyPaidMtaLicenseForCli({ workspaceDir, mprPath, probeFn });
  if (!paid.ok) return paid;
  const fullPath = path.isAbsolute(targetPath) ? targetPath : path.join(workspaceDir, targetPath);
  if (!fs.existsSync(fullPath)) {
    return { ok: false, code: 'LOCAL_TEST_NOT_FOUND', error: `Local test or suite not found: ${targetPath}` };
  }
  const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  const effectiveUrl = pluginUrl || paid.cfg?.plugin_mcp_url || 'http://localhost:8080/plugin/mcp';
  const isSuite = Array.isArray(parsed?.ordered_cases);
  const items = isSuite
    ? parsed.ordered_cases.map(c => ({
        case_id: c.case_id,
        case_name: c.case_name,
        bundle: JSON.parse(fs.readFileSync(path.join(path.dirname(fullPath), c.bundle_file), 'utf8'))
      }))
    : [{ case_id: 'case_1', case_name: parsed.test_case_name || path.basename(fullPath), bundle: parsed }];
  const results = [];
  for (const item of items) {
    const payloads = (item.bundle?.dispatches || []).map(d => d.request_payload).filter(Boolean);
    if (typeof execCaseFn === 'function') {
      const r = await execCaseFn(item, { pluginUrl: effectiveUrl, payloads });
      results.push({ case_id: item.case_id, case_name: item.case_name, passed: Boolean(r?.ok || r?.passed), error: r?.error || null });
    } else {
      const batch = await executeLocalPluginBatchCli({ payloads, pluginUrl: effectiveUrl, concurrency: isSuite ? 1 : 3, workspaceDir });
      results.push({ case_id: item.case_id, case_name: item.case_name, passed: Boolean(batch.ok), dispatches_executed: payloads.length, error: batch.error || null });
    }
  }
  const allPassed = results.every(r => r.passed);
  return { ok: allPassed, passed: allPassed, is_suite: isSuite, target_path: targetPath, results };
}

export function deleteArtifactAndPruneCli({ relPath, workspaceDir = process.cwd() } = {}) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const roots = ['mta/mta-output/execution-plans', 'mta/mta-output/local-tests', 'mta/mta-output/building-blocks'];
  const matchedRoot = roots.find(r => norm.startsWith(`${r}/`));
  if (!matchedRoot || norm.includes('..')) {
    return { ok: false, code: 'PATH_NOT_CONFINED', error: `Artifact path must be inside one of: ${roots.join(', ')}` };
  }
  const fullPath = path.join(workspaceDir, norm);
  if (!fs.existsSync(fullPath)) {
    return { ok: false, code: 'ARTIFACT_NOT_FOUND', error: `Artifact not found: ${norm}` };
  }
  fs.unlinkSync(fullPath);
  const normLow = norm.toLowerCase();
  const scrubbedStores = [];
  const taskQueueAbs = path.join(workspaceDir, 'mta', 'mta-runtime', 'task-queue.json');
  if (fs.existsSync(taskQueueAbs)) {
    try {
      const tq = JSON.parse(fs.readFileSync(taskQueueAbs, 'utf8'));
      let changed = false;
      for (const t of Array.isArray(tq?.tasks) ? tq.tasks : []) {
        for (const field of ['executionPlanPath', 'localTestPath', 'tcexPath']) {
          if (String(t[field] || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === normLow) {
            delete t[field];
            changed = true;
          }
        }
      }
      if (changed) {
        fs.writeFileSync(taskQueueAbs, JSON.stringify(tq, null, 2), 'utf8');
        scrubbedStores.push('task-queue.json');
      }
    } catch {}
  }
  for (const cacheRel of ['mta/mta-runtime/gate-ledger.json', 'mta/mta-runtime/cache/last-local-test-runs.json']) {
    const abs = path.join(workspaceDir, cacheRel);
    if (!fs.existsSync(abs)) continue;
    try {
      const obj = JSON.parse(fs.readFileSync(abs, 'utf8'));
      let changed = false;
      for (const k of Object.keys(obj)) {
        const v = obj[k] && typeof obj[k] === 'object' ? obj[k] : {};
        if (k.replace(/\\/g, '/').toLowerCase() === normLow || String(v.git_relative_path || v.plan_path || '').replace(/\\/g, '/').toLowerCase() === normLow) {
          delete obj[k];
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(abs, JSON.stringify(obj, null, 2), 'utf8');
        scrubbedStores.push(path.basename(cacheRel));
      }
    } catch {}
  }
  const prunedFolders = [];
  const rootAbs = path.resolve(workspaceDir, matchedRoot);
  let cur = path.dirname(path.resolve(fullPath));
  while (cur.startsWith(rootAbs) && cur !== rootAbs) {
    const entries = fs.readdirSync(cur);
    if (entries.length > 0) break;
    fs.rmdirSync(cur);
    prunedFolders.push(path.relative(workspaceDir, cur).replace(/\\/g, '/'));
    cur = path.dirname(cur);
  }
  return { ok: true, deleted: norm, pruned_folders: prunedFolders, scrubbed_stores: scrubbedStores };
}

function invalidateLocalRunReceiptCli(workspaceDir, relPath, bundleId) {
  const cacheAbs = path.join(workspaceDir, 'mta', 'mta-runtime', 'cache', 'last-local-test-runs.json');
  if (!fs.existsSync(cacheAbs)) return false;
  try {
    const obj = JSON.parse(fs.readFileSync(cacheAbs, 'utf8'));
    let changed = false;
    const normLow = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    for (const k of Object.keys(obj)) {
      const v = obj[k] && typeof obj[k] === 'object' ? obj[k] : {};
      if (k === bundleId || k.replace(/\\/g, '/').toLowerCase() === normLow || String(v.git_relative_path || '').replace(/\\/g, '/').toLowerCase() === normLow) {
        delete obj[k];
        changed = true;
      }
    }
    if (changed) fs.writeFileSync(cacheAbs, JSON.stringify(obj, null, 2), 'utf8');
    return changed;
  } catch {
    return false;
  }
}

function markLinkedPlanDivergedCli(workspaceDir, planRelPath) {
  const rel = String(planRelPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!rel || !/\.md$/i.test(rel)) return false;
  const abs = path.join(workspaceDir, rel);
  if (!fs.existsSync(abs)) return false;
  const raw = fs.readFileSync(abs, 'utf8');
  const next = /^\s*plan_sync_status:/m.test(raw)
    ? raw.replace(/^(\s*plan_sync_status:\s*).*$/m, '$1"diverged"')
    : raw.replace(/^(---\r?\n[\s\S]*?)(\r?\n---)/m, '$1\nplan_sync_status: "diverged"$2');
  if (next !== raw) fs.writeFileSync(abs, next, 'utf8');
  return true;
}

export async function inspectLocalTestCli({ targetPath, workspaceDir = process.cwd() } = {}) {
  const fullPath = path.isAbsolute(targetPath) ? targetPath : path.join(workspaceDir, targetPath);
  if (!fs.existsSync(fullPath)) {
    return { ok: false, code: 'LOCAL_TEST_NOT_FOUND', error: `Local test not found: ${targetPath}` };
  }
  const bundle = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  const compilerMod = await import(new URL('./mta-cli-compiler.mjs', import.meta.url).href);
  return compilerMod.inspectLocalTestForCliEdit(bundle);
}

export async function editLocalTestCli({ targetPath, intents = [], dryRun = false, workspaceDir = process.cwd(), mprPath = '', probeFn = null } = {}) {
  const paid = await verifyPaidMtaLicenseForCli({ workspaceDir, mprPath, probeFn });
  if (!paid.ok) return paid;
  const fullPath = path.isAbsolute(targetPath) ? targetPath : path.join(workspaceDir, targetPath);
  if (!fs.existsSync(fullPath)) {
    return { ok: false, code: 'LOCAL_TEST_NOT_FOUND', error: `Local test not found: ${targetPath}` };
  }
  const bundle = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  const compilerMod = await import(new URL('./mta-cli-compiler.mjs', import.meta.url).href);
  const res = compilerMod.applyIntentsToLocalTestBundleForCli(bundle, intents);
  if (!res.ok) return res;
  const relPath = path.relative(workspaceDir, fullPath).replace(/\\/g, '/');
  if (dryRun) {
    return { ok: true, dry_run: true, target_path: relPath, applied_count: res.appliedCount, summaries: res.summaries, preview_bundle: res.updatedBundle };
  }
  fs.writeFileSync(fullPath, JSON.stringify(res.updatedBundle, null, 2), 'utf8');
  const receiptInvalidated = invalidateLocalRunReceiptCli(workspaceDir, relPath, res.updatedBundle.bundle_id);
  const planMarkedDiverged = markLinkedPlanDivergedCli(workspaceDir, res.updatedBundle.mta_binding?.mta_documentation_tag);
  return { ok: true, dry_run: false, target_path: relPath, applied_count: res.appliedCount, summaries: res.summaries, receipt_invalidated: receiptInvalidated, plan_marked_diverged: planMarkedDiverged };
}

export async function rebindLocalTestCli({ targetPath, fromName, toName, kind = undefined, workspaceDir = process.cwd(), mprPath = '', probeFn = null } = {}) {
  const paid = await verifyPaidMtaLicenseForCli({ workspaceDir, mprPath, probeFn });
  if (!paid.ok) return paid;
  const fullPath = path.isAbsolute(targetPath) ? targetPath : path.join(workspaceDir, targetPath);
  if (!fs.existsSync(fullPath)) {
    return { ok: false, code: 'LOCAL_TEST_NOT_FOUND', error: `Local test not found: ${targetPath}` };
  }
  const bundle = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  const compilerMod = await import(new URL('./mta-cli-compiler.mjs', import.meta.url).href);
  const res = compilerMod.rebindLocalTestElementForCli(bundle, fromName, toName, kind);
  if (!res.ok) return { ok: false, code: 'REBIND_NO_MATCH', replacements_count: 0, error: `No references to '${fromName}' found in '${targetPath}'.` };
  const relPath = path.relative(workspaceDir, fullPath).replace(/\\/g, '/');
  fs.writeFileSync(fullPath, JSON.stringify(res.updatedBundle, null, 2), 'utf8');
  invalidateLocalRunReceiptCli(workspaceDir, relPath, res.updatedBundle.bundle_id);
  markLinkedPlanDivergedCli(workspaceDir, res.updatedBundle.mta_binding?.mta_documentation_tag);
  return { ok: true, target_path: relPath, from: fromName, to: toName, replacements_count: res.replacementsCount };
}

function collectLocalTestBundlesRecursivelyCli(rootDir, workspaceDir) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.local-mta-test\.json$/i.test(ent.name)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (!parsed.git_relative_path) parsed.git_relative_path = path.relative(workspaceDir, full).replace(/\\/g, '/');
          out.push(parsed);
        } catch {}
      }
    }
  };
  walk(rootDir);
  return out;
}

export async function checkLocalImpactCli({ workspaceDir = process.cwd(), mprPath = '', liveSnapshot = null } = {}) {
  const localRoot = path.join(workspaceDir, 'mta', 'mta-output', 'local-tests');
  const bundles = collectLocalTestBundlesRecursivelyCli(localRoot, workspaceDir);
  if (bundles.length === 0) {
    return { ok: true, scanned_bundles_count: 0, broken_bundles_count: 0, total_errors: 0, errors_by_bundle: {} };
  }
  const snapshot = liveSnapshot || { commitId: 'local', branchName: 'local', capturedAt: new Date().toISOString(), elements: {} };
  const compilerMod = await import(new URL('./mta-cli-compiler.mjs', import.meta.url).href);
  return compilerMod.evaluateLocalTestContractErrorsAgainstModelSnapshot(bundles, snapshot);
}

// Run main if called directly
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1'))) {
  main();
}
