"""
Sign one Windows PE binary (.exe / .dll / .node) with the existing Meka NPKG signing service.

Usage:
    NPKG_TOKEN=... python sign.py <pe_path>

The token is intentionally read from the environment so it is not exposed in
the process command line.
"""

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
SIGNING_POLL_ATTEMPTS = 200
SIGNING_POLL_INTERVAL_SECONDS = 3
DOWNLOAD_TIMEOUT_SECONDS = 3600
PE_ALIAS_TO_EXE_EXTENSIONS = frozenset({".dll", ".node"})
PE_EXTENSIONS = frozenset({".exe", ".dll", ".node"})


def fail(message):
    print(f"[sign.py] {message}", file=sys.stderr, flush=True)
    sys.exit(1)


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
    if magic == 0x10B:  # PE32
        num_rva_offset = 92
        data_dir_offset = 96
    elif magic == 0x20B:  # PE32+
        num_rva_offset = 108
        data_dir_offset = 112
    else:
        return False

    # IMAGE_DIRECTORY_ENTRY_SECURITY is index 4 (8 bytes: file offset + size).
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
    headers = {"Authorization": f"Token {token}"}
    tmp_dir = tempfile.mkdtemp(prefix="npkg-sign-")
    zip_path = os.path.join(tmp_dir, "sign_target.zip")
    signed_zip_path = os.path.join(tmp_dir, "signed.zip")

    try:
        if archive_name == target_name:
            print(f"[sign.py] Zipping {target_name}...", flush=True)
        else:
            print(f"[sign.py] Zipping {target_name} as {archive_name}...", flush=True)

        def write_archive():
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.write(target_path, archive_name)
                # NPKG de-duplicates byte-identical uploads. Shared third-party
                # tools (for example rg.exe) may already have been submitted by
                # another product/token, whose package this token cannot delete.
                # Keep the binary unchanged while making this upload unique.
                archive.comment = f"cindy-meka-sign-{time.time_ns()}-{os.urandom(8).hex()}".encode()

        write_archive()

        def upload(memo):
            with open(zip_path, "rb") as source:
                return requests.post(
                    f"{SERVICE_ORIGIN}/api/v1/packages/",
                    headers=headers,
                    data={"memo": memo},
                    files=[("file", (os.path.basename(zip_path), source, "application/octet-stream"))],
                    timeout=REQUEST_TIMEOUT_SECONDS,
                )

        print("[sign.py] Uploading...", flush=True)
        response = upload(f"cindy-meka-sign-{int(time.time())}")
        data = response.json()
        if response.status_code == 409 and data.get("conflict_id"):
            print("[sign.py] Upload conflict; retrying with a unique archive...", flush=True)
            write_archive()
            response = upload(f"cindy-meka-sign-retry-{int(time.time())}")
            data = response.json()

        if response.status_code not in (200, 201):
            fail(f"Upload failed with HTTP {response.status_code}")

        package_id = data.get("id")
        if not package_id:
            fail("Signing service response has no package id")

        print(f"[sign.py] Waiting for package {package_id}...", flush=True)
        signed_file_url = None
        for _ in range(SIGNING_POLL_ATTEMPTS):
            status_response = requests.get(
                f"{SERVICE_ORIGIN}/api/v1/packages/{package_id}/",
                headers=headers,
                timeout=REQUEST_TIMEOUT_SECONDS,
            )
            status_response.raise_for_status()
            status = status_response.json()
            if status.get("sign_status") == "completed":
                signed_file_url = status.get("sign_file")
                break
            if status.get("sign_status") == "failed":
                fail("Signing failed on the server")
            time.sleep(SIGNING_POLL_INTERVAL_SECONDS)

        if not signed_file_url:
            fail("Signing timed out")
        if not signed_file_url.startswith("/"):
            fail("Signing service returned an invalid download path")

        print("[sign.py] Downloading signed binary...", flush=True)
        download = requests.get(
            f"{SERVICE_ORIGIN}{signed_file_url}",
            stream=True,
            timeout=DOWNLOAD_TIMEOUT_SECONDS,
        )
        download.raise_for_status()
        with open(signed_zip_path, "wb") as target:
            for chunk in download.iter_content(chunk_size=65536):
                if chunk:
                    target.write(chunk)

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

        shutil.copy2(signed_candidate, target_path)
        print(f"[sign.py] Replaced {target_name}", flush=True)
    except requests.RequestException as error:
        fail(f"Signing service request failed: {error}")
    except (ValueError, zipfile.BadZipFile) as error:
        fail(f"Invalid signing service response: {error}")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        fail("Usage: NPKG_TOKEN=... python sign.py <pe_path>")

    token = os.environ.get("NPKG_TOKEN", "").strip()
    sign_file(args[0], token)


if __name__ == "__main__":
    main()
