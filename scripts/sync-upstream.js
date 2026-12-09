const https = require('https');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync } = require('child_process');
const os = require('os');
const crypto = require('crypto');

const rootDir = path.join(__dirname, '..');
const defaultBinDir = path.join(rootDir, 'bin');

let scriptVersion = '';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  if (pkg.version) scriptVersion = ` (v${pkg.version})`;
} catch (e) {}

function loadConfig(specificPath = null) {
  const { normalizeConfigAliases, discoverWorkspaceConfigCandidates } = require('./setup');
  
  if (specificPath) {
    let resolved = path.resolve(specificPath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      const subCfg = path.join(resolved, 'mta', 'mta-config', 'mta_config.json');
      if (fs.existsSync(subCfg)) {
        resolved = subCfg;
      } else if (fs.existsSync(path.join(resolved, 'mta_config.json'))) {
        resolved = path.join(resolved, 'mta_config.json');
      }
    }
    if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
      try {
        const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
        const config = normalizeConfigAliases ? normalizeConfigAliases(raw) : raw;
        if (!config.config_file_path) config.config_file_path = resolved;
        return config;
      } catch (e) {}
    }
  }

  const possiblePaths = discoverWorkspaceConfigCandidates
    ? discoverWorkspaceConfigCandidates()
    : [
        process.env.MTA_CONFIG_PATH,
        path.join(process.cwd(), 'mta_config.json'),
        path.join(rootDir, '..', 'mta_config.json'),
        path.join(rootDir, 'mta_config.json')
      ].filter(Boolean);

  let config = {};
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        config = normalizeConfigAliases ? normalizeConfigAliases(raw) : raw;
        if (!config.config_file_path) config.config_file_path = p;
        break;
      } catch (e) {}
    }
  }

  const wsSubCfg = config.workspace_dir ? path.join(config.workspace_dir, 'mta', 'mta-config', 'mta_config.json') : '';
  const wsRootCfg = config.workspace_dir ? path.join(config.workspace_dir, 'mta_config.json') : '';
  const wsFound = (wsSubCfg && fs.existsSync(wsSubCfg)) ? wsSubCfg : ((wsRootCfg && fs.existsSync(wsRootCfg)) ? wsRootCfg : '');
  if (wsFound) {
    const wsPath = wsFound;
    if (path.resolve(wsPath) !== path.resolve(rootDir, 'mta_config.json')) {
      try {
        const wsRaw = JSON.parse(fs.readFileSync(wsPath, 'utf8'));
        const { normalizeConfigAliases } = require('./setup');
        const normalizedWs = normalizeConfigAliases ? normalizeConfigAliases(wsRaw) : wsRaw;
        config = { ...config, ...normalizedWs };
        config.config_file_path = wsPath;
      } catch (e) {}
    }
  }

  return config;
}

function resolveWorkspaceConfigs(options = {}) {
  const { normalizeConfigAliases, discoverWorkspaceConfigCandidates, findMpr } = require('./setup');
  const targetPaths = options.targetPaths || [];
  const isAll = Boolean(options.isAll);

  const configs = [];
  const seenProjects = new Set();

  function addCandidate(candidatePath) {
    if (!candidatePath) return;
    let resolved = path.resolve(candidatePath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      const subCfg = path.join(resolved, 'mta', 'mta-config', 'mta_config.json');
      if (fs.existsSync(subCfg)) {
        resolved = subCfg;
      } else if (fs.existsSync(path.join(resolved, 'mta_config.json'))) {
        resolved = path.join(resolved, 'mta_config.json');
      } else {
        // Maybe the directory itself is a Mendix project directory
        const maybeMpr = findMpr(resolved);
        if (maybeMpr) {
          const cfg = {
            mendix_project_dir: resolved,
            mendix_mpr_path: maybeMpr,
            app_name: path.basename(resolved),
            config_file_path: null
          };
          const projKey = path.resolve(resolved).toLowerCase();
          if (!seenProjects.has(projKey)) {
            seenProjects.add(projKey);
            configs.push(cfg);
          }
          return;
        }
      }
    }

    if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
      try {
        const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
        const cfg = normalizeConfigAliases ? normalizeConfigAliases(raw) : raw;
        if (!cfg.config_file_path) cfg.config_file_path = resolved;
        const projectDir = cfg.mendix_project_dir ? path.resolve(cfg.mendix_project_dir).toLowerCase() : null;
        if (projectDir) {
          if (!seenProjects.has(projectDir)) {
            seenProjects.add(projectDir);
            configs.push(cfg);
          }
        } else {
          configs.push(cfg);
        }
      } catch (e) {}
    }
  }

  if (isAll) {
    const candidates = discoverWorkspaceConfigCandidates ? discoverWorkspaceConfigCandidates() : [];
    for (const c of candidates) {
      addCandidate(c);
    }
  } else if (targetPaths.length > 0) {
    for (const tp of targetPaths) {
      addCandidate(tp);
    }
  } else {
    // Default: active single workspace
    const primary = loadConfig();
    if (primary && (primary.mendix_project_dir || primary.workspace_dir || primary.config_file_path)) {
      configs.push(primary);
    }
  }

  return configs;
}

function saveConfig(config) {
  try {
    const targetBase = (config.workspace_dir && path.resolve(config.workspace_dir) !== path.resolve(rootDir))
      ? config.workspace_dir
      : rootDir;
    const cfgDir = path.join(targetBase, 'mta', 'mta-config');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'mta_config.json'), JSON.stringify(config, null, 2), 'utf8');
    const schemaSource = path.join(rootDir, 'mta_config.schema.json');
    if (fs.existsSync(schemaSource)) {
      try { fs.copyFileSync(schemaSource, path.join(cfgDir, 'mta_config.schema.json')); } catch (e) {}
    }
  } catch (e) {}
}

function isAllowedUpstreamUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    return (
      h === 'github.com' ||
      h.endsWith('.github.com') ||
      h.endsWith('.githubusercontent.com') ||
      h === 'repo1.maven.org' ||
      h.endsWith('.maven.org')
    );
  } catch (e) {
    return false;
  }
}

function apiRequest(url, redirectsRemaining = 5) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpstreamUrl(url)) {
      return reject(new Error(`Blocked request to untrusted or non-HTTPS URL: ${url}`));
    }
    const options = {
      headers: { 'User-Agent': 'Menditect-Workspace-Setup' }
    };
    https.get(url, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirectsRemaining <= 0) {
          return reject(new Error(`Too many redirects for ${url}`));
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        return apiRequest(nextUrl, redirectsRemaining - 1).then(resolve).catch(reject);
      }
      if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(data);
        }
      });
    }).on('error', reject);
  });
}

function fetchRawText(url, redirectsRemaining = 5) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpstreamUrl(url)) {
      return reject(new Error(`Blocked fetch from untrusted or non-HTTPS URL: ${url}`));
    }
    const options = { headers: { 'User-Agent': 'Menditect-Workspace-Setup' } };
    https.get(url, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirectsRemaining <= 0) {
          return reject(new Error(`Too many redirects for ${url}`));
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        return fetchRawText(nextUrl, redirectsRemaining - 1).then(resolve).catch(reject);
      }
      if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

function extractFrontmatterVersion(content) {
  if (!content) return null;
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('version:')) {
      const v = trimmed.replace(/^version:\s*['"]?/, '').replace(/['"]?\s*$/, '');
      if (v) return v;
    }
  }
  return null;
}

