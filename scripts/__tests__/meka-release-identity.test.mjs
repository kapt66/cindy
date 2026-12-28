import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  signMacRemoteDaemon,
} from '../../apps/desktop/scripts/ci/lib.mjs';
import {
  artifactBaseName,
  buildBuildInfo,
} from '../../apps/desktop/scripts/ci/package-lib.mjs';
import {
  assertPackagedAppVersion,
  isVersionlessSentinelVersion,
  readAsarEntry,
  readAsarEntryFromFile,
} from '../../apps/desktop/scripts/package-desktop.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function buildAsarBuffer(files) {
  const align4 = (n) => n + ((4 - (n % 4)) % 4);
  const headerTree = { files: {} };
  const contents = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const buf = Buffer.from(content, 'utf8');
    headerTree.files[name] = { size: buf.length, offset: String(offset) };
    offset += buf.length;
    contents.push(buf);
  }
  const json = Buffer.from(JSON.stringify(headerTree), 'utf8');
  const payloadSize = 4 + align4(json.length);
  const headerLength = 4 + payloadSize;
  const sizeBuf = Buffer.alloc(8);
  sizeBuf.writeUInt32LE(4, 0);
  sizeBuf.writeUInt32LE(headerLength, 4);
  const headerBuf = Buffer.alloc(headerLength);
  headerBuf.writeUInt32LE(payloadSize, 0);
  headerBuf.writeUInt32LE(json.length, 4);
  json.copy(headerBuf, 8);
  return Buffer.concat([sizeBuf, headerBuf, ...contents]);
}

test('Cindy Meka release artifacts use the independent new channel names', () => {
  assert.equal(
    artifactBaseName({ version: '0.0.65', versionless: false }),
    'cindy-meka-0.0.65',
  );
  assert.equal(
    artifactBaseName({ version: '0.0.0', versionless: true }),
    'cindy-meka-unversioned',
  );
  assert.equal(
    buildBuildInfo({
      version: '0.0.65',
      versionless: false,
      region: 'cn',
      platform: 'win32',
      arch: 'x64',
      commitSha: 'abc',
      electronVersion: '1',
      schemaVersionMax: 88,
      migrationFiles: [],
      files: [],
      signing: {},
    }).product,
    'cindy-meka-desktop',
  );
});

test('packaging mirrors Cindy Meka executable, updater destination and ZIP names', () => {
  const ciLib = read('apps/desktop/scripts/ci/lib.mjs');
  const smoke = read('apps/desktop/scripts/smoke-packaged.mjs');
  const forge = read('apps/desktop/forge.config.ts');
  const packager = read('apps/desktop/scripts/package-desktop.mjs');

  assert.match(ciLib, /export const PACKAGED_APP_NAME = 'CindyMeka';/);
  assert.match(smoke, /const PACKAGED_APP_NAME = 'CindyMeka';/);
  assert.match(
    forge,
    /targetDir, targetTriple, 'release', 'cindy-updater\.exe'\)/,
    'Cargo source bin remains cindy-updater',
  );
  assert.match(
    forge,
    /resources', UPDATER_EXE\)/,
    'packaged updater destination follows cindy-meka-updater identity',
  );
  assert.match(
    packager,
    /path\.join\(artifactDir, `\$\{baseName\}\.zip`\)/,
    'Windows keeps the old architecture-free hotfix name',
  );
  assert.match(
    packager,
    /path\.join\(artifactDir, `\$\{baseName\}-\$\{arch\}\.zip`\)/,
    'macOS keeps the old architecture-qualified hotfix name',
  );
  assert.doesNotMatch(packager, /`\$\{baseName\}-hotfix\.zip`/);
});

test('release packaging can pin the endpoint bootstrap to the Cindy Meka CDN', () => {
  const packager = read('apps/desktop/scripts/package-desktop.mjs');
  assert.match(packager, /process\.env\.XDT_CDN_BASE_URL/);
  assert.match(
    packager,
    /region === 'cn' && !versionless && !mekaReleaseCdnBaseUrl/,
  );
  assert.match(
    packager,
    /clientBuildEnv\.VITE_ENDPOINT_MANIFEST_BASE_URL = validatedCdnBaseUrl/,
  );
});

