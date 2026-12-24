// Stands in for Home (home/src/worker.js, class Sso) in the Cards tests. Every emailed code is 123456.
// Home and Cards are tested together in home/test/.
import { WorkerEntrypoint } from "cloudflare:workers";

export class Sso extends WorkerEntrypoint {
  redeem() { return null; }
  check() { return null; }
  end() {}
  welcome({ email }) { return email.startsWith("bounce") ? "failed" : "sent"; }
  sendCode() { return "sent"; }
  verifyCode(id, code) { return code === "123456"; }
  emailState() { return "confirmed"; }
  forget() {}
  trustFounder() { return true; }
}
export default { fetch: () => new Response("stub") };
