"""
Sign one Windows PE binary (.exe / .dll / .node) with the existing Meka NPKG signing service.

Usage:
    NPKG_TOKEN=... python sign.py <pe_path>

The token is intentionally read from the environment so it is not exposed in
the process command line.
"""

from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import math
import os
import shutil
import struct
import sys
import tempfile
import time
import zipfile

try:
    import requests
except ImportError:
    requests = None


SERVICE_ORIGIN = "https://npkg.xindong.com"
REQUEST_TIMEOUT_SECONDS = 60
UPLOAD_TIMEOUT_SECONDS = (30, 300)
SIGNING_POLL_SCHEDULE = (0.5, 0.5, 1.0, 1.0, 2.0)
SIGNING_POLL_MAX_INTERVAL_SECONDS = 3.0
SIGNING_POLL_TIMEOUT_SECONDS = 600
SIGNING_POLL_MAX_ATTEMPTS = 250
DOWNLOAD_TIMEOUT_SECONDS = 3600
ZIP_MODE_ENV = "CINDY_WIN_SIGN_ZIP_MODE"
RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
MAX_HTTP_RETRIES = 3
MAX_CONFLICT_RETRIES = 3
RETRY_BASE_DELAY_SECONDS = 1.0
MAX_RETRY_AFTER_SECONDS = 60.0
PE_ALIAS_TO_EXE_EXTENSIONS = frozenset({".dll", ".node"})
PE_EXTENSIONS = frozenset({".exe", ".dll", ".node"})


def fail(message):
    print(f"[sign.py] {message}", file=sys.stderr, flush=True)
    sys.exit(1)


def resolve_zip_compression(env=None):
    source_env = os.environ if env is None else env
    mode = str(source_env.get(ZIP_MODE_ENV, "")).strip().lower()
    if mode == "deflated":
        return zipfile.ZIP_DEFLATED
    return zipfile.ZIP_STORED


def poll_interval_for_attempt(attempt):
    if attempt < len(SIGNING_POLL_SCHEDULE):
        return SIGNING_POLL_SCHEDULE[attempt]
    return SIGNING_POLL_MAX_INTERVAL_SECONDS


def parse_retry_after_seconds(headers):
    if not headers:
        return None
    raw_value = None
    if hasattr(headers, "items"):
        for key, value in headers.items():
            if str(key).lower() == "retry-after":
                raw_value = value
                break
    if raw_value is None:
        return None
    text = str(raw_value).strip()
    if not text:
        return None
    try:
        numeric = float(text)
    except ValueError:
        numeric = None
    if numeric is not None and math.isfinite(numeric) and numeric >= 0:
        return min(numeric, MAX_RETRY_AFTER_SECONDS)
    try:
        target_dt = parsedate_to_datetime(text)
    except (TypeError, ValueError, OverflowError):
        return None
    if target_dt.tzinfo is None:
        target_dt = target_dt.replace(tzinfo=timezone.utc)
    delta = (target_dt - datetime.now(timezone.utc)).total_seconds()
    return min(max(0.0, delta), MAX_RETRY_AFTER_SECONDS)


def retry_delay_seconds(retry_attempt, response=None):
    headers = getattr(response, "headers", None) if response is not None else None
    retry_after = parse_retry_after_seconds(headers)
    if retry_after is not None:
        return retry_after
    return min(RETRY_BASE_DELAY_SECONDS * (2 ** max(0, retry_attempt - 1)), MAX_RETRY_AFTER_SECONDS)


def parse_json_object(response):
    try:
        payload = response.json()
    except (ValueError, TypeError):
        return None
    return payload if isinstance(payload, dict) else None


def close_response(response):
    close = getattr(response, "close", None)
    if callable(close):
        close()


