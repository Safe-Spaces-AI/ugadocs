#!/usr/bin/env python3
"""Bootstrap a loopback-only UgaDocs Hub on a Linux Docker Compose host."""
import argparse
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys


def configure(root: Path, email: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9._+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+", email):
        raise ValueError("Supply a valid administrator email address")
    env = root / ".env.ugadocs"
    if env.is_symlink():
        raise ValueError("Refusing a symbolic link for the credentials file")
    try:
        fd = os.open(env, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        if not env.is_file() or (os.name == "posix" and env.stat().st_mode & 0o077):
            raise ValueError("Expected a private regular .env.ugadocs file (chmod 600)")
        if f"UGADOCS_ADMIN_EMAIL={email}" not in env.read_text().splitlines():
            raise ValueError("Existing administrator differs. Credentials were preserved.")
    else:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(f"UGADOCS_ADMIN_EMAIL={email}\nUGADOCS_ADMIN_PASSWORD={secrets.token_urlsafe(36)}\n")
    return env


def deploy(root: Path, email: str, check: bool) -> None:
    env = configure(root, email)
    command = ["docker", "compose", "--env-file", str(env), "-f", "docker-compose.ugadocs.yml"]
    clean = {k: v for k, v in os.environ.items() if not k.startswith(("UGADOCS_", "COMPOSE_"))}
    subprocess.run(command + ["config", "--quiet"], cwd=root, env=clean, check=True)
    if check:
        print("Compose configuration valid. No containers started.")
        return
    subprocess.run(command + ["up", "--build", "-d", "--wait", "--wait-timeout", "180"],
                   cwd=root, env=clean, check=True)
    print(f"Hub healthy at http://127.0.0.1:8787/hub. Initial credentials in {env}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--admin-email", required=True)
    parser.add_argument("--check", action="store_true", help="Create credentials and validate Compose only")
    args = parser.parse_args()
    try:
        deploy(Path(__file__).resolve().parents[1], args.admin_email, args.check)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Hub setup failed: {error}")
