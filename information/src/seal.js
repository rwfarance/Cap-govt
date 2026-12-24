// Encrypts what members send each other (AES-256-GCM), so the database alone shows no text, file or file name.
// The key is the Worker's secret MAIL_KEY: 32 random bytes in base64. This is not end-to-end encryption: the Worker
// can open messages, which is what lets it show a reported conversation to officials.

let key, keyFor;
async function keyOf(env) {
  if (!env.MAIL_KEY) throw new Error("MAIL_KEY is not set");
  if (keyFor !== env.MAIL_KEY) {
    key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(env.MAIL_KEY), (c) => c.charCodeAt(0)), "AES-GCM", false, ["encrypt", "decrypt"]);
    keyFor = env.MAIL_KEY;
  }
  return key;
}

/** `place` says where the data belongs, such as a message's id. It opens only with the same one, so rows can't be swapped. */
export async function seal(env, place, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(place) }, await keyOf(env), bytes));
  const out = new Uint8Array(12 + data.length);
  out.set(iv);
  out.set(data, 12);
  return out;
}

export async function unseal(env, place, sealed) {
  const b = new Uint8Array(sealed);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: new TextEncoder().encode(place) }, await keyOf(env), b.subarray(12)));
}

export const sealJson = (env, place, v) => seal(env, place, new TextEncoder().encode(JSON.stringify(v)));
export const unsealJson = async (env, place, v) => JSON.parse(new TextDecoder().decode(await unseal(env, place, v)));
