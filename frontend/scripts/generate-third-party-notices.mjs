#!/usr/bin/env node
/**
 * Generate the third-party notices bundled with the frontend build.
 *
 * Usage (after `npm ci`):
 *   node scripts/generate-third-party-notices.mjs
 *
 * Outputs:
 *   public/LICENSE.txt
 *   public/THIRD_PARTY_NOTICES.txt
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(frontendDir, '..');
const publicDir = path.join(frontendDir, 'public');
const lockPath = path.join(frontendDir, 'package-lock.json');

const AGPL_PACKAGES = new Set([
  '@applemusic-like-lyrics/core',
  '@applemusic-like-lyrics/react',
  '@applemusic-like-lyrics/react-full',
]);

const FALLBACK_LICENSES = {
  '@lit-labs/ssr-dom-shim': `BSD 3-Clause License

Copyright (c) 2017 Google LLC. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  '@pixi/colord': `MIT License

Copyright (c) 2020 Vlad Shilov <omgovich@ya.ru>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  'figma-squircle': `MIT License

Copyright (c) 2021 Tien Pham

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function findLicenseFile(packageDir) {
  const entries = fs
    .readdirSync(packageDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  const preferred = entries.filter((name) => /^(licen[cs]e|copying)/i.test(name));
  return preferred[0] || null;
}

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').trim();
}

const lock = readJson(lockPath);
const packages = [];

for (const [key, meta] of Object.entries(lock.packages || {})) {
  if (!key || !key.startsWith('node_modules/')) continue;
  if (meta.link || meta.dev || meta.devOptional) continue;

  const packageDir = path.join(frontendDir, key);
  const packageJsonPath = path.join(packageDir, 'package.json');
  if (!fs.existsSync(packageJsonPath)) continue;

  const pkg = readJson(packageJsonPath);
  const name = pkg.name || key.replace(/^node_modules\//, '');
  const version = pkg.version || meta.version || '';
  const license = meta.license || pkg.license || 'UNKNOWN';
  const repository =
    typeof pkg.repository === 'string'
      ? pkg.repository
      : pkg.repository?.url
        ? pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
        : '';

  let text = '';
  if (AGPL_PACKAGES.has(name) || license === 'AGPL-3.0-only') {
    text = 'This package is licensed under the GNU Affero General Public License v3.0 only.\nSee LICENSE.txt (included alongside this file) for the full license text.';
  } else {
    const licenseFile = findLicenseFile(packageDir);
    if (licenseFile) {
      text = normalizeText(fs.readFileSync(path.join(packageDir, licenseFile), 'utf8'));
    } else if (FALLBACK_LICENSES[name]) {
      text = normalizeText(FALLBACK_LICENSES[name]);
    } else {
      text = `License: ${license}\nSee the package metadata for details.`;
    }
  }

  packages.push({ key, name, version, license, repository, text });
}

packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

fs.mkdirSync(publicDir, { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(publicDir, 'LICENSE.txt'));

const lines = [];
lines.push('Class Song Request — Third-Party Notices');
lines.push('=========================================');
lines.push('');
lines.push('Project: Class Song Request');
lines.push('Copyright (C) 2026 Si-Jiu');
lines.push('Project license: GNU Affero General Public License v3.0 only (AGPL-3.0-only)');
lines.push('Project source: https://github.com/Si-Jiu/class-song-request');
lines.push('Full project license text: LICENSE.txt (included alongside this file)');
lines.push('');
lines.push('Adapted source code notices:');
lines.push('- WXRIW/Lyricify-Lyrics-Helper (Apache-2.0)');
lines.push('  Copyright 2023 XY Wang, WXRIW');
lines.push('  Source: https://github.com/WXRIW/Lyricify-Lyrics-Helper');
lines.push('  The QQ Music QRC decryption and multi-format lyrics parsing logic in the backend');
lines.push('  was ported/adapted to Python; see backend source file headers and LICENSES/Apache-2.0.txt.');
lines.push('- Apple Music Like Lyrics (AMLL) packages (AGPL-3.0-only)');
lines.push('  Source: https://github.com/amll-dev/applemusic-like-lyrics');
lines.push('');
lines.push('Bundled frontend dependencies:');
for (const pkg of packages) {
  lines.push(`- ${pkg.name}@${pkg.version} — ${pkg.license}`);
}
lines.push('');
lines.push('================================================================================');
lines.push('FULL LICENSE TEXTS AND COPYRIGHT NOTICES');
lines.push('================================================================================');
lines.push('');
for (const pkg of packages) {
  lines.push('--------------------------------------------------------------------------------');
  lines.push(`${pkg.name}@${pkg.version} — ${pkg.license}`);
  if (pkg.repository) lines.push(`Source: ${pkg.repository}`);
  lines.push('--------------------------------------------------------------------------------');
  lines.push(pkg.text);
  lines.push('');
}

const outputPath = path.join(publicDir, 'THIRD_PARTY_NOTICES.txt');
fs.writeFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`Wrote ${path.relative(repoRoot, outputPath)} (${packages.length} packages)`);
