// Sends one plain-text email through Gmail (smtp.gmail.com, port 465, TLS) with an app password.
import { connect } from "cloudflare:sockets";

const GMAIL = { hostname: "smtp.gmail.com", port: 465, secureTransport: "on" };
const TIMEOUT_MS = 15e3;

const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/** `to` must already be checked: it goes into the mail commands. Throws unless Gmail accepted the email. */
export async function sendMail(env, { to, subject, body }) {
  const user = env.GMAIL_USER;
  const pass = (env.GMAIL_APP_PASSWORD ?? "").replace(/\s/g, ""); // Google shows it in groups of four
  if (!user || !pass) throw new Error("The Gmail sign-in isn't set up");
  const { hostname, port, secureTransport } = env.SMTP ?? GMAIL; // SMTP is only set by the tests
  const socket = connect({ hostname, port }, { secureTransport });
  let timer;
  const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error("The mail server took too long")), TIMEOUT_MS)));
  try {
    await Promise.race([talk(socket, { user, pass, to, subject, body }), late]);
  } finally {
    clearTimeout(timer);
    socket.close().catch(() => {});
  }
}

async function talk(socket, { user, pass, to, subject, body }) {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const enc = new TextEncoder(), dec = new TextDecoder();
  let seen = "";
  /** Reads one reply (its last line has a space after the number) and checks its number. */
  const expect = async (code, step) => {
    let last;
    while (!(last = /^(\d{3}) .*\r?\n/m.exec(seen))) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`The mail server hung up at ${step}`);
      seen += dec.decode(value, { stream: true });
    }
    seen = seen.slice(last.index + last[0].length);
    if (last[1] !== String(code)) throw new Error(`The mail server refused ${step}: ${last[1]}`); // its words can name the address
  };
  const say = async (line, code, step) => {
    await writer.write(enc.encode(`${line}\r\n`));
    await expect(code, step);
  };
  await expect(220, "the connection");
  await say("EHLO home.capgov.workers.dev", 250, "the greeting");
  await say(`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, 235, "the sign-in");
  await say(`MAIL FROM:<${user}>`, 250, "the sender");
  await say(`RCPT TO:<${to}>`, 250, "the recipient");
  await say("DATA", 354, "the email");
  const message = [
    `From: "CAP Government" <${user}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${user.split("@")[1]}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...b64(body.replace(/\n/g, "\r\n")).match(/.{1,76}/g),
    ".",
  ];
  await say(message.join("\r\n"), 250, "the email's text");
  await writer.write(enc.encode("QUIT\r\n")).catch(() => {}); // it is sent already
}