test('macOS packaged smoke isolates its temporary profile from the product keychain', () => {
  const smoke = read('apps/desktop/scripts/smoke-packaged.mjs');
  assert.match(smoke, /platform === 'darwin' \? \['--use-mock-keychain'\] : \[\]/);
});

test('release completion prints installer and hotfix download URLs', () => {
  const publisher = read('apps/desktop/scripts/publish-desktop.mjs');
  assert.match(publisher, /storage\.cdnUrl\(installerKey\)/);
  assert.match(publisher, /storage\.cdnUrl\(hotfixKey\)/);
});

test('Windows release keeps the old Meka signing service without exposing its token', () => {
  const forge = read('apps/desktop/forge.config.ts');
  const packager = read('apps/desktop/scripts/package-desktop.mjs');
  const signer = read('apps/desktop/scripts/sign.py');

  assert.match(forge, /process\.env\.NPKG_TOKEN\?\.trim\(\)/);
  assert.match(forge, /return `python "\$\{signScript\}" \{file\}`/);
  assert.doesNotMatch(forge, /NPKG_TOKEN\}.*\{file\}|\{file\}.*NPKG_TOKEN\}/);
  assert.match(packager, /delete forgeEnv\.NPKG_TOKEN/);
  assert.match(signer, /os\.environ\.get\("NPKG_TOKEN"/);
  assert.doesNotMatch(signer, /sys\.argv\[2\]/);
  assert.match(signer, /SIGNING_POLL_SCHEDULE = \(0\.5, 0\.5, 1\.0, 1\.0, 2\.0\)/);
  assert.match(signer, /SIGNING_POLL_MAX_INTERVAL_SECONDS = 3\.0/);
  assert.match(signer, /SIGNING_POLL_TIMEOUT_SECONDS = 600/);
  assert.match(signer, /SIGNING_POLL_MAX_ATTEMPTS = 250/);
  assert.match(signer, /zipfile\.ZIP_STORED/);
  assert.match(signer, /requests\.Session\(\)/);
});

