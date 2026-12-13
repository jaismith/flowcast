"""Forecast image smoke test: ordinary clients, TLS 1.3 servers with exactly one group each."""

import ssl
import subprocess
import tempfile
from contextlib import closing
from pathlib import Path

import boto3
import requests
from botocore import UNSIGNED
from botocore.config import Config


def check(group: str, cert: str, key: str) -> None:
    command = [
        "openssl", "s_server", "-accept", "127.0.0.1:0", "-www", "-tls1_3", "-groups", group,
        "-cert", cert, "-key", key, "-naccept", "2",
    ]
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as server:
        try:
            address = next(line for line in server.stdout if line.startswith("ACCEPT ")).split()[1]
            url = f"https://{address}"
            with requests.Session() as http:
                http.trust_env = False
                http.get(url, verify=cert, timeout=10).raise_for_status()
            config = Config(signature_version=UNSIGNED, proxies={}, retries={"max_attempts": 0},
                            connect_timeout=10, read_timeout=10)
            with closing(boto3.client("s3", endpoint_url=url, region_name="local", verify=cert, config=config)) as s3:
                s3.get_object(Bucket="test", Key="test")["Body"].close()
            print(f"Requests and boto3: TLS 1.3 / {group}")
        finally:
            server.terminate()


if __name__ == "__main__":
    print(ssl.OPENSSL_VERSION)
    if ssl.OPENSSL_VERSION_INFO < (3, 5):
        raise RuntimeError("Forecast Python requires OpenSSL 3.5+ for hybrid TLS")
    with tempfile.TemporaryDirectory() as tmp:
        cert, key = str(Path(tmp) / "cert.pem"), str(Path(tmp) / "key.pem")
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
            "-noenc", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
            "-keyout", key, "-out", cert,
        ], check=True)
        check("X25519", cert, key)
        check("X25519MLKEM768", cert, key)
