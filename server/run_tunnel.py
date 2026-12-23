import re
import shutil
import subprocess
import sys


def find_cloudflared():
    path = shutil.which("cloudflared")
    if path:
        return path
    candidates = [
        r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
        r"C:\Program Files\cloudflared\cloudflared.exe",
    ]
    for c in candidates:
        try:
            with open(c, "rb"):
                return c
        except OSError:
            pass
    return None


def copy_to_clipboard(text):
    try:
        if sys.platform == "win32":
            subprocess.run(["clip"], input=text.encode("utf-8"), check=True)
            return True
        if sys.platform == "darwin":
            subprocess.run(["pbcopy"], input=text.encode("utf-8"), check=True)
            return True
    except Exception:
        pass
    return False


def main():
    exe = find_cloudflared()
    if not exe:
        print("[ERROR] cloudflared not found.")
        print("Install in PowerShell: winget install -e --id Cloudflare.cloudflared")
        input("Press Enter to close...")
        return 1

    print("Creating Cloudflare Tunnel link... please wait a few seconds...")
    target = "http" + "://localhost:8765"
    pattern = re.compile("https" + r"://[a-zA-Z0-9-]+\.trycloudflare\.com")

    proc = subprocess.Popen(
        [exe, "tunnel", "--url", target],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    found_url = None
    try:
        for line in proc.stdout:
            match = pattern.search(line)
            if match and not found_url:
                found_url = match.group(0)
                copied = copy_to_clipboard(found_url)
                print()
                print("=" * 62)
                print("  SnookerDSSi AR Visual Server Link (READY!)")
                print()
                print(f"    {found_url}")
                print()
                if copied:
                    print("  [OK] Copied to Clipboard! Press Ctrl+V in the game.")
                print("  Also saved to: server/tunnel_url.txt")
                print("  Keep this window open while playing.")
                print("=" * 62)
                print()
                try:
                    with open("tunnel_url.txt", "w", encoding="utf-8") as f:
                        f.write(found_url + "\n")
                except OSError:
                    pass
    except KeyboardInterrupt:
        proc.terminate()
    finally:
        if proc.poll() is None:
            proc.terminate()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