test('Windows sign.py stages .dll and .node PE binaries as .exe for NPKG and fails closed if unsigned', () => {
  const pythonBin = ['python3', 'python'].find(
    (cmd) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0,
  );
  assert.ok(pythonBin, 'python3 or python must be available to test apps/desktop/scripts/sign.py');

  const signScriptPath = path.join(ROOT, 'apps', 'desktop', 'scripts', 'sign.py');
  const signedRuntimeDll = path.join(
    ROOT,
    'apps',
    'desktop',
    'resources',
    'cindy-updater-runtime',
    'vcruntime140.dll',
  );

  const pythonTest = `
import http.client
import http.server
import importlib.util
import io
import json
import os
import struct
import sys
import tempfile
import threading
import types
import urllib.parse
import zipfile

spec = importlib.util.spec_from_file_location("cindy_sign", sys.argv[1])
sign_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sign_mod)

def make_pe(pe64=True, signed=False):
    pe_offset = 0x80
    buf = bytearray(pe_offset)
    buf[0:2] = b"MZ"
    struct.pack_into("<I", buf, 0x3C, pe_offset)
    opt_size = 240 if pe64 else 224
    coff = bytearray(24)
    coff[0:4] = b"PE\\x00\\x00"
    struct.pack_into("<H", coff, 20, opt_size)
    opt = bytearray(opt_size)
    magic = 0x20B if pe64 else 0x10B
    struct.pack_into("<H", opt, 0, magic)
    num_rva_off = 108 if pe64 else 92
    data_dir_off = 112 if pe64 else 96
    struct.pack_into("<I", opt, num_rva_off, 16)
    out = buf + coff + opt
    if signed:
        cert_blob = b"\\x30\\x82\\x00\\x10" + b"S" * 16
        cert_offset = len(out)
        struct.pack_into("<II", out, pe_offset + 24 + data_dir_off + 4 * 8, cert_offset, len(cert_blob))
        out.extend(cert_blob)
    return bytes(out)

assert sign_mod.archive_entry_name("CindyMeka.exe") == "CindyMeka.exe"
assert sign_mod.archive_entry_name("cindy-agent-net.node") == "cindy-agent-net.node.exe"
assert sign_mod.archive_entry_name("vec0.dll") == "vec0.dll.exe"
assert sign_mod.archive_entry_name("UPPERCASE.DLL") == "UPPERCASE.DLL.exe"
assert sign_mod.archive_entry_name("ADDON.NODE") == "ADDON.NODE.exe"

runtime_dll = sys.argv[2]
if os.path.isfile(runtime_dll):
    assert sign_mod.has_pe_authenticode_signature(runtime_dll) is True

class FakeResponse:
    def __init__(self, status_code=200, json_data=None, content=b"", headers=None, json_error=False):
        self.status_code = status_code
        self._json = json_data
        self._content = content
        self.headers = headers or {}
        self._json_error = json_error
        self.closed = False
    def json(self):
        if self._json_error:
            raise ValueError("not json")
        return self._json
    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")
    def iter_content(self, chunk_size=65536):
        yield self._content
    def close(self):
        self.closed = True

class FakeRequestException(Exception):
    pass

def make_fake_requests(
    sign_only_exe=True,
    actually_sign=True,
    upload_plan=None,
    poll_plan=None,
    download_plan=None,
):
    state = {
        "uploaded_entries": [],
        "uploaded_compress_types": [],
        "uploaded_comments": [],
        "uploaded_timeouts": [],
        "signed_zip": b"",
        "sessions_created": 0,
        "sessions_closed": 0,
        "post_calls": 0,
        "poll_calls": 0,
        "download_calls": 0,
    }
    upload_queue = list(upload_plan or [])
    poll_queue = list(poll_plan or [])
    download_queue = list(download_plan or [])

    def post(url, headers=None, data=None, files=None, timeout=None):
        state["post_calls"] += 1
        state["uploaded_timeouts"].append(timeout)
        raw_zip = files[0][1][1].read()
        with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zin:
            state["uploaded_comments"].append(zin.comment)
            state["uploaded_compress_types"].append([info.compress_type for info in zin.infolist()])
            names = zin.namelist()
            state["uploaded_entries"].append(names)
            if upload_queue:
                action = upload_queue.pop(0)
                if isinstance(action, Exception):
                    raise action
                return action
            out_buf = io.BytesIO()
            with zipfile.ZipFile(out_buf, "w") as zout:
                for name in names:
                    payload = zin.read(name)
                    if actually_sign and (not sign_only_exe or name.lower().endswith(".exe")):
                        is_pe64 = struct.unpack_from("<H", payload, 0x80 + 24)[0] == 0x20B
                        payload = make_pe(pe64=is_pe64, signed=True)
                    zout.writestr(f"signed/{name}", payload)
            state["signed_zip"] = out_buf.getvalue()
        return FakeResponse(201, {"id": 42})

    def get(url, headers=None, stream=False, timeout=None):
        if url.endswith("/api/v1/packages/42/"):
            state["poll_calls"] += 1
            if poll_queue:
                action = poll_queue.pop(0)
                if isinstance(action, Exception):
                    raise action
                return action
            return FakeResponse(200, {"sign_status": "completed", "sign_file": "/download/42.zip"})
        if url.endswith("/download/42.zip"):
            state["download_calls"] += 1
            if download_queue:
                action = download_queue.pop(0)
                if isinstance(action, Exception):
                    raise action
                return action
            return FakeResponse(200, content=state["signed_zip"])
        raise AssertionError(f"unexpected URL: {url}")

    class FakeSession:
        def __init__(self):
            state["sessions_created"] += 1
        def post(self, *args, **kwargs):
            return post(*args, **kwargs)
        def get(self, *args, **kwargs):
            return get(*args, **kwargs)
        def close(self):
            state["sessions_closed"] += 1
        def __enter__(self):
            return self
        def __exit__(self, exc_type, exc, tb):
            self.close()

    mod = types.SimpleNamespace(
        RequestException=FakeRequestException,
        Session=FakeSession,
        post=post,
        get=get,
    )
    return mod, state

original_sleep = sign_mod.time.sleep
recorded_sleeps = []
sign_mod.time.sleep = lambda seconds: recorded_sleeps.append(seconds)

try:
    with tempfile.TemporaryDirectory(prefix="cindy-sign-test-") as tmp:
        for filename, pe64, expected_entry in [
            ("CindyMeka.exe", True, "CindyMeka.exe"),
            ("cindy-agent-net.node", True, "cindy-agent-net.node.exe"),
            ("vec0.dll", False, "vec0.dll.exe"),
            ("UPPERCASE.DLL", True, "UPPERCASE.DLL.exe"),
        ]:
            target = os.path.join(tmp, filename)
            with open(target, "wb") as f:
                f.write(make_pe(pe64=pe64, signed=False))
            assert sign_mod.has_pe_authenticode_signature(target) is False
            fake_req, state = make_fake_requests(sign_only_exe=True, actually_sign=True)
            sign_mod.requests = fake_req
            os.environ.pop("CINDY_WIN_SIGN_ZIP_MODE", None)
            sign_mod.sign_file(target, "test-token")
            assert state["uploaded_entries"] == [[expected_entry]], (filename, state["uploaded_entries"])
            assert state["uploaded_compress_types"] == [[zipfile.ZIP_STORED]], state["uploaded_compress_types"]
            assert state["uploaded_timeouts"] == [(30, 300)], state["uploaded_timeouts"]
            assert state["sessions_created"] == 1 and state["sessions_closed"] == 1
            assert sign_mod.has_pe_authenticode_signature(target) is True, filename

        deflated_target = os.path.join(tmp, "deflated.dll")
        with open(deflated_target, "wb") as f:
            f.write(make_pe(pe64=True, signed=False))
        os.environ["CINDY_WIN_SIGN_ZIP_MODE"] = "deflated"
        try:
            fake_req, state = make_fake_requests(sign_only_exe=True, actually_sign=True)
            sign_mod.requests = fake_req
            sign_mod.sign_file(deflated_target, "test-token")
            assert state["uploaded_compress_types"] == [[zipfile.ZIP_DEFLATED]]
        finally:
            os.environ.pop("CINDY_WIN_SIGN_ZIP_MODE", None)

        recorded_sleeps.clear()
        poll_target = os.path.join(tmp, "poll.exe")
        with open(poll_target, "wb") as f:
            f.write(make_pe(pe64=True, signed=False))
        fake_req, state = make_fake_requests(
            poll_plan=[
                FakeResponse(200, {"sign_status": "pending"}),
                FakeResponse(200, {"sign_status": "pending"}),
                FakeResponse(200, {"sign_status": "pending"}),
                FakeResponse(200, {"sign_status": "pending"}),
                FakeResponse(200, {"sign_status": "pending"}),
                FakeResponse(200, {"sign_status": "pending"}),
            ],
        )
        sign_mod.requests = fake_req
        sign_mod.sign_file(poll_target, "test-token")
        assert recorded_sleeps == [0.5, 0.5, 1.0, 1.0, 2.0, 3.0], recorded_sleeps

        recorded_sleeps.clear()
        retry_target = os.path.join(tmp, "retry.exe")
        with open(retry_target, "wb") as f:
            f.write(make_pe(pe64=True, signed=False))
        fake_req, state = make_fake_requests(
            upload_plan=[
                FakeResponse(502, content=b"<html>Bad Gateway</html>", json_error=True),
                FakeResponse(429, content=b"<html>Rate Limited</html>", headers={"Retry-After": "1.5"}, json_error=True),
                FakeRequestException("transient reset"),
            ],
            poll_plan=[
                FakeResponse(503, content=b"<html>Unavailable</html>", json_error=True),
                FakeResponse(429, headers={"Retry-After": "0.25"}, json_error=True),
            ],
            download_plan=[
                FakeResponse(502, content=b"<html>Bad Gateway</html>", json_error=True),
            ],
        )
        sign_mod.requests = fake_req
        sign_mod.sign_file(retry_target, "test-token")
        assert state["post_calls"] == 4, state["post_calls"]
        assert len(set(state["uploaded_comments"])) == 4, state["uploaded_comments"]
        assert recorded_sleeps == [1.0, 1.5, 4.0, 1.0, 0.25, 1.0], recorded_sleeps
        assert sign_mod.has_pe_authenticode_signature(retry_target) is True

        conflict_target = os.path.join(tmp, "conflict.exe")
        with open(conflict_target, "wb") as f:
            f.write(make_pe(pe64=True, signed=False))
        fake_req, state = make_fake_requests(
            upload_plan=[
                FakeResponse(409, {"conflict_id": 101}),
                FakeResponse(409, {"conflict_id": 102}),
                FakeResponse(409, {"conflict_id": 103}),
            ],
        )
        sign_mod.requests = fake_req
        sign_mod.sign_file(conflict_target, "test-token")
        assert state["post_calls"] == 4
        assert len(set(state["uploaded_comments"])) == 4

        conflict_fail_target = os.path.join(tmp, "conflict-fail.exe")
        with open(conflict_fail_target, "wb") as f:
            f.write(make_pe(pe64=True, signed=False))
        fake_req, state = make_fake_requests(
            upload_plan=[
                FakeResponse(409, {"conflict_id": 201}),
                FakeResponse(409, {"conflict_id": 202}),
                FakeResponse(409, {"conflict_id": 203}),
                FakeResponse(409, {"conflict_id": 204}),
            ],
        )
        sign_mod.requests = fake_req
        try:
            sign_mod.sign_file(conflict_fail_target, "test-token")
        except SystemExit as exc:
            assert exc.code == 1
        else:
            raise AssertionError("expected 4th 409 conflict to fail")

        unsigned_target = os.path.join(tmp, "better_sqlite3.node")
        original_bytes = make_pe(pe64=True, signed=False)
        with open(unsigned_target, "wb") as f:
            f.write(original_bytes)
        fake_req, _ = make_fake_requests(sign_only_exe=True, actually_sign=False)
        sign_mod.requests = fake_req
        try:
            sign_mod.sign_file(unsigned_target, "test-token")
        except SystemExit as exc:
            assert exc.code == 1
        else:
            raise AssertionError("expected sign_file to fail closed when returned PE is unsigned")
        with open(unsigned_target, "rb") as f:
            assert f.read() == original_bytes

        server_state = {"post_count": 0, "poll_count": 0, "comments": [], "signed_zip": b""}

        class MockNpkgHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                return
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length)
                zip_start = body.find(b"PK\\x03\\x04")
                assert zip_start >= 0
                marker_idx = body.find(b"\\r\\n--", zip_start)
                raw_zip = body[zip_start:marker_idx] if marker_idx > zip_start else body[zip_start:]
                with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zin:
                    server_state["comments"].append(zin.comment)
                    info = zin.infolist()[0]
                    assert info.compress_type == zipfile.ZIP_STORED
                    entry_name = info.filename
                    payload = zin.read(entry_name)
                server_state["post_count"] += 1
                if server_state["post_count"] == 1:
                    self.send_response(502)
                    self.send_header("Content-Type", "text/html")
                    self.end_headers()
                    self.wfile.write(b"<html>502 Bad Gateway</html>")
                    return
                if server_state["post_count"] == 2:
                    self.send_response(409)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"conflict_id": 77}).encode())
                    return
                out_buf = io.BytesIO()
                with zipfile.ZipFile(out_buf, "w") as zout:
                    zout.writestr(f"signed/{entry_name}", make_pe(pe64=True, signed=True))
                server_state["signed_zip"] = out_buf.getvalue()
                self.send_response(201)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"id": 99}).encode())
            def do_GET(self):
                if self.path == "/api/v1/packages/99/":
                    server_state["poll_count"] += 1
                    if server_state["poll_count"] == 1:
                        self.send_response(429)
                        self.send_header("Retry-After", "0")
                        self.end_headers()
                        self.wfile.write(b"slow down")
                        return
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    if server_state["poll_count"] == 2:
                        self.wfile.write(json.dumps({"sign_status": "pending"}).encode())
                    else:
                        self.wfile.write(json.dumps({"sign_status": "completed", "sign_file": "/download/99.zip"}).encode())
                    return
                if self.path == "/download/99.zip":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.end_headers()
                    self.wfile.write(server_state["signed_zip"])
                    return
                self.send_response(404)
                self.end_headers()

        class HttpClientResponse:
            def __init__(self, status_code, body, headers):
                self.status_code = status_code
                self._body = body
                self.headers = headers
            def json(self):
                return json.loads(self._body.decode("utf-8"))
            def iter_content(self, chunk_size=65536):
                for idx in range(0, len(self._body), chunk_size):
                    yield self._body[idx:idx + chunk_size]
            def close(self):
                return

        class HttpClientSession:
            def _request(self, method, url, headers=None, data=None, files=None, stream=False, timeout=None):
                parsed = urllib.parse.urlparse(url)
                req_headers = dict(headers or {})
                body = b""
                if files:
                    boundary = "cindy-test-boundary"
                    parts = []
                    for key, value in (data or {}).items():
                        parts.append(f"--{boundary}\\r\\nContent-Disposition: form-data; name=\\"{key}\\"\\r\\n\\r\\n{value}\\r\\n".encode())
                    for field, file_tuple in files:
                        fname, stream_obj, ctype = file_tuple
                        content = stream_obj.read()
                        parts.append(
                            f"--{boundary}\\r\\nContent-Disposition: form-data; name=\\"{field}\\"; filename=\\"{fname}\\"\\r\\nContent-Type: {ctype}\\r\\n\\r\\n".encode()
                            + content
                            + b"\\r\\n"
                        )
                    parts.append(f"--{boundary}--\\r\\n".encode())
                    body = b"".join(parts)
                    req_headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
                    req_headers["Content-Length"] = str(len(body))
                conn = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=10)
                try:
                    conn.request(method, parsed.path, body=body, headers=req_headers)
                    resp = conn.getresponse()
                    raw = resp.read()
                    resp_headers = dict(resp.getheaders())
                    return HttpClientResponse(resp.status, raw, resp_headers)
                finally:
                    conn.close()
            def post(self, url, **kwargs):
                return self._request("POST", url, **kwargs)
            def get(self, url, **kwargs):
                return self._request("GET", url, **kwargs)
            def close(self):
                return

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockNpkgHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        original_origin = sign_mod.SERVICE_ORIGIN
        try:
            sign_mod.SERVICE_ORIGIN = f"http://127.0.0.1:{server.server_port}"
            sign_mod.requests = types.SimpleNamespace(
                RequestException=OSError,
                Session=HttpClientSession,
            )
            http_target = os.path.join(tmp, "mock-http.node")
            with open(http_target, "wb") as f:
                f.write(make_pe(pe64=True, signed=False))
            sign_mod.sign_file(http_target, "test-token")
            assert server_state["post_count"] == 3, server_state["post_count"]
            assert len(set(server_state["comments"])) == 3, server_state["comments"]
            assert server_state["poll_count"] == 3, server_state["poll_count"]
            assert sign_mod.has_pe_authenticode_signature(http_target) is True
        finally:
            sign_mod.SERVICE_ORIGIN = original_origin
            server.shutdown()
            server.server_close()
finally:
    sign_mod.time.sleep = original_sleep
`;

  const result = spawnSync(pythonBin, ['-c', pythonTest, signScriptPath, signedRuntimeDll], {
    encoding: 'utf8',
  });
  assert.equal(
    result.status,
    0,
    `sign.py test failed (status=${result.status}):\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
});

test('macOS release accepts the existing Meka certificate without requiring notarization credentials', () => {
  const packager = read('apps/desktop/scripts/package-desktop.mjs');
  const ciLib = read('apps/desktop/scripts/ci/lib.mjs');
  const envExample = read('apps/desktop/.env.example');

  const branch = /^  if \(wantsRealSigning && requestedSigningMode === 'self-signed' && signIdentity\) \{\r?\n([\s\S]*?)^  \}/m.exec(packager);
  assert.ok(branch, 'self-signed packaging must be available with the signing identity alone');
  assert.match(branch[1], /const identity = \{ signIdentity, timestamp: false \}/);
  assert.match(branch[1], /signMacAppWithIdentity\([^;\n]*\bidentity\b/);
  assert.match(branch[1], /signing: \{ mode: 'self-signed' \}/);
  assert.doesNotMatch(branch[1], /applePassword|notarizeMacApp|signAndPackMacApp/);
  assert.match(ciLib, /identity\.timestamp === false \? '' : ' --timestamp'/);
  assert.match(ciLib, /signMacRemoteDaemon\(appPath,\s*identity\.signIdentity,\s*\{\s*timestamp:\s*identity\.timestamp !== false\s*\}\)/);
  assert.match(ciLib, /const hotfixZipPath = path\.join\(artifactDir,\s*`\$\{baseName\}-\$\{arch\}\.zip`\)/);
  assert.match(envExample, /MAC_SIGNING_MODE=developer-id/);
});

test('signMacRemoteDaemon omits --timestamp for self-signed/ad-hoc and includes it for Developer ID', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-sign-daemon-'));
  try {
    const appPath = path.join(root, 'CindyMeka.app');
    const daemonRoot = path.join(appPath, 'Contents', 'Resources', 'remote-daemon');
    const releaseDir = path.join(daemonRoot, 'release');
    const nativeDir = path.join(releaseDir, 'native');
    const toolsDir = path.join(releaseDir, 'CindyRemoteDaemon.app', 'Contents', 'Resources', 'tools', 'remote-desktop');
    fs.mkdirSync(nativeDir, { recursive: true });
    fs.mkdirSync(toolsDir, { recursive: true });
    fs.writeFileSync(path.join(nativeDir, 'node'), 'fake-node');
    fs.writeFileSync(path.join(toolsDir, 'helper'), 'fake-helper');
    fs.writeFileSync(path.join(daemonRoot, 'release-manifest.json'), JSON.stringify({ version: '1.0.0' }));

    const selfSignedCalls = [];
    signMacRemoteDaemon(appPath, 'SelfSignedCert', {
      timestamp: false,
      execFileSyncImpl: (cmd, args) => selfSignedCalls.push({ cmd, args }),
    });
    assert.equal(selfSignedCalls.length, 3);
    for (const call of selfSignedCalls) {
      assert.equal(call.cmd, '/usr/bin/codesign');
      assert.equal(call.args.includes('--timestamp'), false);
      assert.equal(call.args.includes('SelfSignedCert'), true);
    }

    const devIdCalls = [];
    signMacRemoteDaemon(appPath, 'Developer ID Application: Example', {
      execFileSyncImpl: (cmd, args) => devIdCalls.push({ cmd, args }),
    });
    assert.equal(devIdCalls.length, 3);
    for (const call of devIdCalls) {
      assert.equal(call.cmd, '/usr/bin/codesign');
      assert.equal(call.args.includes('--timestamp'), true);
      assert.equal(call.args.includes('Developer ID Application: Example'), true);
    }

    const adhocCalls = [];
    signMacRemoteDaemon(appPath, '-', {
      timestamp: true,
      execFileSyncImpl: (cmd, args) => adhocCalls.push({ cmd, args }),
    });
    assert.equal(adhocCalls.length, 3);
    for (const call of adhocCalls) {
      assert.equal(call.args.includes('--timestamp'), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('packaged version assertion reads the version out of the asar archive', () => {
  const archive = buildAsarBuffer({
    'package.json': JSON.stringify({ name: 'cindy-meka', version: '1.2.3' }),
    'other.txt': 'not the entry we want',
  });
  const slice = (offset, length) => archive.subarray(offset, offset + length);

  assert.equal(
    JSON.parse(readAsarEntry(slice, 'package.json').toString('utf8')).version,
    '1.2.3',
  );
  assert.throws(() => readAsarEntry(slice, 'missing.json'), /没有 missing\.json/);
  assert.throws(
    () => readAsarEntry((offset, length) => slice(offset, Math.min(length, 4)), 'package.json'),
    /头部/,
  );
});

test('asar reader agrees with an archive written by the official @electron/asar', async (t) => {
  let asar;
  try {
    asar = await import('@electron/asar');
  } catch {
    t.skip('@electron/asar is not installed (transitive forge dependency); skipping real-archive cross-check');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-asar-'));
  try {
    const srcDir = path.join(root, 'src');
    fs.mkdirSync(srcDir);
    fs.writeFileSync(
      path.join(srcDir, 'package.json'),
      JSON.stringify({ name: 'cindy-meka', version: '0.0.64' }),
    );
    const archivePath = path.join(root, 'app.asar');
    await asar.createPackage(srcDir, archivePath);

    assert.equal(
      JSON.parse(readAsarEntryFromFile(archivePath, 'package.json').toString('utf8')).version,
      '0.0.64',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('packaged version assertion matrix', () => {
  const assertVersion = (overrides) =>
    assertPackagedAppVersion({
      packagedVersion: '1.2.3',
      requestedVersion: '1.2.3',
      versionless: false,
      ...overrides,
    });

  assert.doesNotThrow(() => assertVersion({}));
  assert.throws(
    () => assertVersion({ packagedVersion: '1.2.4' }),
    /不一致:期望 1\.2\.3,实得 1\.2\.4/,
  );
  assert.throws(() => assertVersion({ packagedVersion: '0.0.0' }), /占位哨兵 0\.0\.0/);
  assert.throws(() => assertVersion({ packagedVersion: '0.0.0-dev' }), /占位哨兵 0\.0\.0-dev/);
  assert.throws(() => assertVersion({ packagedVersion: undefined }), /读不到版本号/);
  assert.doesNotThrow(() =>
    assertVersion({ packagedVersion: '0.0.0', requestedVersion: '0.0.0', versionless: true }),
  );
  assert.throws(
    () => assertVersion({ packagedVersion: '1.2.3', requestedVersion: '0.0.0', versionless: true }),
    /版本无关构建/,
  );

  assert.equal(isVersionlessSentinelVersion('0.0.0'), true);
  assert.equal(isVersionlessSentinelVersion('0.0.0-rc.1'), true);
  assert.equal(isVersionlessSentinelVersion('0.0.1'), false);
  assert.equal(isVersionlessSentinelVersion('1.0.0'), false);
});

test('packaging asserts the artifact version after make and before collecting artifacts', () => {
  const packager = read('apps/desktop/scripts/package-desktop.mjs').replace(/\r\n/g, '\n');
  const makeMatch = /\n[ \t]*runForgeMake\(\{\n([\s\S]*?)\n[ \t]*\}\);/.exec(packager);
  assert.ok(makeMatch, 'runForgeMake 调用点必须存在');
  assert.match(makeMatch[1], /^[ \t]*version,$/m, 'runForgeMake 必须收到 version');
  const makeAt = makeMatch.index;
  const assertAt = packager.indexOf(
    'verifyPackagedAppVersion({ appName, platform, arch, version, versionless });',
  );
  const collect = /\bawait\s+\(\s*buildStage\s*\?\s*finishDarwinBuildStage\s*:\s*finishers\[platform\]\s*\)\s*\(\{/.exec(packager);
  assert.ok(collect, '必须识别分机打包和常规打包共用的产物归集入口');

  assert.ok(assertAt > makeAt, '产物级版本断言必须在 runForgeMake 之后');
  assert.ok(collect.index > assertAt, '产物级版本断言必须在两条产物归集路径之前');
  assert.match(packager, /APP_VERSION: version/);
});