function extractFrontmatterName(content) {
  if (!content) return null;
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('name:')) {
      const n = trimmed.replace(/^name:\s*['"]?/, '').replace(/['"]?\s*$/, '');
      if (n) return n;
    }
  }
  return null;
}

function promptConfirmation(question, defaultYes = true) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      return resolve(defaultYes);
    }
    const suffix = defaultYes ? ' [Y/n]: ' : ' [y/N]: ';
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    rl.question(question + suffix, (ans) => {
      rl.close();
      const trimmed = ans.trim().toLowerCase();
      if (!trimmed) {
        return resolve(defaultYes);
      }
      if (trimmed === 'y' || trimmed === 'yes') {
        return resolve(true);
      }
      return resolve(false);
    });
  });
}

function getLocalMxcliVersion(binDir = defaultBinDir) {
  const binaryName = process.platform === 'win32' ? 'mxcli.exe' : 'mxcli';
  const binPath = path.join(binDir, binaryName);
  if (!fs.existsSync(binPath)) {
    return { installed: false, version: null, raw: null };
  }
  try {
    const out = execSync(`"${binPath}" --version`, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 5000
    }).trim();
    const match = out.match(/mxcli version (v?[0-9a-zA-Z\.\-]+)/i);
    const version = match ? match[1] : out;
    return { installed: true, version, raw: out };
  } catch (e) {
    return { installed: true, version: 'Unknown', raw: null };
  }
}

async function getRemoteMxcliRelease() {
  try {
    const release = await apiRequest('https://api.github.com/repos/mendixlabs/mxcli/releases/latest');
    const version = release.tag_name || release.name || 'Unknown';
    const publishedAt = release.published_at ? release.published_at.substring(0, 10) : '';
    return {
      available: true,
      version,
      publishedAt,
      release
    };
  } catch (e) {
    return { available: false, version: null, error: e.message };
  }
}

function getLocalSkillVersions(skillsDir) {
  const results = new Map();
  if (!fs.existsSync(skillsDir)) {
    return results;
  }

  const agentsPath = path.join(skillsDir, 'AGENTS.md');
  if (fs.existsSync(agentsPath)) {
    try {
      const content = fs.readFileSync(agentsPath, 'utf8');
      const v = extractFrontmatterVersion(content);
      results.set('AGENTS.md', {
        name: 'Root Orchestrator (AGENTS.md)',
        type: 'agents',
        relPath: 'AGENTS.md',
        version: v || 'Unknown',
        installed: true
      });
    } catch (e) {}
  }

  try {
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const skillPath = path.join(skillsDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillPath)) {
          try {
            const content = fs.readFileSync(skillPath, 'utf8');
            const v = extractFrontmatterVersion(content);
            const n = extractFrontmatterName(content) || entry.name;
            results.set(entry.name, {
              name: n,
              type: 'skill',
              relPath: `${entry.name}/SKILL.md`,
              version: v || 'Unknown',
              installed: true
            });
          } catch (e) {}
        }
      }
    }
  } catch (e) {}

  return results;
}

