import socket, threading, datetime

LOG = ".qa/smtp.log"

def log(line):
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")

def handle(conn, addr):
    conn.settimeout(20)
    f = conn.makefile("rwb", buffering=0)
    log(f"CONNECT {addr[0]}:{addr[1]}")
    f.write(b"220 qa-smtp ESMTP ready\r\n")
    data_mode = False
    while True:
        line = f.readline()
        if not line:
            break
        text = line.decode("utf-8", "replace").rstrip("\r\n")
        log(("DATA " if data_mode else "CMD  ") + text)
        if data_mode:
            if text == ".":
                # Deliberately reject the message after DATA.
                f.write(b"550 5.7.1 message rejected by policy\r\n")
                log("SENT 550 rejection")
                data_mode = False
            continue
        up = text.upper()
        if up.startswith("EHLO") or up.startswith("HELO"):
            # Advertise STARTTLS and AUTH so a real client would attempt them.
            f.write(b"250-qa-smtp\r\n250-AUTH PLAIN LOGIN\r\n250 STARTTLS\r\n")
            log("SENT 250 EHLO capabilities (AUTH/STARTTLS advertised)")
        elif up.startswith("STARTTLS"):
            f.write(b"454 4.7.0 TLS not available in QA sink\r\n")
            log("SENT 454 STARTTLS unavailable")
        elif up.startswith("AUTH"):
            f.write(b"535 5.7.8 authentication rejected by QA sink\r\n")
            log("SENT 535 auth rejected")
        elif up.startswith("MAIL FROM"):
            f.write(b"250 2.1.0 ok\r\n")
        elif up.startswith("RCPT TO"):
            f.write(b"250 2.1.5 ok\r\n")
        elif up.startswith("DATA"):
            f.write(b"354 end data with <CR><LF>.<CR><LF>\r\n")
            data_mode = True
        elif up.startswith("QUIT"):
            f.write(b"221 2.0.0 bye\r\n")
            break
        else:
            f.write(b"250 2.0.0 ok\r\n")
    conn.close()
    log("DISCONNECT")

srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 2525))
srv.listen(20)
log(f"LISTEN {datetime.datetime.now().isoformat()}")
while True:
    c, a = srv.accept()
    threading.Thread(target=handle, args=(c, a), daemon=True).start()
