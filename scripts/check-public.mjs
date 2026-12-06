import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const files = execFileSync('git', ['ls-files', '--cached', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
if (!files.length) throw new Error('Stage the public source before running this check.');
const privatePath = /(^|\/)(?:node_modules|recordings|logs|dist|coverage|test-results|playwright-report|\.cache|private|backups|deployment)(\/|$)|(^|\/)(?:config\.json|hub\.config\.json|auth\.json|hub-secrets\.json|update-info\.json|credentials-store\.json|installation\.json|migration-info\.json|original-config\.json|HomeCameraHubCredentials|helper\.sha256|hub-url\.txt|root-fingerprint\.txt|VALIDATION\.md|\.env(?:\..*)?|credentials[^/]*\.json|client_secret[^/]*\.json|service-account[^/]*\.json)$|\.(?:pem|key|p12|pfx|crt|cer|plist|mobileconfig|mp4|m3u8|zip|jpe?g|png|webp)$/i;
const secretPatterns = [/"private_key"\s*:\s*"-----BEGIN/, /"(?:refresh_token|refreshToken|client_secret|clientSecret|accessCode)"\s*:\s*"[A-Za-z\d_+\/=-]{24,}"/, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\r\n]+[A-Za-z\d+/=]{20}/, /\bgh[pousr]_[A-Za-z\d]{30,}\b/, /\bGOCSPX-[A-Za-z\d_-]{20,}\b/, /\bAIza[A-Za-z\d_-]{30,}\b/, /\/(?:Users|home)\/[a-z\d._-]+\//i];
const failures = [];
const publicIcons = new Set(['public/icons/apple-touch-icon.png', 'public/icons/icon-192.png', 'public/icons/icon-512.png']);
for (const file of files) {
  if (publicIcons.has(file)) continue; // Explicit, source-created app icons only.
  if (privatePath.test(file)) { failures.push(`${file}: private/generated file is tracked`); continue; }
  let body;
  try { body = await readFile(file, 'utf8'); } catch { continue; }
  if (secretPatterns.some(pattern => pattern.test(body))) failures.push(`${file}: possible secret or user-specific absolute path`);
}
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
else console.log(`PASS: ${files.length} tracked files checked for private/generated paths and recognizable credentials. Review is still required before publishing.`);