async function getRemoteSkillVersions() {
  const results = new Map();
  let commitInfo = null;

  try {
    const commitData = await apiRequest('https://api.github.com/repos/Menditect/agentic-test-skills/commits/main');
    if (commitData && commitData.sha) {
      commitInfo = {
        sha: commitData.sha.substring(0, 7),
        date: commitData.commit && commitData.commit.committer ? commitData.commit.committer.date.substring(0, 10) : '',
        message: commitData.commit ? commitData.commit.message.split('\n')[0] : ''
      };
    }
  } catch (e) {}

  const knownSkillPaths = [
    { key: 'AGENTS.md', relPath: 'AGENTS.md', name: 'Root Orchestrator (AGENTS.md)', type: 'agents' },
    { key: 'mta-test-design', relPath: 'mta-test-design/SKILL.md', name: 'mta-test-design', type: 'skill' },
    { key: 'mta-build', relPath: 'mta-build/SKILL.md', name: 'mta-build', type: 'skill' },
    { key: 'mta-run-analyze', relPath: 'mta-run-analyze/SKILL.md', name: 'mta-run-analyze', type: 'skill' },
    { key: 'mta-install-config', relPath: 'mta-install-config/SKILL.md', name: 'mta-install-config', type: 'skill' },
    { key: 'menditecttestabilityframework', relPath: 'menditecttestabilityframework/SKILL.md', name: 'menditecttestabilityframework', type: 'skill' }
  ];

  try {
    const treeData = await apiRequest('https://api.github.com/repos/Menditect/agentic-test-skills/git/trees/main?recursive=1');
    if (treeData && Array.isArray(treeData.tree)) {
      for (const item of treeData.tree) {
        if (item.path && item.path.startsWith('AgenticTestSkills/')) {
          const sub = item.path.replace(/^AgenticTestSkills\//, '');
          if (sub.endsWith('/SKILL.md')) {
            const skillDirName = sub.replace(/\/SKILL\.md$/, '');
            if (!knownSkillPaths.some(k => k.key === skillDirName)) {
              knownSkillPaths.push({
                key: skillDirName,
                relPath: sub,
                name: skillDirName,
                type: 'skill'
              });
            }
          }
        }
      }
    }
  } catch (e) {}

  await Promise.all(knownSkillPaths.map(async (item) => {
    try {
      const rawUrl = `https://raw.githubusercontent.com/Menditect/agentic-test-skills/main/AgenticTestSkills/${item.relPath}`;
      const content = await fetchRawText(rawUrl);
      const v = extractFrontmatterVersion(content);
      const n = extractFrontmatterName(content) || item.name;
      results.set(item.key, {
        name: n,
        type: item.type,
        relPath: item.relPath,
        version: v || 'Unknown',
        available: true
      });
    } catch (err) {
      results.set(item.key, {
        name: item.name,
        type: item.type,
        relPath: item.relPath,
        version: null,
        available: false
      });
    }
  }));

  return { results, commitInfo };
}

function getLocalLinterVersion(rDir) {
  const linterPath = path.join(rDir, 'tools', 'mta-lint.mjs');
  if (!fs.existsSync(linterPath)) {
    return { installed: false, version: null };
  }
  try {
    const content = fs.readFileSync(linterPath, 'utf8');
    const m = content.match(/export\s+const\s+LINTER_VERSION\s*=\s*["']([^"']+)["']/);
    if (m) return { installed: true, version: m[1] };
    const m2 = content.match(/VERSION\s*=\s*["']([^"']+)["']/);
    return { installed: true, version: m2 ? m2[1] : 'Unknown' };
  } catch (e) {
    return { installed: false, version: null, error: e.message };
  }
}

async function getRemoteLinterVersion() {
  try {
    const raw = await fetchRawText('https://raw.githubusercontent.com/Menditect/agentic-test-workspace/main/tools/mta-lint.mjs');
    const m = raw.match(/export\s+const\s+LINTER_VERSION\s*=\s*["']([^"']+)["']/);
    if (m) return { available: true, version: m[1] };
    const m2 = raw.match(/VERSION\s*=\s*["']([^"']+)["']/);
    return { available: true, version: m2 ? m2[1] : 'Unknown' };
  } catch (e) {
    return { available: false, version: null, error: e.message };
  }
}

async function checkVersions(options = {}) {
  const config = options.config || loadConfig();
  const targetSkillsDir = (options.config && options.config.skills_dir) || config.skills_dir || path.join(rootDir, 'skills');
  const targetBinDir = defaultBinDir;

  const target = options.target || 'all';
  const report = {
    mxcli: null,
    skills: null,
    linter: null,
    modules: null,
    hasUpdates: false,
    summary: []
  };

  if (target === 'all' || target === 'mxcli') {
    const local = getLocalMxcliVersion(targetBinDir);
    const remote = await getRemoteMxcliRelease();
    
    let status = 'Unknown';
    let updateAvailable = false;
    if (!local.installed) {
      status = 'Not installed (Download available)';
      updateAvailable = remote.available;
    } else if (!remote.available) {
      status = 'Remote check failed';
    } else if (local.version && remote.version) {
      const cleanLocal = local.version.replace(/^v/, '');
      const cleanRemote = remote.version.replace(/^v/, '');
      if (cleanLocal === cleanRemote) {
        status = 'Up to date';
      } else {
        status = 'Update available';
        updateAvailable = true;
      }
    }

    report.mxcli = {
      local: local.version || '(not installed)',
      remote: remote.version ? `${remote.version}${remote.publishedAt ? ` (${remote.publishedAt})` : ''}` : '(failed to fetch)',
      status,
      updateAvailable,
      rawRemote: remote.version
    };

    if (updateAvailable) report.hasUpdates = true;
  }

  if (target === 'all' || target === 'skills') {
    const localMap = getLocalSkillVersions(targetSkillsDir);
    const { results: remoteMap, commitInfo } = await getRemoteSkillVersions();

    const allKeys = Array.from(new Set([...localMap.keys(), ...remoteMap.keys()]));
    const skillRows = [];
    let skillsUpdateAvailable = false;

    for (const key of allKeys) {
      const loc = localMap.get(key);
      const rem = remoteMap.get(key);

      const displayName = (loc && loc.name) || (rem && rem.name) || key;
      const localVer = loc ? loc.version : '(not installed)';
      const remoteVer = rem && rem.version ? rem.version : '(not found)';

      let status = 'Unknown';
      let needsUpdate = false;

      if (!loc) {
        status = 'New skill available';
        needsUpdate = true;
      } else if (!rem || !rem.version) {
        status = 'Upstream unavailable';
      } else if (loc.version === rem.version) {
        status = 'Up to date';
      } else {
        status = 'Update available';
        needsUpdate = true;
      }

      if (needsUpdate) {
        skillsUpdateAvailable = true;
      }

      skillRows.push({
        key,
        name: displayName,
        localVersion: localVer,
        remoteVersion: remoteVer,
        status,
        needsUpdate,
        type: (loc && loc.type) || (rem && rem.type) || 'skill'
      });
    }

    skillRows.sort((a, b) => {
      if (a.key === 'AGENTS.md') return -1;
      if (b.key === 'AGENTS.md') return 1;
      return a.name.localeCompare(b.name);
    });

    report.skills = {
      targetDir: targetSkillsDir,
      commitInfo,
      items: skillRows,
      updateAvailable: skillsUpdateAvailable
    };

    if (skillsUpdateAvailable) report.hasUpdates = true;
  }

  if (target === 'all' || target === 'skills' || target === 'tools') {
    const local = getLocalLinterVersion(rootDir);
    const remote = await getRemoteLinterVersion();

    let status = 'Unknown';
    let updateAvailable = false;
    if (!local.installed) {
      status = 'Not installed (Download available)';
      updateAvailable = remote.available;
    } else if (!remote.available) {
      status = 'Remote check failed';
    } else if (local.version && remote.version) {
      const cleanLocal = local.version.replace(/^v/, '');
      const cleanRemote = remote.version.replace(/^v/, '');
      if (cleanLocal === cleanRemote) {
        status = 'Up to date';
      } else {
        status = 'Update available';
        updateAvailable = true;
      }
    }

    report.linter = {
      local: local.version || '(not installed)',
      remote: remote.version || '(failed to fetch)',
      status,
      updateAvailable,
      rawRemote: remote.version
    };

    if (updateAvailable) report.hasUpdates = true;
  }

  if (target === 'all' || target === 'modules') {
    const {
      MENDITECT_MARKETPLACE_MODULES,
      inspectInstalledMarketplaceModules,
      isPaidMtaServerUrl,
      checkMxcliAuthStatus,
      resolveCompatibleModuleVersion,
      extractPlaywrightDriverVersion,
      findMxcliBinary,
      detectMendixVersion,
      findMpr
    } = require('./setup');

    const targetConfigs = resolveWorkspaceConfigs({
      targetPaths: options.targetPaths || [],
      isAll: options.isAll
    });

    function inspectSingleProject(projConfig) {
      const projectDir = projConfig.mendix_project_dir || '';
      const mprPath = projConfig.mendix_mpr_path || (projectDir ? findMpr(projectDir) : '');
      const mendixVersion = projConfig.mendix_version || (mprPath ? detectMendixVersion(mprPath) : '') || '11.0.0';
      const mxcliBin = findMxcliBinary(mprPath);
      const isAuthed = checkMxcliAuthStatus ? checkMxcliAuthStatus(mxcliBin) : false;

      if (!projectDir || !fs.existsSync(projectDir)) {
        return {
          appName: projConfig.app_name || (projConfig.config_file_path ? path.basename(path.dirname(projConfig.config_file_path)) : 'Unknown'),
          projectDir: projectDir || '(not configured)',
          mendixVersion: '',
          isAuthed: false,
          items: [],
          updateAvailable: false
        };
      }

      const installed = inspectInstalledMarketplaceModules(projectDir);
      const isPaid = projConfig.mta_license_tier === 'paid_enterprise' || projConfig.mta_license_tier === 'paid' || isPaidMtaServerUrl(projConfig.mta_base_url);
      const moduleRows = [];
      let modulesUpdateAvailable = false;

      const modsToCheck = [MENDITECT_MARKETPLACE_MODULES.MtaPluginModule];
      if (projConfig.workspace_type === 'mendix_project' && MENDITECT_MARKETPLACE_MODULES.MenditectMtaAgenticToolsSkills) {
        modsToCheck.push(MENDITECT_MARKETPLACE_MODULES.MenditectMtaAgenticToolsSkills);
      }
      if (isPaid || installed.modules.MenditectMxFrontendTestKit?.installed || installed.modules.MenditectPlaywrightConnector?.installed || installed.modules.MenditectMtaCommons?.installed) {
        modsToCheck.push(
          MENDITECT_MARKETPLACE_MODULES.MenditectMxFrontendTestKit,
          MENDITECT_MARKETPLACE_MODULES.MenditectPlaywrightConnector,
          MENDITECT_MARKETPLACE_MODULES.MenditectMtaCommons
        );
      }

      let playwrightReleaseNotes = '';
      for (const spec of modsToCheck) {
        const locInfo = installed.modules[spec.moduleName] || {};
        const localVer = locInfo.installed ? (locInfo.version || 'Installed') : '(not installed)';
        let remoteVer = '(requires PAT auth)';
        let status = 'Unknown';
        let needsUpdate = false;
        let resolvedRemote = null;

        if (isAuthed && mxcliBin) {
          resolvedRemote = resolveCompatibleModuleVersion(spec.id, mendixVersion, mxcliBin);
          if (resolvedRemote && resolvedRemote.version) {
            remoteVer = resolvedRemote.version;
            if (spec.hasDriverBundle && resolvedRemote.releaseNotes) {
              playwrightReleaseNotes = resolvedRemote.releaseNotes;
            }
            if (!locInfo.installed) {
              status = 'Not installed (Download available)';
              needsUpdate = true;
            } else if (locInfo.version === resolvedRemote.version) {
              status = 'Up to date';
            } else {
              status = 'Update available';
              needsUpdate = true;
            }
          } else {
            remoteVer = '(not found)';
            status = locInfo.installed ? 'Installed (remote unavailable)' : 'Not installed';
          }
        } else {
          if (!locInfo.installed) {
            status = 'Not installed (Run update to authenticate & install)';
            needsUpdate = true;
          } else {
            status = 'Installed (Set MENDIX_PAT or run update to check remote)';
          }
        }

        if (needsUpdate) modulesUpdateAvailable = true;
        moduleRows.push({
          key: spec.moduleName,
          name: `${spec.moduleName} (${spec.id})`,
          spec,
          localVersion: localVer,
          remoteVersion: remoteVer,
          status,
          needsUpdate,
          resolvedRemote
        });
      }

      // Check Playwright Driver Bundle if Paid or Playwright Connector is installed/checked
      if (modsToCheck.some(m => m.hasDriverBundle)) {
        const locBundle = installed.driverBundle;
        const localBundleVer = locBundle.installed ? locBundle.version : '(not installed)';
        const localConnectorPath = installed.modules.MenditectPlaywrightConnector?.mxmodulePath || '';
        const requiredBundleVer = extractPlaywrightDriverVersion(playwrightReleaseNotes, localConnectorPath);
        let remoteBundleVer = requiredBundleVer || '(from connector)';
        let bundleStatus = 'Unknown';
        let bundleNeedsUpdate = false;

        if (!locBundle.installed) {
          bundleStatus = requiredBundleVer ? 'Not installed (Download available)' : 'Not installed';
          bundleNeedsUpdate = true;
        } else if (requiredBundleVer && locBundle.version === requiredBundleVer) {
          bundleStatus = 'Up to date';
        } else if (requiredBundleVer && locBundle.version !== requiredBundleVer) {
          bundleStatus = 'Update available';
          bundleNeedsUpdate = true;
        } else {
          bundleStatus = 'Installed';
        }

        if (bundleNeedsUpdate) modulesUpdateAvailable = true;
        moduleRows.push({
          key: 'driver-bundle',
          name: 'Playwright Driver Bundle (userlib)',
          isDriverBundle: true,
          localVersion: localBundleVer,
          remoteVersion: remoteBundleVer,
          status: bundleStatus,
          needsUpdate: bundleNeedsUpdate,
          requiredVersion: requiredBundleVer
        });
      }

      return {
        appName: projConfig.app_name || (projConfig.config_file_path ? path.basename(path.dirname(projConfig.config_file_path)) : path.basename(projectDir)),
        projectDir,
        mendixVersion,
        isAuthed,
        items: moduleRows,
        updateAvailable: modulesUpdateAvailable
      };
    }

    if (targetConfigs.length > 1) {
      const workspaceReports = targetConfigs.map(c => inspectSingleProject(c));
      const anyUpdate = workspaceReports.some(r => r.updateAvailable);
      report.modules = {
        isMultiWorkspace: true,
        workspaces: workspaceReports,
        updateAvailable: anyUpdate
      };
      if (anyUpdate) report.hasUpdates = true;
    } else if (targetConfigs.length === 1) {
      report.modules = inspectSingleProject(targetConfigs[0]);
      if (report.modules.updateAvailable) report.hasUpdates = true;
    } else if (target === 'modules') {
      report.modules = {
        projectDir: '(not configured)',
        mendixVersion: '',
        isAuthed: false,
        items: [],
        updateAvailable: false
      };
    }
  }

  return report;
}

function printVersionTable(report) {
  console.log('================================================================================');
  console.log(`                Menditect Workspace Upstream Version Check${scriptVersion}`);
  console.log('================================================================================\n');

  const pad = (str, len) => String(str || '').padEnd(len);

  if (report.mxcli) {
    console.log('--- Mendix Model CLI (mendixlabs/mxcli) ---');
    console.log(`${pad('Component', 35)} | ${pad('Local Version', 16)} | ${pad('Remote Version', 20)} | Status`);
    console.log('-'.repeat(88));
    console.log(
      `${pad('mxcli binary', 35)} | ` +
      `${pad(report.mxcli.local, 16)} | ` +
      `${pad(report.mxcli.remote, 20)} | ` +
      `${report.mxcli.status}`
    );
    console.log();
  }

  if (report.skills) {
    const commitStr = report.skills.commitInfo
      ? ` (@ ${report.skills.commitInfo.sha}${report.skills.commitInfo.date ? `, ${report.skills.commitInfo.date}` : ''})`
      : '';
    console.log(`--- MTA Testing Skills (Menditect/agentic-test-skills${commitStr}) ---`);
    console.log(`Destination: ${report.skills.targetDir}`);
    console.log(`${pad('Skill / Orchestrator', 35)} | ${pad('Local Version', 16)} | ${pad('Remote Version', 20)} | Status`);
    console.log('-'.repeat(88));

    for (const item of report.skills.items) {
      console.log(
        `${pad(item.name, 35)} | ` +
        `${pad(item.localVersion, 16)} | ` +
        `${pad(item.remoteVersion, 20)} | ` +
        `${item.status}`
      );
    }
    console.log();
  }

  if (report.linter) {
    console.log('--- MTA Linter Tooling (Menditect/agentic-test-workspace/tools) ---');
    console.log(`${pad('Component', 35)} | ${pad('Local Version', 16)} | ${pad('Remote Version', 20)} | Status`);
    console.log('-'.repeat(88));
    console.log(
      `${pad('tools/mta-lint.mjs', 35)} | ` +
      `${pad(report.linter.local, 16)} | ` +
      `${pad(report.linter.remote, 20)} | ` +
      `${report.linter.status}`
    );
    console.log();
  }

  if (report.modules) {
    if (report.modules.isMultiWorkspace && Array.isArray(report.modules.workspaces)) {
      console.log(`--- Menditect Mendix Marketplace Modules (Multi-Workspace: ${report.modules.workspaces.length} projects) ---`);
      for (const wsReport of report.modules.workspaces) {
        const mxLabel = wsReport.mendixVersion ? ` (Mendix ${wsReport.mendixVersion})` : '';
        console.log(`\nWorkspace / Project: ${wsReport.appName}${mxLabel}`);
        console.log(`Path: ${wsReport.projectDir}`);
        if (!wsReport.items || wsReport.items.length === 0) {
          console.log('No Mendix project directory configured or project directory does not exist.');
        } else {
          console.log(`${pad('Module / Artifact', 35)} | ${pad('Local Version', 16)} | ${pad('Remote Version', 20)} | Status`);
          console.log('-'.repeat(88));
          for (const item of wsReport.items) {
            console.log(
              `${pad(item.name, 35)} | ` +
              `${pad(item.localVersion, 16)} | ` +
              `${pad(item.remoteVersion, 20)} | ` +
              `${item.status}`
            );
          }
        }
      }
      console.log();
    } else {
      const mxLabel = report.modules.mendixVersion ? ` (Mendix ${report.modules.mendixVersion})` : '';
      console.log(`--- Menditect Mendix Marketplace Modules${mxLabel} ---`);
      console.log(`Mendix Project: ${report.modules.projectDir}`);
      if (report.modules.items.length === 0) {
        console.log('No Mendix project directory configured in mta_config.json. Run "npm run setup" first.');
      } else {
        console.log(`${pad('Module / Artifact', 35)} | ${pad('Local Version', 16)} | ${pad('Remote Version', 20)} | Status`);
        console.log('-'.repeat(88));
        for (const item of report.modules.items) {
          console.log(
            `${pad(item.name, 35)} | ` +
            `${pad(item.localVersion, 16)} | ` +
            `${pad(item.remoteVersion, 20)} | ` +
            `${item.status}`
          );
        }
      }
      console.log();
    }
  }

  console.log('--------------------------------------------------------------------------------');
  const countUpdates = [];
  if (report.mxcli && report.mxcli.updateAvailable) countUpdates.push('mxcli binary');
  if (report.linter && report.linter.updateAvailable) countUpdates.push('mta-lint tooling');
  if (report.skills) {
    const updatedCount = report.skills.items.filter(i => i.needsUpdate).length;
    if (updatedCount > 0) countUpdates.push(`${updatedCount} skill(s) / orchestrator`);
  }
  if (report.modules) {
    if (report.modules.isMultiWorkspace && Array.isArray(report.modules.workspaces)) {
      let totalUpdatedMods = 0;
      let totalProjectsWithUpdates = 0;
      for (const ws of report.modules.workspaces) {
        const u = (ws.items || []).filter(i => i.needsUpdate).length;
        if (u > 0) {
          totalUpdatedMods += u;
          totalProjectsWithUpdates++;
        }
      }
      if (totalUpdatedMods > 0) {
        countUpdates.push(`${totalUpdatedMods} Marketplace module(s) across ${totalProjectsWithUpdates} project(s)`);
      }
    } else if (report.modules.items) {
      const updatedMods = report.modules.items.filter(i => i.needsUpdate).length;
      if (updatedMods > 0) countUpdates.push(`${updatedMods} Marketplace module(s) / driver bundle`);
    }
  }

  if (countUpdates.length > 0) {
    console.log(`[NOTICE] Updates available for: ${countUpdates.join(', ')}.`);
    if (report.skills && report.skills.items.some(i => i.needsUpdate)) {
      console.log(`[WARNING] Updating skills performs complete replacement of official MTA skills`);
      console.log(`          in the target directory to prevent orphan skills.`);
    }
  } else {
    console.log(`[PASS] All inspected components are up to date with upstream.`);
  }
  console.log('--------------------------------------------------------------------------------\n');
}

function downloadFile(url, dest, redirectsRemaining = 5) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpstreamUrl(url)) {
      return reject(new Error(`Blocked download from untrusted or non-HTTPS URL: ${url}`));
    }
    const options = { headers: { 'User-Agent': 'Menditect-Workspace-Setup' } };
    https.get(url, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirectsRemaining <= 0) {
          return reject(new Error(`Too many redirects while downloading ${url}`));
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        return downloadFile(nextUrl, dest, redirectsRemaining - 1).then(resolve).catch(reject);
      }
      if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => {
        file.close();
        resolve();
      });
    }).on('error', (err) => {
      fs.unlink(dest, () => reject(err));
    });
  });
}

