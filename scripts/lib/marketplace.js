/**
 * Mendix Marketplace Module Discovery, Version Resolution & Installation Module
 *
 * Security Invariants:
 * - Enforces Zip-Slip path traversal confinement (`path.resolve(targetSkillsDir, relPath)`)
 *   when extracting `.mxmodule` archives (SEC-04).
 * - Uses `execMxcliSync` (`execFileSync`) for `mxcli auth` and `mxcli marketplace` calls
 *   so Mendix PAT tokens and paths are never passed through a command shell (SEC-09).
 * - Enforces HTTPS-only redirect validation (`maxRedirects = 5`) on Maven Central
 *   driver-bundle downloads (SEC-10).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const https = require('https');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { toolsRootDir, PASS, WARN, NOTICE, INFO, ask, isBack } = require('./cli-prompt');
const { findMpr, removeSourceModuleFromMpr } = require('./mendix-model');
const { execMxcliSync } = require('./mxcli-manager');

const MENDITECT_MARKETPLACE_MODULES = {
  MtaPluginModule: {
    id: '214717',
    moduleName: 'MtaPluginModule',
    displayName: 'MTA App under test Plugin',
    fileName: 'MtaPluginModule.mxmodule',
    infoFileName: 'MtaPluginModule_AppStoreInfo.json',
    requiredFor: 'all',
    role: 'MTAPluginUser'
  },
  MenditectMxFrontendTestKit: {
    id: '206637',
    moduleName: 'MenditectMxFrontendTestKit',
    displayName: 'Menditect Mx Frontend TestKit',
    fileName: 'MenditectMxFrontendTestKit.mxmodule',
    infoFileName: 'MenditectMxFrontendTestKit_AppStoreInfo.json',
    requiredFor: 'paid',
    role: 'MxFrontendTestKitUser'
  },
  MenditectPlaywrightConnector: {
    id: '214764',
    moduleName: 'MenditectPlaywrightConnector',
    displayName: 'Menditect Playwright Connector',
    fileName: 'MenditectPlaywrightConnector.mxmodule',
    infoFileName: 'MenditectPlaywrightConnector_AppStoreInfo.json',
    requiredFor: 'paid',
    role: 'PlaywrightConnectorUser',
    hasDriverBundle: true
  },
  MenditectMtaCommons: {
    id: '254123',
    moduleName: 'MenditectMtaCommons',
    displayName: 'Menditect MTA Commons',
    fileName: 'MenditectMtaCommons.mxmodule',
    infoFileName: 'MenditectMtaCommons_AppStoreInfo.json',
    requiredFor: 'paid',
    role: 'MtaCommonsUser'
  },
  MenditectMtaAgenticToolsSkills: {
    id: '305457',
    moduleName: 'MenditectMtaAgenticToolsSkills',
    displayName: 'MenditectMtaAgenticToolsSkills',
    fileName: 'MenditectMtaAgenticToolsSkills.mxmodule',
    infoFileName: 'MenditectMtaAgenticToolsSkills_AppStoreInfo.json',
    requiredFor: 'mendix_project',
    role: null
  }
};

function isPaidMtaServerUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const cleaned = url.trim().toLowerCase();
  if (!cleaned) return false;
  if (cleaned.includes('services.menditect.com')) return false;
  return true;
}

function readZipEntriesFromBuffer(buf) {
  const entries = new Map();
  if (!buf || buf.length < 22) return entries;
  try {
    let eocdPos = -1;
    const minPos = Math.max(0, buf.length - 65557);
    for (let i = buf.length - 22; i >= minPos; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) return entries;
    const cdCount = buf.readUInt16LE(eocdPos + 10);
    const cdOffset = buf.readUInt32LE(eocdPos + 16);
    let pos = cdOffset;
    for (let i = 0; i < cdCount && pos + 46 <= buf.length; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) break;
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const localHeaderOffset = buf.readUInt32LE(pos + 42);
      const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
      entries.set(name, { method, compSize, localHeaderOffset });
      pos += 46 + nameLen + extraLen + commentLen;
    }
  } catch (e) {}
  return entries;
}

function extractZipEntryFromBuffer(buf, entry) {
  if (!entry || entry.localHeaderOffset + 30 > buf.length) return null;
  try {
    const lho = entry.localHeaderOffset;
    if (buf.readUInt32LE(lho) !== 0x04034b50) return null;
    const nameLen = buf.readUInt16LE(lho + 26);
    const extraLen = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + nameLen + extraLen;
    const compData = buf.subarray(dataStart, dataStart + entry.compSize);
    if (entry.method === 0) {
      return Buffer.from(compData);
    } else if (entry.method === 8) {
      return zlib.inflateRawSync(compData);
    }
  } catch (e) {}
  return null;
}

const mxmoduleVersionCache = new Map();

function extractVersionFromMxModule(mxmodulePath) {
  if (!mxmodulePath || !fs.existsSync(mxmodulePath)) return null;
  let cacheKey = '';
  try {
    const st = fs.statSync(mxmodulePath);
    cacheKey = `${path.resolve(mxmodulePath)}:${st.mtimeMs}:${st.size}`;
    if (mxmoduleVersionCache.has(cacheKey)) {
      return mxmoduleVersionCache.get(cacheKey);
    }
  } catch (e) {}

  try {
    const buf = fs.readFileSync(mxmodulePath);
    const entries = readZipEntriesFromBuffer(buf);
    const manifestEntry = entries.get('manifest.json');
    if (manifestEntry) {
      const manifestBuf = extractZipEntryFromBuffer(buf, manifestEntry);
      if (manifestBuf) {
        try {
          const manifestJson = JSON.parse(manifestBuf.toString('utf8'));
          if (manifestJson && manifestJson.package && manifestJson.package.version) {
            const ver = String(manifestJson.package.version).trim();
            if (cacheKey) mxmoduleVersionCache.set(cacheKey, ver);
            return ver;
          }
        } catch (e) {}
      }
    }
    for (const [name] of entries.entries()) {
      const m = name.match(/^userlib\/(?:mta-plugin|menditect-[a-z-]+)-([0-9]+\.[0-9]+\.[0-9]+)\.jar$/i);
      if (m) {
        if (cacheKey) mxmoduleVersionCache.set(cacheKey, m[1]);
        return m[1];
      }
    }
  } catch (e) {}
  return null;
}

function syncAndVerifyMaiaSkills(projectDir, mxmodulePath = '', fallbackSkillsDir = '') {
  if (!projectDir || !fs.existsSync(projectDir)) {
    return { success: false, error: 'Project directory does not exist' };
  }
  const targetSkillsDir = path.join(projectDir, 'skillssource', '_modules', 'menditectmtaagentictoolsskills');
  if (!fs.existsSync(targetSkillsDir)) {
    fs.mkdirSync(targetSkillsDir, { recursive: true });
  }
  const legacySkillsDir = path.join(projectDir, 'skillssource', '_modules', 'menditect_agentictestskills');
  if (fs.existsSync(legacySkillsDir)) {
    try { fs.rmSync(legacySkillsDir, { recursive: true, force: true }); } catch (e) {}
  }

  const effectiveMxModule = mxmodulePath || path.join(projectDir, 'modules', 'MenditectMtaAgenticToolsSkills.mxmodule');
  let extractedCount = 0;

  if (fs.existsSync(effectiveMxModule)) {
    try {
      const buf = fs.readFileSync(effectiveMxModule);
      const entries = readZipEntriesFromBuffer(buf);
      const prefixes = [
        'skillssource/_modules/menditectmtaagentictoolsskills/',
        'skillssource/_modules/menditect_agentictestskills/'
      ];
      const resolvedBaseDir = path.resolve(targetSkillsDir);
      for (const [entryName, entryMeta] of entries.entries()) {
        const normalized = entryName.replace(/\\/g, '/');
        const matchedPrefix = prefixes.find(p => normalized.startsWith(p));
        if (matchedPrefix && !normalized.endsWith('/')) {
          const relPath = normalized.slice(matchedPrefix.length);
          if (!relPath || relPath.split('/').some(seg => seg === '..' || seg === '.')) continue;
          const destPath = path.resolve(targetSkillsDir, relPath);
          if (!destPath.startsWith(resolvedBaseDir + path.sep)) continue;
          const fileBuf = extractZipEntryFromBuffer(buf, entryMeta);
          if (fileBuf) {
            const destDir = path.dirname(destPath);
            if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
            fs.writeFileSync(destPath, fileBuf);
            extractedCount++;
          }
        }
      }
    } catch (e) {}
  }

  const effectiveFallback = fallbackSkillsDir || path.join(toolsRootDir, 'skills');
  if (extractedCount === 0 && fs.existsSync(effectiveFallback)) {
    try {
      fs.cpSync(effectiveFallback, targetSkillsDir, { recursive: true });
      extractedCount = 1;
    } catch (e) {}
  }

  const expectedSkills = [
    'menditecttestabilityframework',
    'mta-build',
    'mta-install-config',
    'mta-run-analyze',
    'mta-test-design'
  ];
  const hasAgentsMd = fs.existsSync(path.join(targetSkillsDir, 'AGENTS.md'));
  const verifiedSkills = expectedSkills.filter(skill =>
    fs.existsSync(path.join(targetSkillsDir, skill, 'SKILL.md'))
  );

  // Also ensure project-level skillssource/AGENTS.md exists so Studio Pro MAIA's ModuleInstructionsApi loads the orchestrator
  const moduleAgentsPath = path.join(targetSkillsDir, 'AGENTS.md');
  const rootSkillsSourceAgentsPath = path.join(projectDir, 'skillssource', 'AGENTS.md');
  if (hasAgentsMd && !fs.existsSync(rootSkillsSourceAgentsPath)) {
    try {
      fs.copyFileSync(moduleAgentsPath, rootSkillsSourceAgentsPath);
    } catch (e) {}
  }

  return {
    success: hasAgentsMd && verifiedSkills.length === expectedSkills.length,
    targetSkillsDir,
    hasAgentsMd,
    verifiedCount: verifiedSkills.length,
    expectedCount: expectedSkills.length
  };
}

function extractPlaywrightDriverVersion(releaseNotes, mxmodulePath) {
  if (releaseNotes && typeof releaseNotes === 'string') {
    const urlMatch = releaseNotes.match(/driver-bundle\/([0-9]+\.[0-9]+\.[0-9]+)\/driver-bundle-\1\.jar/i);
    if (urlMatch && urlMatch[1]) return urlMatch[1];
    const textMatch = releaseNotes.match(/Playwright\s+Driver\s+Bundle(?:\s+Jar)?[\s\S]{0,80}?\b([0-9]+\.[0-9]+\.[0-9]+)\b/i);
    if (textMatch && textMatch[1]) return textMatch[1];
  }

  if (mxmodulePath && fs.existsSync(mxmodulePath)) {
    try {
      const outerBuf = fs.readFileSync(mxmodulePath);
      const outerEntries = readZipEntriesFromBuffer(outerBuf);
      for (const [name, entry] of outerEntries.entries()) {
        if (/^userlib\/menditect-playwright-connector-.*\.jar$/i.test(name)) {
          const innerJarBuf = extractZipEntryFromBuffer(outerBuf, entry);
          if (innerJarBuf) {
            const innerEntries = readZipEntriesFromBuffer(innerJarBuf);
            const pomEntry = innerEntries.get('META-INF/maven/com.microsoft.playwright/driver/pom.properties');
            if (pomEntry) {
              const pomBuf = extractZipEntryFromBuffer(innerJarBuf, pomEntry);
              if (pomBuf) {
                const pomText = pomBuf.toString('utf8');
                const verMatch = pomText.match(/^\s*version\s*=\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$/m);
                if (verMatch && verMatch[1]) return verMatch[1].trim();
              }
            }
          }
        }
      }
    } catch (e) {}
  }

  return null;
}

function inspectInstalledMarketplaceModules(projectDir) {
  const result = {
    modulesDir: projectDir ? path.join(projectDir, 'modules') : '',
    userlibDir: projectDir ? path.join(projectDir, 'userlib') : '',
    modules: {},
    driverBundle: {
      installed: false,
      version: null,
      fileName: null,
      filePath: null
    }
  };

  if (!projectDir || !fs.existsSync(projectDir)) return result;

  const modulesDir = path.join(projectDir, 'modules');
  for (const [key, spec] of Object.entries(MENDITECT_MARKETPLACE_MODULES)) {
    const mxmodulePath = path.join(modulesDir, spec.fileName);
    const infoPath = path.join(modulesDir, spec.infoFileName);
    const installed = fs.existsSync(mxmodulePath);
    let version = null;
    let appStoreInfo = null;

    if (fs.existsSync(infoPath)) {
      try {
        appStoreInfo = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
        if (appStoreInfo && appStoreInfo.AppStoreVersion) {
          version = String(appStoreInfo.AppStoreVersion).trim();
        }
      } catch (e) {}
    }
    if (installed && !version) {
      version = extractVersionFromMxModule(mxmodulePath) || 'Installed';
    }

    result.modules[key] = {
      ...spec,
      installed,
      version,
      mxmodulePath,
      infoPath,
      appStoreInfo
    };
  }

  const userlibDir = path.join(projectDir, 'userlib');
  if (fs.existsSync(userlibDir)) {
    try {
      const files = fs.readdirSync(userlibDir);
      for (const f of files) {
        const m = f.match(/^driver-bundle-([0-9]+\.[0-9]+\.[0-9]+)\.jar$/i);
        if (m) {
          result.driverBundle = {
            installed: true,
            version: m[1],
            fileName: f,
            filePath: path.join(userlibDir, f)
          };
          break;
        }
      }
    } catch (e) {}
  }

  return result;
}

function compareSemverDesc(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function isMendixVersionCompatible(minSupported, projectMendixVersion) {
  if (!minSupported || !projectMendixVersion) return true;
  const pMin = String(minSupported).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pProj = String(projectMendixVersion).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  if (pMin[0] !== pProj[0]) return false;
  for (let i = 0; i < Math.max(pMin.length, pProj.length); i++) {
    const a = pProj[i] || 0;
    const b = pMin[i] || 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
}

let mxcliAuthStatusCache = { bin: '', authed: false, timestamp: 0 };
const marketplaceVersionsCache = new Map();

function checkMxcliAuthStatus(mxcliBin) {
  if (!mxcliBin) return false;
  if (
    mxcliAuthStatusCache.bin === mxcliBin &&
    Date.now() - mxcliAuthStatusCache.timestamp < 60000
  ) {
    return mxcliAuthStatusCache.authed;
  }
  try {
    execMxcliSync(mxcliBin, ['auth', 'status'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
      env: { ...process.env }
    });
    mxcliAuthStatusCache = { bin: mxcliBin, authed: true, timestamp: Date.now() };
    return true;
  } catch (e) {
    mxcliAuthStatusCache = { bin: mxcliBin, authed: false, timestamp: Date.now() };
    return false;
  }
}

async function ensureMxcliAuth(mxcliBin, askFn = null) {
  if (!mxcliBin) return false;
  if (checkMxcliAuthStatus(mxcliBin)) return true;

  const envPat = process.env.MENDIX_PAT || process.env.MXCLI_PAT || '';
  if (envPat) {
    try {
      execMxcliSync(mxcliBin, ['auth', 'login', '--token', envPat.trim()], {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15000
      });
      mxcliAuthStatusCache = { bin: mxcliBin, authed: false, timestamp: 0 };
      if (checkMxcliAuthStatus(mxcliBin)) return true;
    } catch (e) {}
  }

  if (!askFn && !process.stdin.isTTY) {
    return false;
  }

  console.log(`\n${NOTICE} Mendix Marketplace Authentication (PAT):`);
  console.log('  • What token this is: A Mendix Developer Portal Personal Access Token (PAT).');
  console.log('    (NOTE: This is your Mendix account token, NOT a Menditect MTA token).');
  console.log('  • How to create: Go to https://user-settings.mendix.com/ -> Personal Access Tokens');
  console.log('    Create a token and check scope: mx:marketplace-content:read (Marketplace read access).');
  console.log('  • Why this is needed: Studio Pro uses interactive desktop browser SSO which standalone');
  console.log('    CLI tools cannot access. mxcli uses this PAT to query version compatibility');
  console.log('    and download required .mxmodule packages (MtaPluginModule, MenditectMtaAgenticToolsSkills,');
  console.log('    Frontend TestKit, and Playwright Connector) directly into your app\'s modules/ folder.');
  console.log('  • 🔒 Where it is saved:');
  console.log('    - Global CLI credential store: ~/.mxcli/auth.json (mode 0600, user-only permissions)');
  console.log('    - Workspace configuration: .env (MENDIX_PAT=...)');
  console.log('    Once provided, you will not be asked again on this machine.');
  console.log('  • Optional / Manual Alternative: Press Enter to SKIP.');
  console.log('    If skipped, you can download the modules directly in Studio Pro using the Marketplace pane.\n');

  const promptFunc = askFn || ((q, def) => ask(q, def, { allowBack: false }));
  const pat = await promptFunc('Enter your Mendix Personal Access Token (PAT) (or press Enter to skip Marketplace download)', '');
  if (!pat || isBack(pat) || !pat.trim()) {
    return false;
  }

  try {
    execMxcliSync(mxcliBin, ['auth', 'login', '--token', pat.trim()], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15000
    });
    process.env.MENDIX_PAT = pat.trim();
    mxcliAuthStatusCache = { bin: mxcliBin, authed: true, timestamp: Date.now() };
    console.log(`${PASS} Authenticated mxcli with Mendix Marketplace (stored in ~/.mxcli/auth.json and .env).`);
    return true;
  } catch (err) {
    console.warn(`${WARN} Failed to authenticate mxcli with provided PAT: ${err.message}`);
    return false;
  }
}

function parseMarketplaceVersionsOutput(out, cleanMxVer) {
  const major = cleanMxVer.split('.')[0] || '11';
  const parsed = JSON.parse(out);
  const list = Array.isArray(parsed) ? parsed : (parsed.versions || parsed.items || parsed.data || []);
  if (!Array.isArray(list) || list.length === 0) return null;

  const normalized = list.map(item => {
    const ver = String(item.version || item.Version || item.versionNumber || item.number || '').trim();
    const minMx = String(item.minSupportedMendixVersion || item.MinSupportedMendixVersion || item.mendixVersion || item.frameworkVersion || '').trim();
    const releaseNotes = item.releaseNotes || item.ReleaseNotes || item.notes || '';
    const versionGuid = item.guid || item.Guid || item.versionGuid || item.VersionGuid || item.id || item.uuid || '';
    const appStoreGuid = item.appStoreGuid || item.AppStoreGuid || item.packageGuid || versionGuid;
    return {
      version: ver,
      minSupportedMendixVersion: minMx,
      releaseNotes,
      versionGuid,
      appStoreGuid,
      raw: item
    };
  }).filter(v => v.version);

  let candidates = normalized.filter(v => {
    const verMajor = v.version.split('.')[0];
    if (verMajor !== major) return false;
    if (v.minSupportedMendixVersion && !isMendixVersionCompatible(v.minSupportedMendixVersion, cleanMxVer)) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) {
    candidates = normalized.filter(v => v.version.split('.')[0] === major);
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => compareSemverDesc(a.version, b.version));
  return candidates[0];
}

function resolveCompatibleModuleVersion(packageId, mendixVersion, mxcliBin) {
  if (!mxcliBin || !packageId) return null;
  const cleanMxVer = (mendixVersion || '11.0.0').trim();
  const cacheKey = `${packageId}:${cleanMxVer}`;
  const cached = marketplaceVersionsCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < 300000) {
    return cached.value;
  }

  try {
    const out = execMxcliSync(mxcliBin, ['marketplace', 'versions', String(packageId), '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 25000,
      env: { ...process.env }
    });
    const best = parseMarketplaceVersionsOutput(out, cleanMxVer);
    if (best) {
      marketplaceVersionsCache.set(cacheKey, { value: best, timestamp: Date.now() });
    }
    return best;
  } catch (e) {
    return null;
  }
}

function resolveCompatibleModuleVersionAsync(packageId, mendixVersion, mxcliBin) {
  if (!mxcliBin || !packageId) return Promise.resolve(null);
  const cleanMxVer = (mendixVersion || '11.0.0').trim();
  const cacheKey = `${packageId}:${cleanMxVer}`;
  const cached = marketplaceVersionsCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < 300000) {
    return Promise.resolve(cached.value);
  }

  return new Promise(resolve => {
    execFile(
      mxcliBin,
      ['marketplace', 'versions', String(packageId), '--json'],
      {
        encoding: 'utf8',
        timeout: 25000,
        windowsHide: true,
        env: { ...process.env }
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        try {
          const best = parseMarketplaceVersionsOutput(stdout, cleanMxVer);
          if (best) {
            marketplaceVersionsCache.set(cacheKey, { value: best, timestamp: Date.now() });
          }
          resolve(best);
        } catch (e) {
          resolve(null);
        }
      }
    );
  });
}

function isAllowedDownloadRedirectUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    return (
      h === 'repo1.maven.org' ||
      h.endsWith('.maven.org') ||
      h === 'github.com' ||
      h.endsWith('.github.com') ||
      h.endsWith('.githubusercontent.com') ||
      h === 'mendix.com' ||
      h.endsWith('.mendix.com')
    );
  } catch (e) {
    return false;
  }
}

function downloadBinaryFile(url, destPath, redirectsRemaining = 5) {
  return new Promise((resolve, reject) => {
    if (!isAllowedDownloadRedirectUrl(url)) {
      return reject(new Error(`Blocked download from untrusted or non-HTTPS URL: ${url}`));
    }
    const options = { headers: { 'User-Agent': 'Menditect-Workspace-Setup' } };
    https.get(url, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirectsRemaining <= 0) {
          return reject(new Error(`Too many redirects while downloading ${url}`));
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        return downloadBinaryFile(nextUrl, destPath, redirectsRemaining - 1).then(resolve).catch(reject);
      }
      if (res.statusCode >= 400) {
        return reject(new Error(`HTTP ${res.statusCode} when downloading ${url}`));
      }
      const dir = path.dirname(destPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const file = fs.createWriteStream(destPath);
      res.pipe(file);
      file.on('finish', () => {
        file.close(() => resolve(destPath));
      });
    }).on('error', (err) => {
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (e) {}
      reject(err);
    });
  });
}

async function ensurePlaywrightDriverBundle(projectDir, releaseNotes = '', mxmodulePath = '') {
  if (!projectDir || !fs.existsSync(projectDir)) {
    return { success: false, error: 'Project directory does not exist' };
  }

  const effectiveMxModule = mxmodulePath || path.join(projectDir, 'modules', 'MenditectPlaywrightConnector.mxmodule');
  const requiredVersion = extractPlaywrightDriverVersion(releaseNotes, effectiveMxModule);
  if (!requiredVersion) {
    return { success: false, error: 'Could not determine required Playwright driver-bundle version' };
  }

  const userlibDir = path.join(projectDir, 'userlib');
  if (!fs.existsSync(userlibDir)) {
    fs.mkdirSync(userlibDir, { recursive: true });
  }

  const targetFileName = `driver-bundle-${requiredVersion}.jar`;
  const targetFilePath = path.join(userlibDir, targetFileName);

  try {
    const existingFiles = fs.readdirSync(userlibDir);
    for (const f of existingFiles) {
      if (/^driver-bundle-.*\.jar/i.test(f) && f !== targetFileName) {
        try {
          fs.unlinkSync(path.join(userlibDir, f));
          console.log(`  Removed outdated Playwright driver bundle: userlib/${f}`);
        } catch (e) {}
      }
    }
  } catch (e) {}

  if (fs.existsSync(targetFilePath)) {
    return { success: true, version: requiredVersion, filePath: targetFilePath, alreadyInstalled: true };
  }

  const mavenUrl = `https://repo1.maven.org/maven2/com/microsoft/playwright/driver-bundle/${requiredVersion}/${targetFileName}`;
  console.log(`  Downloading Playwright Driver Bundle (${targetFileName}) from Maven Central...`);
  try {
    await downloadBinaryFile(mavenUrl, targetFilePath);
    console.log(`  ${PASS} Installed Playwright Driver Bundle at userlib/${targetFileName}`);
    return { success: true, version: requiredVersion, filePath: targetFilePath, alreadyInstalled: false };
  } catch (err) {
    console.warn(`  ${WARN} Failed to download ${mavenUrl}: ${err.message}`);
    return { success: false, version: requiredVersion, error: err.message };
  }
}

async function installMxModuleFromMarketplace(modSpec, projectDir, mendixVersion, mxcliBin, options = {}) {
  if (!modSpec || !projectDir || !mxcliBin) {
    return { success: false, error: 'Missing required arguments' };
  }

  const resolved = options.resolvedVersion || resolveCompatibleModuleVersion(modSpec.id, mendixVersion, mxcliBin);
  if (!resolved || !resolved.version) {
    return {
      success: false,
      error: `Could not resolve a compatible version of ${modSpec.moduleName} (${modSpec.id}) for Mendix ${mendixVersion}`
    };
  }

  const modulesDir = path.join(projectDir, 'modules');
  if (!fs.existsSync(modulesDir)) {
    fs.mkdirSync(modulesDir, { recursive: true });
  }

  if (modSpec.moduleName === 'MenditectMtaAgenticToolsSkills') {
    const mprPath = options.mprPath || findMpr(projectDir);
    if (mprPath && fs.existsSync(mprPath)) {
      removeSourceModuleFromMpr(mprPath, 'Menditect_AgenticTestSkills', mxcliBin);
      removeSourceModuleFromMpr(mprPath, 'MenditectMtaAgenticToolsSkills', mxcliBin);
    }
    for (const legacyFile of ['Menditect_AgenticTestSkills.mxmodule', 'Menditect_AgenticTestSkills_AppStoreInfo.json', 'Menditect_AgenticTestSkills.mpk']) {
      const legacyPath = path.join(modulesDir, legacyFile);
      if (fs.existsSync(legacyPath)) {
        try { fs.unlinkSync(legacyPath); } catch (e) {}
      }
    }
  }

  const tmpDownloadPath = path.join(os.tmpdir(), `${modSpec.moduleName}-${resolved.version}-${crypto.randomUUID()}.mpk`);
  try {
    console.log(`  Downloading ${modSpec.moduleName} v${resolved.version} (Marketplace ID ${modSpec.id})...`);
    execMxcliSync(
      mxcliBin,
      ['marketplace', 'download', String(modSpec.id), '--version', String(resolved.version), '-o', tmpDownloadPath],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120000,
        env: { ...process.env }
      }
    );

    if (!fs.existsSync(tmpDownloadPath)) {
      throw new Error('Download command completed but output file was not created');
    }

    const targetMxModulePath = path.join(modulesDir, modSpec.fileName);
    const downloadedBuf = fs.readFileSync(tmpDownloadPath);
    const zipEntries = readZipEntriesFromBuffer(downloadedBuf);

    let innerMxModuleEntry = null;
    let innerAppStoreInfoEntry = null;
    for (const [entryName, entryMeta] of zipEntries.entries()) {
      if (entryName.toLowerCase().endsWith('.mxmodule')) {
        innerMxModuleEntry = entryMeta;
      } else if (entryName.toLowerCase().endsWith('_appstoreinfo.json')) {
        innerAppStoreInfoEntry = entryMeta;
      }
    }

    if (innerMxModuleEntry) {
      const extractedMxModule = extractZipEntryFromBuffer(downloadedBuf, innerMxModuleEntry);
      if (!extractedMxModule) {
        throw new Error(`Failed to extract ${modSpec.fileName} from downloaded package`);
      }
      fs.writeFileSync(targetMxModulePath, extractedMxModule);
    } else {
      fs.copyFileSync(tmpDownloadPath, targetMxModulePath);
    }

    const targetInfoPath = path.join(modulesDir, modSpec.infoFileName);
    let infoObj = {
      AppStoreGuid: resolved.appStoreGuid || resolved.versionGuid || '',
      AppStoreVersionGuid: resolved.versionGuid || resolved.appStoreGuid || '',
      AppStoreVersion: resolved.version,
      AppStorePackageId: String(modSpec.id)
    };

    if (innerAppStoreInfoEntry) {
      const extractedInfo = extractZipEntryFromBuffer(downloadedBuf, innerAppStoreInfoEntry);
      if (extractedInfo) {
        try {
          const parsedInfo = JSON.parse(extractedInfo.toString('utf8'));
          infoObj = { ...infoObj, ...parsedInfo, AppStoreVersion: resolved.version, AppStorePackageId: String(modSpec.id) };
        } catch (e) {}
      }
    } else if (fs.existsSync(targetInfoPath)) {
      try {
        const existingInfo = JSON.parse(fs.readFileSync(targetInfoPath, 'utf8'));
        infoObj = {
          AppStoreGuid: resolved.appStoreGuid || existingInfo.AppStoreGuid || '',
          AppStoreVersionGuid: resolved.versionGuid || existingInfo.AppStoreVersionGuid || '',
          AppStoreVersion: resolved.version,
          AppStorePackageId: String(modSpec.id)
        };
      } catch (e) {}
    }

    fs.writeFileSync(targetInfoPath, JSON.stringify(infoObj), 'utf8');

    if (modSpec.moduleName === 'MtaPluginModule') {
      const userlibDir = path.join(projectDir, 'userlib');
      if (fs.existsSync(userlibDir)) {
        try {
          for (const f of fs.readdirSync(userlibDir)) {
            if (/^mta-plugin-.*\.jar/i.test(f)) {
              try { fs.unlinkSync(path.join(userlibDir, f)); } catch (e) {}
            }
          }
        } catch (e) {}
      }
    }

    console.log(`  ${PASS} Installed ${modSpec.fileName} (v${resolved.version}) in modules/`);

    if (modSpec.moduleName === 'MenditectMtaAgenticToolsSkills') {
      const syncRes = syncAndVerifyMaiaSkills(projectDir, targetMxModulePath, path.join(toolsRootDir, 'skills'));
      if (syncRes.success) {
        console.log(`  ${PASS} Synchronized & verified MAIA skills in ${path.relative(projectDir, syncRes.targetSkillsDir)} (${syncRes.verifiedCount}/${syncRes.expectedCount} skills + AGENTS.md)`);
      }
    }

    let driverBundleResult = null;
    if (modSpec.hasDriverBundle) {
      driverBundleResult = await ensurePlaywrightDriverBundle(projectDir, resolved.releaseNotes, targetMxModulePath);
    }

    return {
      success: true,
      version: resolved.version,
      releaseNotes: resolved.releaseNotes,
      mxmodulePath: targetMxModulePath,
      driverBundleResult
    };
  } catch (err) {
    console.warn(`  ${WARN} Failed to install ${modSpec.moduleName}: ${err.message}`);
    return { success: false, error: err.message };
  } finally {
    try {
      if (fs.existsSync(tmpDownloadPath)) fs.unlinkSync(tmpDownloadPath);
    } catch (e) {}
  }
}

function removePaidMarketplaceModulesAndDrivers(projectDir, mprPath, mxcliBin) {
  if (!projectDir || !fs.existsSync(projectDir)) return 0;
  const paidSpecs = [
    MENDITECT_MARKETPLACE_MODULES.MenditectMxFrontendTestKit,
    MENDITECT_MARKETPLACE_MODULES.MenditectPlaywrightConnector,
    MENDITECT_MARKETPLACE_MODULES.MenditectMtaCommons
  ];
  const modulesDir = path.join(projectDir, 'modules');
  let removedCount = 0;

  for (const spec of paidSpecs) {
    let removedThisMod = false;
    if (fs.existsSync(modulesDir)) {
      for (const fName of [spec.fileName, spec.infoFileName]) {
        const fp = path.join(modulesDir, fName);
        if (fs.existsSync(fp)) {
          try {
            fs.unlinkSync(fp);
            removedThisMod = true;
          } catch (e) {}
        }
      }
    }
    if (mprPath && fs.existsSync(mprPath)) {
      const remSource = removeSourceModuleFromMpr(mprPath, spec.moduleName, mxcliBin);
      if (remSource && remSource.removed) {
        removedThisMod = true;
      }
    }
    if (removedThisMod) {
      console.log(`  ${PASS} Removed paid-only module ${spec.displayName} (${spec.fileName}) from project.`);
      removedCount++;
    }
  }

  const userlibDir = path.join(projectDir, 'userlib');
  if (fs.existsSync(userlibDir)) {
    try {
      for (const f of fs.readdirSync(userlibDir)) {
        if (/^driver-bundle-.*\.jar$/i.test(f)) {
          try {
            fs.unlinkSync(path.join(userlibDir, f));
            console.log(`  ${PASS} Removed Playwright Driver Bundle (${f}) from userlib/.`);
            removedCount++;
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  const trackingFile = path.join(projectDir, 'mta', 'mta-output', '.installed-modules.json');
  if (fs.existsSync(trackingFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(trackingFile, 'utf8'));
      let changed = false;
      for (const spec of paidSpecs) {
        if (parsed && spec.moduleName in parsed) {
          delete parsed[spec.moduleName];
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(trackingFile, JSON.stringify(parsed, null, 2), 'utf8');
      }
    } catch (e) {}
  }

  return removedCount;
}

async function syncProjectMarketplaceModules(state, askFn, mxcliBin, options = {}) {
  if (!state.projectDir || !fs.existsSync(state.projectDir) || !state.mprPath || !fs.existsSync(state.mprPath)) {
    return { success: false, updatedCount: 0 };
  }
  const installedInfo = inspectInstalledMarketplaceModules(state.projectDir);
  const mxVer = state.detectedVersion || '11.0.0';
  let modulesUpdatedCount = 0;

  const isPaid = (state.licenseTier === 'paid_enterprise') || isPaidMtaServerUrl(state.mtaUrl);
  if (!isPaid) {
    modulesUpdatedCount += removePaidMarketplaceModulesAndDrivers(state.projectDir, state.mprPath, mxcliBin);
  }

  const authed = await ensureMxcliAuth(mxcliBin, askFn || ask);
  if (!authed) {
    console.warn(`  ${WARN} Skipping automated module updates from Mendix Marketplace (PAT not provided). Run "npm run update:modules" anytime.`);
    return { success: modulesUpdatedCount > 0, updatedCount: modulesUpdatedCount };
  }

  const modsToCheck = [MENDITECT_MARKETPLACE_MODULES.MtaPluginModule];

  if (isPaid) {
    modsToCheck.push(
      MENDITECT_MARKETPLACE_MODULES.MenditectMxFrontendTestKit,
      MENDITECT_MARKETPLACE_MODULES.MenditectPlaywrightConnector,
      MENDITECT_MARKETPLACE_MODULES.MenditectMtaCommons
    );
  }

  console.log(`\nChecking Menditect Marketplace module versions for Mendix ${mxVer}...`);
  let playwrightReleaseNotes = '';
  const resolvedRemoteList = await Promise.all(
    modsToCheck.map(spec => resolveCompatibleModuleVersionAsync(spec.id, mxVer, mxcliBin))
  );
  for (let idx = 0; idx < modsToCheck.length; idx++) {
    const spec = modsToCheck[idx];
    const locInfo = installedInfo.modules[spec.moduleName] || {};
    const resolvedRemote = resolvedRemoteList[idx] || resolveCompatibleModuleVersion(spec.id, mxVer, mxcliBin);
    if (!resolvedRemote || !resolvedRemote.version) continue;
    if (spec.hasDriverBundle && resolvedRemote.releaseNotes) {
      playwrightReleaseNotes = resolvedRemote.releaseNotes;
    }
    const isOutdated = !locInfo.installed || locInfo.version !== resolvedRemote.version;
    if (isOutdated) {
      const actionLabel = !locInfo.installed ? 'Installing missing' : `Updating ${locInfo.version ? `v${locInfo.version}` : 'installed'} -> v${resolvedRemote.version} for`;
      console.log(`  ${INFO} ${actionLabel} ${spec.displayName} (${spec.fileName})...`);
      await installMxModuleFromMarketplace(spec, state.projectDir, mxVer, mxcliBin, { resolvedVersion: resolvedRemote });
      modulesUpdatedCount++;
    } else {
      console.log(`  ${PASS} ${spec.fileName} is up to date (v${locInfo.version}).`);
    }
  }

  const refreshedAfterSync = inspectInstalledMarketplaceModules(state.projectDir);
  if (isPaid && (modsToCheck.some(m => m.hasDriverBundle) || refreshedAfterSync.modules.MenditectPlaywrightConnector?.installed)) {
    const connectorPath = refreshedAfterSync.modules.MenditectPlaywrightConnector?.mxmodulePath || '';
    const bundleRes = await ensurePlaywrightDriverBundle(state.projectDir, playwrightReleaseNotes, connectorPath);
    if (bundleRes.success && bundleRes.alreadyInstalled) {
      console.log(`  ${PASS} Playwright Driver Bundle (driver-bundle-${bundleRes.version}.jar) is up to date in userlib/.`);
    } else if (bundleRes.success && !bundleRes.alreadyInstalled) {
      modulesUpdatedCount++;
    }
  }

  return { success: true, updatedCount: modulesUpdatedCount };
}

module.exports = {
  MENDITECT_MARKETPLACE_MODULES,
  readZipEntriesFromBuffer,
  extractZipEntryFromBuffer,
  extractVersionFromMxModule,
  extractPlaywrightDriverVersion,
  inspectInstalledMarketplaceModules,
  isPaidMtaServerUrl,
  compareSemverDesc,
  isMendixVersionCompatible,
  checkMxcliAuthStatus,
  ensureMxcliAuth,
  resolveCompatibleModuleVersion,
  isAllowedDownloadRedirectUrl,
  downloadBinaryFile,
  ensurePlaywrightDriverBundle,
  installMxModuleFromMarketplace,
  removePaidMarketplaceModulesAndDrivers,
  syncProjectMarketplaceModules,
  syncAndVerifyMaiaSkills
};