def archive_entry_name(target_name):
    """Map .dll/.node PE binaries to a .exe archive entry name for NPKG signing.

    NPKG's Windows signing service signs .exe entries in uploaded archives.
    Windows .dll and .node files are PE32/PE32+ images whose Authenticode
    signature hashes the PE image bytes (independent of filename), so staging
    them as <name>.exe lets NPKG sign them and sign.py restores the original
    filename locally.
    """
    _, ext = os.path.splitext(target_name)
    if ext.lower() in PE_ALIAS_TO_EXE_EXTENSIONS:
        return f"{target_name}.exe"
    return target_name


def has_pe_authenticode_signature(file_path):
    """Return True if file_path is a PE32/PE32+ binary with a non-empty Authenticode certificate table."""
    file_size = os.path.getsize(file_path)
    if file_size < 64:
        return False
    with open(file_path, "rb") as stream:
        dos_header = stream.read(64)
        if len(dos_header) < 64 or dos_header[:2] != b"MZ":
            return False
        pe_offset = struct.unpack_from("<I", dos_header, 0x3C)[0]
        if pe_offset + 24 > file_size:
            return False
        stream.seek(pe_offset)
        pe_header = stream.read(24)
        if len(pe_header) < 24 or pe_header[:4] != b"PE\x00\x00":
            return False
        optional_header_size = struct.unpack_from("<H", pe_header, 20)[0]
        if optional_header_size < 2 or pe_offset + 24 + optional_header_size > file_size:
            return False
        optional_header = stream.read(optional_header_size)
        if len(optional_header) < optional_header_size:
            return False

    magic = struct.unpack_from("<H", optional_header, 0)[0]
    if magic == 0x10B:
        num_rva_offset = 92
        data_dir_offset = 96
    elif magic == 0x20B:
        num_rva_offset = 108
        data_dir_offset = 112
    else:
        return False

    security_entry_offset = data_dir_offset + 4 * 8
    if optional_header_size < security_entry_offset + 8:
        return False
    num_rva_and_sizes = struct.unpack_from("<I", optional_header, num_rva_offset)[0]
    if num_rva_and_sizes <= 4:
        return False
    cert_offset, cert_size = struct.unpack_from("<II", optional_header, security_entry_offset)
    return cert_offset > 0 and cert_size > 0 and cert_offset + cert_size <= file_size


def find_signed_candidate(extract_dir, expected_archive_name):
    expected_lower = expected_archive_name.lower()
    exact_matches = []
    exe_matches = []
    for root, _, files in os.walk(extract_dir):
        for file_name in files:
            lower = file_name.lower()
            full_path = os.path.join(root, file_name)
            if lower == expected_lower:
                exact_matches.append(full_path)
            if lower.endswith(".exe"):
                exe_matches.append(full_path)
    candidates = exact_matches if exact_matches else (exe_matches if expected_lower.endswith(".exe") else [])
    if len(candidates) != 1:
        fail(f"Expected one signed binary ({expected_archive_name}), found {len(candidates)}")
    return candidates[0]


def replace_file_atomically(source_path, target_path):
    target_dir = os.path.dirname(target_path) or "."
    target_name = os.path.basename(target_path)
    staged_fd, staged_path = tempfile.mkstemp(prefix=f".{target_name}.signed-", dir=target_dir)
    os.close(staged_fd)
    try:
        shutil.copy2(source_path, staged_path)
        os.replace(staged_path, target_path)
    except Exception:
        if os.path.exists(staged_path):
            try:
                os.remove(staged_path)
            except OSError:
                pass
        raise


