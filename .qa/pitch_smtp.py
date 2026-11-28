import socket, threading, datetime

LOG = ".qa/pitch-mail.log"

def log(line):
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")

def handle(conn, addr):
    conn.settimeout(30)
    f = conn.makefile("rwb", buffering=0)
    f.write(b"220 pitch-smtp ESMTP ready\r\n")
    data_mode = False
    while True:
        line = f.readline()
        if not line:
            break
        text = line.decode("utf-8", "replace").rstrip("\r\n")
        if data_mode:
            if text == ".":
                f.write(b"250 2.0.0 accepted\r\n")
                log("ACCEPTED message")
                data_mode = False
            else:
                log("BODY " + text)
            continue
        up = text.upper()
        if up.startswith("EHLO") or up.startswith("HELO"):
            f.write(b"250-pitch-smtp\r\n250 8BITMIME\r\n")
        elif up.startswith("MAIL FROM") or up.startswith("RCPT TO"):
            f.write(b"250 2.1.0 ok\r\n")
        elif up.startswith("DATA"):
            f.write(b"354 end data with <CR><LF>.<CR><LF>\r\n")
            data_mode = True
        elif up.startswith("QUIT"):
            f.write(b"221 2.0.0 bye\r\n")
            break
        else:
            f.write(b"250 2.0.0 ok\r\n")
    conn.close()

srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 2525))
srv.listen(20)
log(f"LISTEN {datetime.datetime.now().isoformat()}")
while True:
    c, a = srv.accept()
    threading.Thread(target=handle, args=(c, a), daemon=True).start()
