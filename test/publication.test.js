import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { projectDirectory } from '../src/config.js';

test('Git ignores deployment credentials, footage, generated certificates and browser artifacts', () => {
  const paths = ['config.json', 'hub.config.json', '.env', '.env.production', 'auth.json', 'hub-secrets.json', 'client_secret_local.json',
    'credentials-local.json', 'service-account-local.json', 'private/key.pem', 'deployment/notes.md', 'recordings/camera/clip.mp4',
    '.cache/hub-events.json', '.cache/thumbnails/view.jpg', 'logs/service.log', 'test-results/screenshot.png', 'dist/home-camera-hub-mac.zip', 'service.plist', 'Home-Camera-Hub.mobileconfig', 'hub-url.txt', 'root-fingerprint.txt', 'Camera Hub Mac Setup/Read me.txt'];
  const ignored = execFileSync('git', ['check-ignore', '--no-index', ...paths], { cwd: projectDirectory, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(ignored, paths);
  assert.throws(() => execFileSync('git', ['check-ignore', '--no-index', 'config.example.json', 'src/hub/history.js'], { cwd: projectDirectory, stdio: 'pipe' }));
});