def sign_file(target_path, token):
    if requests is None:
        fail(
            "Missing Python dependency 'requests'. "
            "Install it in the release environment before signing."
        )

    target_path = os.path.abspath(target_path)
    if not token:
        fail("NPKG_TOKEN is not set")
    if not os.path.isfile(target_path):
        fail(f"File not found: {target_path}")

    target_name = os.path.basename(target_path)
    _, target_ext = os.path.splitext(target_name)
    archive_name = archive_entry_name(target_name)
    compression = resolve_zip_compression()
    headers = {"Authorization": f"Token {token}"}
    tmp_dir = tempfile.mkdtemp(prefix="npkg-sign-")
    zip_path = os.path.join(tmp_dir, "sign_target.zip")
    signed_zip_path = os.path.join(tmp_dir, "signed.zip")
    session = requests.Session()

    try:
        if archive_name == target_name:
            print(f"[sign.py] Zipping {target_name}...", flush=True)
        else:
            print(f"[sign.py] Zipping {target_name} as {archive_name}...", flush=True)

        def write_archive():
            with zipfile.ZipFile(zip_path, "w", compression) as archive:
                archive.write(target_path, archive_name)
                archive.comment = f"cindy-meka-sign-{time.time_ns()}-{os.urandom(8).hex()}".encode()

        write_archive()

        def upload(memo):
            with open(zip_path, "rb") as source:
                return session.post(
                    f"{SERVICE_ORIGIN}/api/v1/packages/",
                    headers=headers,
                    data={"memo": memo},
                    files=[("file", (os.path.basename(zip_path), source, "application/octet-stream"))],
                    timeout=UPLOAD_TIMEOUT_SECONDS,
                )

        def get_json_with_retry(url, action):
            retries = 0
            while True:
                response = None
                try:
                    response = session.get(
                        url,
                        headers=headers,
                        timeout=REQUEST_TIMEOUT_SECONDS,
                    )
                except requests.RequestException:
                    close_response(response)
                    if retries < MAX_HTTP_RETRIES:
                        retries += 1
                        time.sleep(retry_delay_seconds(retries))
                        continue
                    raise

                status_code = response.status_code
                if status_code in RETRYABLE_STATUS_CODES:
                    delay = retry_delay_seconds(retries + 1, response)
                    close_response(response)
                    if retries < MAX_HTTP_RETRIES:
                        retries += 1
                        time.sleep(delay)
                        continue
                    fail(f"{action} failed with HTTP {status_code}")

                if status_code != 200:
                    close_response(response)
                    fail(f"{action} failed with HTTP {status_code}")

                payload = parse_json_object(response)
                close_response(response)
                if payload is None:
                    fail(f"Invalid signing service response: {action.lower()} response is not a JSON object")
                return payload

        def download_with_retry(url):
            retries = 0
            while True:
                download = None
                try:
                    download = session.get(
                        url,
                        stream=True,
                        timeout=DOWNLOAD_TIMEOUT_SECONDS,
                    )
                    status_code = download.status_code
                    if status_code in RETRYABLE_STATUS_CODES:
                        delay = retry_delay_seconds(retries + 1, download)
                        close_response(download)
                        if retries < MAX_HTTP_RETRIES:
                            retries += 1
                            time.sleep(delay)
                            continue
                        fail(f"Download failed with HTTP {status_code}")
                    if status_code != 200:
                        close_response(download)
                        fail(f"Download failed with HTTP {status_code}")
                    with open(signed_zip_path, "wb") as target:
                        for chunk in download.iter_content(chunk_size=65536):
                            if chunk:
                                target.write(chunk)
                    close_response(download)
                    return
                except requests.RequestException:
                    close_response(download)
                    if retries < MAX_HTTP_RETRIES:
                        retries += 1
                        time.sleep(retry_delay_seconds(retries))
                        continue
                    raise

        print("[sign.py] Uploading...", flush=True)
        upload_attempt = 0
        http_retries = 0
        conflict_retries = 0
        data = None
        while True:
            upload_attempt += 1
            memo_kind = "retry" if upload_attempt > 1 else "sign"
            try:
                response = upload(f"cindy-meka-{memo_kind}-{int(time.time())}")
            except requests.RequestException:
                if http_retries < MAX_HTTP_RETRIES:
                    http_retries += 1
                    print(
                        f"[sign.py] Upload request error; retrying ({http_retries}/{MAX_HTTP_RETRIES})...",
                        flush=True,
                    )
                    time.sleep(retry_delay_seconds(http_retries))
                    write_archive()
                    continue
                raise

            status_code = response.status_code
            if status_code in RETRYABLE_STATUS_CODES:
                delay = retry_delay_seconds(http_retries + 1, response)
                close_response(response)
                if http_retries < MAX_HTTP_RETRIES:
                    http_retries += 1
                    print(
                        f"[sign.py] Upload returned HTTP {status_code}; retrying ({http_retries}/{MAX_HTTP_RETRIES})...",
                        flush=True,
                    )
                    time.sleep(delay)
                    write_archive()
                    continue
                fail(f"Upload failed with HTTP {status_code}")

            if status_code == 409:
                conflict_data = parse_json_object(response)
                close_response(response)
                if conflict_data and conflict_data.get("conflict_id") and conflict_retries < MAX_CONFLICT_RETRIES:
                    conflict_retries += 1
                    print(
                        f"[sign.py] Upload conflict; retrying with a unique archive ({conflict_retries}/{MAX_CONFLICT_RETRIES})...",
                        flush=True,
                    )
                    write_archive()
                    continue
                fail(f"Upload failed with HTTP {status_code}")

            if status_code not in (200, 201):
                close_response(response)
                fail(f"Upload failed with HTTP {status_code}")

            data = parse_json_object(response)
            close_response(response)
            if data is None:
                fail("Invalid signing service response: upload response is not a JSON object")
            break

        package_id = data.get("id")
        if not package_id:
            fail("Signing service response has no package id")

        print(f"[sign.py] Waiting for package {package_id}...", flush=True)
        signed_file_url = None
        poll_deadline = time.monotonic() + SIGNING_POLL_TIMEOUT_SECONDS
        for attempt in range(SIGNING_POLL_MAX_ATTEMPTS):
            status = get_json_with_retry(
                f"{SERVICE_ORIGIN}/api/v1/packages/{package_id}/",
                "Status poll",
            )
            if status.get("sign_status") == "completed":
                signed_file_url = status.get("sign_file")
                break
            if status.get("sign_status") == "failed":
                fail("Signing failed on the server")
            remaining = poll_deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(poll_interval_for_attempt(attempt), remaining))

        if not signed_file_url:
            fail("Signing timed out")
        if not signed_file_url.startswith("/"):
            fail("Signing service returned an invalid download path")

        print("[sign.py] Downloading signed binary...", flush=True)
        download_with_retry(f"{SERVICE_ORIGIN}{signed_file_url}")

        extract_dir = os.path.join(tmp_dir, "out")
        os.makedirs(extract_dir)
        with zipfile.ZipFile(signed_zip_path, "r") as archive:
            entries = archive.infolist()
            for entry in entries:
                resolved = os.path.abspath(os.path.join(extract_dir, entry.filename))
                if os.path.commonpath([extract_dir, resolved]) != extract_dir:
                    fail("Signed archive contains an unsafe path")
            archive.extractall(extract_dir)

        signed_candidate = find_signed_candidate(extract_dir, archive_name)
        if target_ext.lower() in PE_EXTENSIONS and not has_pe_authenticode_signature(signed_candidate):
            fail(
                f"Signed archive entry {os.path.basename(signed_candidate)} "
                "is missing an Authenticode signature"
            )

        replace_file_atomically(signed_candidate, target_path)
        print(f"[sign.py] Replaced {target_name}", flush=True)
    except requests.RequestException as error:
        fail(f"Signing service request failed: {error}")
    except (ValueError, zipfile.BadZipFile) as error:
        fail(f"Invalid signing service response: {error}")
    finally:
        close_response(session)
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        fail("Usage: NPKG_TOKEN=... python sign.py <pe_path>")

    token = os.environ.get("NPKG_TOKEN", "").strip()
    sign_file(args[0], token)


if __name__ == "__main__":
    main()