const { getMenditectSetupBlock, updateAgentDirectives } = require('./lib/directives');

function updateDirectives(targetDir, appName, mtaUrl, skillsStyle) {
  updateAgentDirectives(targetDir, appName, mtaUrl, skillsStyle, [], '', '');
}

async function syncLinterTools({ rootDir: rDir, workspaceDir: wsDir, config: cfg } = {}) {
  const activeConfig = cfg || loadConfig();
  const targetRootDir = rDir || rootDir;
  const targetWsDir = wsDir || activeConfig.workspace_dir || targetRootDir;
  const shouldCopyToolsToWorkspace = activeConfig.workspace_type === 'clone_root' && targetWsDir && path.resolve(targetWsDir) !== path.resolve(targetRootDir);

  console.log('Syncing MTA linter tooling (tools/mta-lint.mjs) from Menditect/agentic-test-workspace...');
  const rootToolsDir = path.join(targetRootDir, 'tools');
  const rootFixturesDir = path.join(rootToolsDir, 'fixtures');
  if (!fs.existsSync(rootFixturesDir)) fs.mkdirSync(rootFixturesDir, { recursive: true });

  try {
    const [linterCode, runnerCode] = await Promise.all([
      fetchRawText('https://raw.githubusercontent.com/Menditect/agentic-test-workspace/main/tools/mta-lint.mjs').catch(() => ''),
      fetchRawText('https://raw.githubusercontent.com/Menditect/agentic-test-workspace/main/tools/run-linter.mjs').catch(() => '')
    ]);
    if (linterCode && linterCode.includes('LINTER_VERSION')) {
      fs.writeFileSync(path.join(rootToolsDir, 'mta-lint.mjs'), linterCode, 'utf8');

      if (shouldCopyToolsToWorkspace) {
        const wsToolsDir = path.join(targetWsDir, 'mta', 'mta-tools');
        if (!fs.existsSync(wsToolsDir)) fs.mkdirSync(wsToolsDir, { recursive: true });
        fs.writeFileSync(path.join(wsToolsDir, 'mta-lint.mjs'), linterCode, 'utf8');
      }
      console.log('[PASS] Synchronized tools/mta-lint.mjs from upstream workspace repository.');
    }
    if (runnerCode && runnerCode.includes('spawnSync')) {
      fs.writeFileSync(path.join(rootToolsDir, 'run-linter.mjs'), runnerCode, 'utf8');
      if (shouldCopyToolsToWorkspace) {
        const wsToolsDir = path.join(targetWsDir, 'mta', 'mta-tools');
        if (!fs.existsSync(wsToolsDir)) fs.mkdirSync(wsToolsDir, { recursive: true });
        fs.writeFileSync(path.join(wsToolsDir, 'run-linter.mjs'), runnerCode, 'utf8');
      }
      console.log('[PASS] Synchronized tools/run-linter.mjs dispatcher.');
    }
  } catch (err) {
    console.warn(`[WARN] Could not download latest linter tools from upstream: ${err.message}`);
  }

  // Check and preserve custom linter override if present
  const customLinterPath = path.join(rootToolsDir, 'mta-lint.custom.mjs');
  if (fs.existsSync(customLinterPath)) {
    console.log('[NOTICE] Preserving local custom linter override: tools/mta-lint.custom.mjs');
  }

  // Sync test fixtures concurrently in batches of 8
  const fixtureFiles = [
    'valid_plan.md',
    'invalid_matrix_assoc.md',
    'invalid_step_anti01.md',
    'valid_frontend_plan.md',
    'invalid_frontend_anti20.md',
    'invalid_frontend_backend_assert_in_ui.md',
    'invalid_frontend_orphaned_validation_locator.md',
    'invalid_frontend_wrong_locator_type.md',
    'valid_frontend_validation_feedback_plan.md',
    'valid_intent_feature_plan.md',
    'invalid_intent_circular_spec.md',
    'invalid_intent_missing_spec.md',
    'invalid_intent_trivial_risk.md',
    'invalid_piped_retrieve_no_count.md',
    'invalid_datepicker_no_format.md',
    'invalid_date_macro.md',
    'invalid_empty_object_no_sentinel.md',
    'valid_plan_with_sentinel.md',
    'server_response_pass.json',
    'server_response_fail.json',
    'server_response_doc_mismatch.json'
  ];

  for (let i = 0; i < fixtureFiles.length; i += 8) {
    const batch = fixtureFiles.slice(i, i + 8);
    await Promise.all(batch.map(async (f) => {
      try {
        const fixUrl = `https://raw.githubusercontent.com/Menditect/agentic-test-workspace/main/tools/fixtures/${f}`;
        const content = await fetchRawText(fixUrl);
        if (content && content.length > 0) {
          fs.writeFileSync(path.join(rootFixturesDir, f), content, 'utf8');
          if (shouldCopyToolsToWorkspace) {
            const wsFixDir = path.join(targetWsDir, 'mta', 'mta-tools', 'fixtures');
            if (!fs.existsSync(wsFixDir)) fs.mkdirSync(wsFixDir, { recursive: true });
            fs.writeFileSync(path.join(wsFixDir, f), content, 'utf8');
          }
        }
      } catch (e) {}
    }));
  }

  // Run self-test verification unless skipSelfTest is requested
  if (!cfg || !cfg._skipSelfTest) {
    try {
      const linterPath = path.join(targetRootDir, 'tools', 'mta-lint.mjs');
      if (fs.existsSync(linterPath)) {
        console.log('Running linter health self-test...');
        execSync(`node "${linterPath}" self-test`, { stdio: 'inherit' });
      }
    } catch (testErr) {
      console.warn(`[WARN] Linter self-test verification reported errors: ${testErr.message}`);
    }
  }
  return true;
}

async function syncSkills(options = {}) {
  const config = options.config || loadConfig();
  let targetSkillsDir = (options.config && options.config.skills_dir) || config.skills_dir || path.join(rootDir, 'skills');
  const workspaceDir = (options.config && options.config.workspace_dir) || config.workspace_dir || rootDir;

  // Ensure execution-plans folder exists in workspace when a workspace is configured
  if (config.workspace_dir || config.mta_output_path || config.execution_plans_dir) {
    const menditectOutputDir = config.mta_output_path || path.join(workspaceDir, 'mta', 'mta-output');
    const plansDir = config.execution_plans_dir || path.join(menditectOutputDir, 'execution-plans');
    if (!fs.existsSync(menditectOutputDir)) fs.mkdirSync(menditectOutputDir, { recursive: true });
    if (!fs.existsSync(plansDir)) fs.mkdirSync(plansDir, { recursive: true });
  }

  // Fast-path check when invoked during Save Configuration (fastIfCurrent: true):
  // If local skills/AGENTS.md and tools/mta-lint.mjs already match upstream versions, skip full git clone & 23-file download.
  if (options.fastIfCurrent) {
    const localAgentsPath = path.join(targetSkillsDir, 'AGENTS.md');
    const localLinterInfo = getLocalLinterVersion(rootDir);
    if (fs.existsSync(localAgentsPath) && localLinterInfo.installed && localLinterInfo.version) {
      try {
        const localAgentsVer = extractFrontmatterVersion(fs.readFileSync(localAgentsPath, 'utf8'));
        if (localAgentsVer) {
          const [remoteAgentsRaw, remoteLinterInfo] = await Promise.all([
            fetchRawText('https://raw.githubusercontent.com/Menditect/agentic-test-skills/main/AgenticTestSkills/AGENTS.md').catch(() => ''),
            getRemoteLinterVersion()
          ]);
          const remoteAgentsVer = extractFrontmatterVersion(remoteAgentsRaw);
          if (remoteAgentsVer && remoteAgentsVer === localAgentsVer && remoteLinterInfo.available && remoteLinterInfo.version === localLinterInfo.version) {
            console.log(`[PASS] Central skills (v${localAgentsVer}) and MTA linter (v${localLinterInfo.version}) are already up to date with upstream.`);
            return true;
          }
        }
      } catch (e) {}
    }
  }

  // Check if Marketplace module was recently added and offer/perform automatic migration (requires Mendix 11.12+)
  if (config.workspace_type === 'mendix_project' && config.skills_style === 'standard') {
    const is1112Plus = !config.mendix_version || (() => {
      const parts = config.mendix_version.split('.').map(n => parseInt(n, 10));
      return (parts[0] > 11) || (parts[0] === 11 && (parts[1] || 0) >= 12);
    })();

    if (is1112Plus) {
      const candidateModule = path.join(workspaceDir, 'skillssource', '_modules', 'menditectmtaagentictoolsskills');
      if (fs.existsSync(candidateModule) && fs.statSync(candidateModule).isDirectory()) {
        console.log(`\n[MIGRATION] Detected MenditectMtaAgenticToolsSkills module at:`);
        console.log(`            ${path.relative(workspaceDir, candidateModule)}`);
        console.log('Migrating skills from project-level ./skills/ into module...');

        targetSkillsDir = candidateModule;
        config.skills_dir = candidateModule;
        config.skills_style = 'mendix_module';
        saveConfig(config);

        // Clean up legacy skills directory if it exists
        const oldSkillsDir = path.join(workspaceDir, 'skills');
        if (fs.existsSync(oldSkillsDir) && path.resolve(oldSkillsDir) !== path.resolve(candidateModule)) {
          try { fs.rmSync(oldSkillsDir, { recursive: true, force: true }); } catch (e) {}
        }

        // Update project directives to explore the module
        updateDirectives(workspaceDir, config.application_name || 'MyApp', config.mta_base_url || 'https://mta-trial.mendixcloud.com', 'mendix_module');
        console.log('Updated project AGENTS.md to explore [MenditectMtaAgenticToolsSkills].');
      }
    }
  }

  console.log(`Syncing skills from Menditect/agentic-test-skills into ${targetSkillsDir}...`);
  console.log(`[WARNING] Complete skills replacement: all files in ${targetSkillsDir} will be replaced with the latest upstream release to prevent orphan skills.`);
  console.log(`          Any inline modifications to MTA skills will be erased.`);
  console.log(`          Custom skills should be added as separate, new skills rather than editing MTA skills inline.\n`);

  const tmpDir = path.join(os.tmpdir(), 'agentic-test-skills-tmp-' + crypto.randomUUID());
  try {
    execSync(`git clone --depth 1 https://github.com/Menditect/agentic-test-skills.git "${tmpDir}"`, { stdio: 'ignore' });
    
    const sourceSkillsDir = path.join(tmpDir, 'AgenticTestSkills');
    if (fs.existsSync(sourceSkillsDir)) {
      // Clean out existing files/subdirectories completely to prevent orphan skills
      if (fs.existsSync(targetSkillsDir)) {
        fs.rmSync(targetSkillsDir, { recursive: true, force: true });
      }
      fs.mkdirSync(targetSkillsDir, { recursive: true });
      
      fs.cpSync(sourceSkillsDir, targetSkillsDir, { recursive: true });
      console.log(`Skills synced successfully into ${targetSkillsDir}`);

      // Synchronize canonical mta_config.schema.json from upstream skills references
      const upstreamSchemaCandidate = path.join(sourceSkillsDir, 'mta-build', 'references', 'mta_config.schema.json');
      if (fs.existsSync(upstreamSchemaCandidate)) {
        try {
          const upstreamSchema = JSON.parse(fs.readFileSync(upstreamSchemaCandidate, 'utf8'));
          const targetSchemaPath = path.join(rootDir, 'mta_config.schema.json');
          fs.copyFileSync(upstreamSchemaCandidate, targetSchemaPath);
          console.log(`[PASS] Synchronized canonical mta_config.schema.json (v${upstreamSchema.version || 'unknown'}) from upstream skills.`);
          if (path.resolve(workspaceDir) !== path.resolve(rootDir)) {
            const wsCfgDir = path.join(workspaceDir, 'mta', 'mta-config');
            if (fs.existsSync(wsCfgDir)) {
              fs.copyFileSync(upstreamSchemaCandidate, path.join(wsCfgDir, 'mta_config.schema.json'));
            }
          }
        } catch (schemaErr) {
          console.warn(`[WARN] Could not update mta_config.schema.json from upstream: ${schemaErr.message}`);
        }
      }

      // Synchronize MTA linter tooling and execute health self-test
      await syncLinterTools({ rootDir, workspaceDir, config });

      return true;
    } else {
      console.warn('[WARN] AgenticTestSkills directory not found in repository.');
      return false;
    }
  } catch (err) {
    console.error('Failed to sync skills (is git installed?):', err.message);
    return false;
  } finally {
    try {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch(e) {}
  }
}

async function syncMxcli() {
  const config = loadConfig();
  const workspaceDir = config.workspace_dir || rootDir;

  if (!fs.existsSync(defaultBinDir)) fs.mkdirSync(defaultBinDir, { recursive: true });

  console.log('Fetching latest mxcli release from mendixlabs/mxcli...');
  try {
    const release = await apiRequest('https://api.github.com/repos/mendixlabs/mxcli/releases/latest');
    console.log(`Found mxcli ${release.tag_name}`);
    
    let assetName = '';
    const platform = process.platform;
    const arch = process.arch;
    
    if (platform === 'win32') {
      assetName = arch === 'arm64' ? 'mxcli-windows-arm64.exe' : 'mxcli-windows-amd64.exe';
    } else if (platform === 'darwin') {
      assetName = arch === 'arm64' ? 'mxcli-darwin-arm64' : 'mxcli-darwin-amd64';
    } else {
      assetName = arch === 'arm64' ? 'mxcli-linux-arm64' : 'mxcli-linux-amd64';
    }
    
    const asset = release.assets.find(a => a.name === assetName);
    if (!asset) {
      console.log(`No mxcli binary found for ${platform} ${arch}`);
      return false;
    }
    
    const finalBinName = platform === 'win32' ? 'mxcli.exe' : 'mxcli';
    const binaryPath = path.join(defaultBinDir, finalBinName);
    
    console.log(`Downloading ${asset.browser_download_url}...`);
    await downloadFile(asset.browser_download_url, binaryPath);
    
    if (platform !== 'win32') {
      if (fs.existsSync(binaryPath)) {
        fs.chmodSync(binaryPath, 0o755);
        console.log('Applied chmod +x to mxcli.');
      }
    }
    console.log(`mxcli updated successfully in ${defaultBinDir}`);

    // If Standalone Subfolder workspace (clone_root) is separate, ensure workspace bin directory also has the binary
    if (config.workspace_type === 'clone_root' && path.resolve(workspaceDir) !== path.resolve(rootDir)) {
      const workspaceBinDir = path.join(workspaceDir, 'bin');
      if (!fs.existsSync(workspaceBinDir)) fs.mkdirSync(workspaceBinDir, { recursive: true });
      const targetBinaryPath = path.join(workspaceBinDir, finalBinName);
      fs.copyFileSync(binaryPath, targetBinaryPath);
      if (platform !== 'win32') {
        try { fs.chmodSync(targetBinaryPath, 0o755); } catch (e) {}
      }
      console.log(`Copied mxcli binary to ${workspaceBinDir}`);
    }

    // Sync mxcli AI skills in workspace and/or Mendix project using the updated binary
    const targetsToSync = new Set();
    if (workspaceDir && fs.existsSync(workspaceDir)) {
      if (fs.existsSync(path.join(workspaceDir, '.ai-context'))) {
        targetsToSync.add(workspaceDir);
      }
    }
    if (config.mendix_project_dir && fs.existsSync(config.mendix_project_dir)) {
      if (fs.existsSync(path.join(config.mendix_project_dir, '.ai-context'))) {
        targetsToSync.add(config.mendix_project_dir);
      }
    }

    for (const target of targetsToSync) {
      try {
        console.log(`Refreshing mxcli skills in ${target}...`);
        execSync(`"${binaryPath}" init "${target}" --sync-skills`, { stdio: 'ignore', timeout: 30000 });
        console.log(`[PASS] Refreshed mxcli skills in ${target}`);
      } catch (e) {
        console.warn(`[WARN] Could not sync mxcli skills in ${target}: ${e.message}`);
      }
    }

    return true;
  } catch (err) {
    console.error('Failed to update mxcli:', err.message);
    return false;
  }
}

async function syncSingleMarketplaceModuleProject(projectConfig, options = {}) {
  const {
    MENDITECT_MARKETPLACE_MODULES,
    inspectInstalledMarketplaceModules,
    isPaidMtaServerUrl,
    ensureMxcliAuth,
    resolveCompatibleModuleVersion,
    ensurePlaywrightDriverBundle,
    installMxModuleFromMarketplace,
    cleanDeploymentDirectory,
    prepareMendixGitRepo,
    findMxcliBinary,
    detectMendixVersion,
    isMendixProjectOpenInStudioPro,
    findMpr
  } = require('./setup');

  const projectDir = projectConfig.mendix_project_dir || '';
  if (!projectDir || !fs.existsSync(projectDir)) {
    console.log(`[NOTICE] No local Mendix project directory configured or found (${projectDir || 'empty'}). Skipping Marketplace modules sync.`);
    return false;
  }

  const mprPath = projectConfig.mendix_mpr_path || findMpr(projectDir);
  const mendixVersion = projectConfig.mendix_version || (mprPath ? detectMendixVersion(mprPath) : '') || '11.0.0';
  const mxcliBin = findMxcliBinary(mprPath);
  if (!mxcliBin) {
    console.warn(`[WARN] mxcli binary not found for project ${projectDir}. Cannot download Marketplace modules.`);
    return false;
  }

  if (isMendixProjectOpenInStudioPro) {
    const openCheck = isMendixProjectOpenInStudioPro(mprPath, projectDir);
    if (openCheck.isOpen) {
      console.warn('\n┌──────────────────────────────────────────────────────────────────────────────┐');
      console.warn('│ ⚠️  WARNING: MENDIX STUDIO PRO HAS THIS PROJECT OPEN                         │');
      console.warn('├──────────────────────────────────────────────────────────────────────────────┤');
      console.warn(`│ Detected active Studio Pro process (PID: ${String(openCheck.pid).padEnd(36)}) │`);
      console.warn(`│ Project: ${path.basename(mprPath || projectDir).padEnd(67)} │`);
      console.warn('│                                                                              │');
      console.warn('│ Updating modules while open in Studio Pro can cause file locks on            │');
      console.warn('│ userlib/*.jar and deployment/ directories, and Studio Pro will not reload     │');
      console.warn('│ updated .mxmodule files until the project is closed and re-opened.           │');
      console.warn('│                                                                              │');
      console.warn('│ RECOMMENDED: Close Studio Pro and re-run "npm run update:modules".           │');
      console.warn('└──────────────────────────────────────────────────────────────────────────────┘\n');
    }
  }

  const appTitle = projectConfig.app_name || (projectConfig.config_file_path ? path.basename(path.dirname(projectConfig.config_file_path)) : path.basename(projectDir));
  console.log(`Syncing Menditect Marketplace modules for ${appTitle} (Mendix ${mendixVersion}) in ${projectDir}...`);
  const installed = inspectInstalledMarketplaceModules(projectDir);
  const isPaid = projectConfig.mta_license_tier === 'paid_enterprise' || projectConfig.mta_license_tier === 'paid' || isPaidMtaServerUrl(projectConfig.mta_base_url);

  const modsToSync = [MENDITECT_MARKETPLACE_MODULES.MtaPluginModule];
  if (projectConfig.workspace_type === 'mendix_project' && MENDITECT_MARKETPLACE_MODULES.MenditectMtaAgenticToolsSkills) {
    modsToSync.push(MENDITECT_MARKETPLACE_MODULES.MenditectMtaAgenticToolsSkills);
  }
  if (isPaid || installed.modules.MenditectMxFrontendTestKit?.installed || installed.modules.MenditectPlaywrightConnector?.installed || installed.modules.MenditectMtaCommons?.installed) {
    modsToSync.push(
      MENDITECT_MARKETPLACE_MODULES.MenditectMxFrontendTestKit,
      MENDITECT_MARKETPLACE_MODULES.MenditectPlaywrightConnector,
      MENDITECT_MARKETPLACE_MODULES.MenditectMtaCommons
    );
  }

  const authed = await ensureMxcliAuth(mxcliBin);
  let playwrightReleaseNotes = '';
  let modulesUpdatedCount = 0;

  if (authed) {
    for (const spec of modsToSync) {
      const locInfo = installed.modules[spec.moduleName] || {};
      const resolvedRemote = resolveCompatibleModuleVersion(spec.id, mendixVersion, mxcliBin);
      if (!resolvedRemote || !resolvedRemote.version) {
        console.warn(`  [WARN] Could not resolve compatible version for ${spec.moduleName} (${spec.id}) on Mendix ${mendixVersion}.`);
        continue;
      }
      if (spec.hasDriverBundle && resolvedRemote.releaseNotes) {
        playwrightReleaseNotes = resolvedRemote.releaseNotes;
      }
      if (!options.force && locInfo.installed && locInfo.version === resolvedRemote.version) {
        console.log(`  [PASS] ${spec.fileName} is already at latest compatible version (v${locInfo.version}).`);
        continue;
      }
      await installMxModuleFromMarketplace(spec, projectDir, mendixVersion, mxcliBin, { resolvedVersion: resolvedRemote });
      modulesUpdatedCount++;
    }
  } else {
    console.warn('  [WARN] Mendix Marketplace authentication (MENDIX_PAT) not configured; skipping .mxmodule downloads from Marketplace.');
  }

  // Ensure Playwright Driver Bundle JAR is up to date whenever MenditectPlaywrightConnector is part of the sync or installed
  const afterMods = inspectInstalledMarketplaceModules(projectDir);
  if (modsToSync.some(m => m.hasDriverBundle) || afterMods.modules.MenditectPlaywrightConnector?.installed) {
    const connectorPath = afterMods.modules.MenditectPlaywrightConnector?.mxmodulePath || '';
    const bundleRes = await ensurePlaywrightDriverBundle(projectDir, playwrightReleaseNotes, connectorPath);
    if (bundleRes.success && bundleRes.alreadyInstalled) {
      console.log(`  [PASS] Playwright Driver Bundle (driver-bundle-${bundleRes.version}.jar) is already up to date in userlib/.`);
    } else if (bundleRes.success && !bundleRes.alreadyInstalled) {
      modulesUpdatedCount++;
    }
  }

  if (modulesUpdatedCount > 0 || options.force) {
    cleanDeploymentDirectory(projectDir);
  }

  prepareMendixGitRepo(projectDir);

  return true;
}

async function syncMarketplaceModules(options = {}) {
  if (options.config) {
    return await syncSingleMarketplaceModuleProject(options.config, options);
  }

  const targetConfigs = resolveWorkspaceConfigs({
    targetPaths: options.targetPaths || [],
    isAll: options.isAll
  });

  if (targetConfigs.length === 0) {
    console.log('[NOTICE] No Mendix workspace configurations resolved. Skipping Marketplace modules sync.');
    return false;
  }

  if (targetConfigs.length === 1) {
    return await syncSingleMarketplaceModuleProject(targetConfigs[0], options);
  }

  console.log(`\nSyncing Marketplace modules across ${targetConfigs.length} Mendix projects...\n`);
  let successCount = 0;
  for (let i = 0; i < targetConfigs.length; i++) {
    const cfg = targetConfigs[i];
    const appTitle = cfg.app_name || (cfg.config_file_path ? path.basename(path.dirname(cfg.config_file_path)) : (cfg.mendix_project_dir ? path.basename(cfg.mendix_project_dir) : `Project #${i + 1}`));
    console.log(`\n[${i + 1}/${targetConfigs.length}] === ${appTitle} ===`);
    const ok = await syncSingleMarketplaceModuleProject(cfg, options);
    if (ok) successCount++;
  }
  console.log(`\nCompleted Marketplace modules sync for ${successCount}/${targetConfigs.length} project(s).`);
  return true;
}

async function run(cliTarget = null) {
  const args = process.argv.slice(2);
  const isCheckOnly = args.includes('--check') || args.includes('-c');
  const isAutoYes = args.includes('--yes') || args.includes('-y');
  const isForce = args.includes('--force') || args.includes('-f');
  const isAll = args.includes('--all') || args.includes('-a');

  const rawPositional = args.filter(a => !a.startsWith('-'));
  const targetKeywords = ['all', 'skills', 'tools', 'mxcli', 'modules'];

  let target = cliTarget;
  let targetPaths = [];

  if (cliTarget) {
    target = cliTarget;
    // Any positional arguments passed to sync-modules or other subrunners are target workspace paths
    targetPaths = rawPositional;
  } else {
    // Top-level sync-upstream invocation: check if first positional is a keyword
    if (rawPositional.length > 0 && targetKeywords.includes(rawPositional[0].toLowerCase())) {
      target = rawPositional[0].toLowerCase();
      targetPaths = rawPositional.slice(1);
    } else {
      target = 'all';
      targetPaths = rawPositional;
    }
  }

  const report = await checkVersions({ target, isAll, targetPaths });
  printVersionTable(report);

  if (isCheckOnly) {
    return;
  }

  let shouldProceed = false;

  if (isAutoYes) {
    if (report.hasUpdates || isForce) {
      shouldProceed = true;
    } else {
      console.log('Nothing to update. (Use --force to re-download/re-sync anyway).\n');
      return;
    }
  } else if (!process.stdin.isTTY) {
    // Non-interactive fallback
    if (report.hasUpdates || isForce) {
      console.log('[INFO] Non-interactive environment detected. Proceeding with update...\n');
      shouldProceed = true;
    } else {
      console.log('All components are up to date.\n');
      return;
    }
  } else {
    // Interactive TTY prompt
    if (report.hasUpdates) {
      shouldProceed = await promptConfirmation('Proceed with update?', true);
    } else {
      shouldProceed = await promptConfirmation('Everything is up to date. Force re-download/re-sync anyway?', false);
    }

    if (!shouldProceed) {
      console.log('Update cancelled by user.\n');
      return;
    }
  }

  console.log('\nStarting update...\n');
  if (target === 'skills' || target === 'tools') {
    await syncSkills();
    console.log();
    await syncLinterTools();
  } else if (target === 'mxcli') {
    await syncMxcli();
  } else if (target === 'modules') {
    await syncMarketplaceModules({ force: isForce, isAll, targetPaths });
  } else {
    // 'all' (default: npm run update)
    await syncSkills();
    console.log();
    await syncLinterTools();
    console.log();
    await syncMxcli();
    console.log();
    await syncMarketplaceModules({ force: isForce, isAll, targetPaths });
  }
  console.log('\n[PASS] Upstream update complete.');
}

module.exports = {
  syncSkills,
  syncLinterTools,
  syncMxcli,
  syncMarketplaceModules,
  checkVersions,
  printVersionTable,
  getLocalMxcliVersion,
  getRemoteMxcliRelease,
  getLocalSkillVersions,
  getRemoteSkillVersions,
  getLocalLinterVersion,
  getRemoteLinterVersion,
  run
};

if (require.main === module) {
  run();
}
